import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsManager } from '@/config/settings';
import { LOG_DATABASE_NAME, PersistentLogStore } from '@/core/logger/PersistentLogStore';
import { RecallDecisionDisplay, RECALL_RECEIPT_EXTRA_KEY, type RecallDecisionReceipt, type StoredRecallDecisionReceipt } from '@/ui/services/RecallDecisionDisplay';
import { saveCurrentChat } from '@/integrations/tavern/chat/chat';
import { getEventSource } from '@/data/EventIdentity';

const db = new Dexie(LOG_DATABASE_NAME);
db.version(1).stores({ recall: '++key, &id', model: '++key, &id' });
db.version(2).stores({ receipt: '++key, &id' });
db.version(3).stores({ brain: '++key, &id' });
const stores: PersistentLogStore<StoredRecallDecisionReceipt>[] = [];
let context: any;
let enabled: boolean;
let serverChat: any[];

const receipt = (decision = '<recall_decision>{"recalls":[]}</recall_decision>'): RecallDecisionReceipt => ({
    decision, status: 'applied', events: 0, detail: '有效空决策',
});
const user = (text: string) => ({ name: 'User', is_user: true, mes: text, send_date: '2026-12-10 12:00:00' });

function store(): PersistentLogStore<StoredRecallDecisionReceipt> {
    const result = new PersistentLogStore<StoredRecallDecisionReceipt>('receipt', 100);
    stores.push(result);
    return result;
}

async function settle(): Promise<void> {
    for (let index = 0; index < 3; index++) {await Promise.all(stores.map(item => item.flush()));}
}

function memory(display: RecallDecisionDisplay): any[] {
    return [...(display as any).records.values()];
}

beforeEach(async () => {
    await db.table('receipt').clear();
    stores.length = 0;
    enabled = true;
    serverChat = [];
    context = { chatId: 'receipt-A', chat: [user('钟楼的约定')],
        saveChatConditional: vi.fn(async () => {serverChat = structuredClone(context.chat);}) };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    vi.spyOn(SettingsManager, 'get').mockImplementation(() => ({ recallConfig: { showRecallReceipt: enabled } }) as any);
});

afterEach(async () => {
    await settle();
    vi.restoreAllMocks();
});

describe('聊天召回回执持久化', () => {
    it.each(['当前页面', '仅服务器恢复'])('总结自动隐藏消息后，%s保留本轮及后续回执', async source => {
        context.chat.push({ name: 'Assistant', is_user: false, mes: '此前的剧情' }, user('后续问题'));
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('first'));
        display.record(context.chatId, context.chat[2], receipt('second'));
        await settle();
        const original = structuredClone(serverChat);
        context.chat = structuredClone(serverChat);
        context.chat[0].is_system = true;
        context.chat[1].is_system = true;
        context.chat[0].is_hidden = true;
        context.chat[1].is_hidden = true;
        let restored = display;
        if (source === '仅服务器恢复') {
            await db.table('receipt').clear();
            restored = new RecallDecisionDisplay(store());
        } else {restored.render();}
        await settle();
        expect(memory(restored).map(item => item.decision)).toEqual(['first', 'second']);
        expect(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual(original[0].extra[RECALL_RECEIPT_EXTRA_KEY]);
        expect(context.chat[2].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual(original[2].extra[RECALL_RECEIPT_EXTRA_KEY]);
        expect(await db.table('receipt').count()).toBe(2);
        context.chat[0].is_system = false;
        context.chat[0].is_hidden = false;
        restored.render();
        await settle();
        expect(memory(restored)).toHaveLength(2);
    });

    it.each(['服务器', '旧本地副本'])('兼容%s中包含隐藏前文标记的旧签名，再次隐藏仍保留回执', async source => {
        context.chat[0].is_system = true;
        context.chat.push(user('后续问题'));
        const seed = new RecallDecisionDisplay(store());
        seed.record(context.chatId, context.chat[0], receipt('first'));
        seed.record(context.chatId, context.chat[1], receipt('second'));
        await settle();
        const canonicalIds = memory(seed).map(item => item.key);
        let previous = '';
        const legacy = context.chat.map((message: any, index: number) => {
            const input = JSON.stringify([message.mes, message.is_user, Boolean(message.is_system),
                message.name, message.send_date ?? null]);
            previous = getEventSource('chat', [0, index + 1], JSON.stringify([previous, input])).fingerprint;
            const saved = structuredClone(message.extra[RECALL_RECEIPT_EXTRA_KEY].receipt);
            return { ...saved, signature: previous, id: JSON.stringify([context.chatId, index, previous]) };
        });
        await db.table('receipt').clear();
        legacy.forEach((saved, index) => {context.chat[index].extra[RECALL_RECEIPT_EXTRA_KEY].receipt = saved;});
        if (source === '旧本地副本') {
            for (const saved of legacy) {await db.table('receipt').put({ id: saved.id, value: saved });}
            context.chat.forEach((message: any) => {delete message.extra[RECALL_RECEIPT_EXTRA_KEY];});
        }
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored).map(item => item.key)).toEqual(canonicalIds);
        expect((await db.table('receipt').toArray()).map(item => item.value.id)).toEqual(canonicalIds);
        expect(context.chat.map((message: any) => message.extra[RECALL_RECEIPT_EXTRA_KEY].receipt.id)).toEqual(canonicalIds);
        context.chat[1].is_system = true;
        restored.render();
        await settle();
        expect(memory(restored).map(item => item.decision)).toEqual(['first', 'second']);
        context.chat[0].mes = '真正编辑了前文';
        restored.render();
        await settle();
        expect(memory(restored)).toHaveLength(0);
        expect(await db.table('receipt').count()).toBe(0);
    });

    it.each(['本地刷新', '仅服务器恢复', '旧本地迁移'] as const)('没有模型决策的关键词回执在%s后保留最终列表和数量', async source => {
        const appliedDecision = JSON.stringify({ recalls: [
            { id: 'keyword-clock', score: 0.9, reason: '本轮关键词：钟楼' },
            { id: 'keyword-promise', score: 0.8, reason: '本轮关键词：约定' },
        ] });
        const keywordReceipt: RecallDecisionReceipt = {
            decision: '', appliedDecision, status: 'applied', events: 2, detail: '关键词召回已应用，注入 2 条事件。',
        };
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], keywordReceipt);
        await settle();
        const saved = serverChat[0].extra[RECALL_RECEIPT_EXTRA_KEY];
        expect(saved).toMatchObject({ version: 1, chatId: context.chatId, receipt: keywordReceipt });
        context.chat = structuredClone(serverChat);
        if (source === '仅服务器恢复') {await db.table('receipt').clear();}
        if (source === '旧本地迁移') {delete context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY];}
        context.saveChatConditional.mockClear();

        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored)).toHaveLength(1);
        expect(memory(restored)[0]).toMatchObject(keywordReceipt);
        const rows = await db.table('receipt').toArray();
        expect(rows).toHaveLength(1);
        expect(rows[0].value).toMatchObject(keywordReceipt);
        expect(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual(saved);
        expect(context.chat[0].mes).toBe('钟楼的约定');
        if (source === '旧本地迁移') {
            expect(context.saveChatConditional).toHaveBeenCalledTimes(1);
            expect(serverChat[0].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual(saved);
        } else {
            expect(context.saveChatConditional).not.toHaveBeenCalled();
        }
    });

    it('实际列表与模型原始决策分别保存，另一设备仅凭服务器聊天也能恢复', async () => {
        const raw = '{"recalls":[]}';
        const applied = JSON.stringify({ recalls: Array.from({ length: 4 }, (_, index) => ({ id: `actual-${index}`, score: 0.8, reason: '关键词兜底' })) });
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], { decision: raw, appliedDecision: applied, status: 'fallback', events: 4, detail: '实际应用4条' });
        await settle();
        const serverSnapshot = structuredClone(serverChat);
        expect(serverSnapshot[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt).toMatchObject({ decision: raw, appliedDecision: applied, events: 4 });
        await db.table('receipt').clear(); context.chat = serverSnapshot;
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored)[0]).toMatchObject({ decision: raw, appliedDecision: applied, events: 4 });
        expect(JSON.parse(memory(restored)[0].appliedDecision).recalls).toHaveLength(4);
    });

    it('旧本地副本迁入服务器时保留已保存的实际列表', async () => {
        const applied = '{"recalls":[{"id":"actual"}]}';
        const seed = new RecallDecisionDisplay(store());
        seed.record(context.chatId, context.chat[0], { ...receipt(), status: 'fallback', events: 1, appliedDecision: applied });
        await settle(); delete context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY];
        new RecallDecisionDisplay(store());
        await settle();
        expect(serverChat[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt.appliedDecision).toBe(applied);
    });

    it('原始决策和数量相同但服务器实际列表改变时，也更新本地回执', async () => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], { ...receipt(), status: 'fallback', events: 1,
            appliedDecision: '{"recalls":[{"id":"old"}]}' });
        await settle();
        const applied = '{"recalls":[{"id":"new"}]}';
        context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt.appliedDecision = applied;
        display.render(); await settle();
        expect(memory(display)[0].appliedDecision).toBe(applied);
        expect((await db.table('receipt').toArray())[0].value.appliedDecision).toBe(applied);
    });
    it('刷新后恢复完整回执，新消息对象仍绑定同一记录，正文与其他 extra 字段保持不变', async () => {
        const display = new RecallDecisionDisplay(store());
        context.chat[0].extra = { image: 'existing.png', otherPlugin: { value: 42 } };
        const original = structuredClone(context.chat[0]);
        display.record(context.chatId, context.chat[0], receipt());
        await settle();
        const saved = (await db.table('receipt').toArray())[0].value;
        expect(saved).toMatchObject({ chatId: 'receipt-A', text: '钟楼的约定', messageIndex: 0, ...receipt() });
        expect(context.chat[0]).toMatchObject(original);
        expect(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual({ version: 1, chatId: context.chatId, receipt: saved });
        expect(serverChat[0]).toEqual(context.chat[0]);
        context.chat = structuredClone(context.chat);
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored)).toHaveLength(1);
        expect(memory(restored)[0]).toMatchObject(receipt());
        restored.record(context.chatId, context.chat[0], { ...receipt(), events: 1, detail: '新的结果' });
        await settle();
        const rows = await db.table('receipt').toArray();
        expect(rows).toHaveLength(1);
        expect(rows[0].value.id).toBe(saved.id);
        expect(rows[0].value.events).toBe(1);
    });

    it('另一设备没有本地回执库，仅加载服务器聊天即可恢复完整面板数据', async () => {
        const desktop = new RecallDecisionDisplay(store());
        desktop.record(context.chatId, context.chat[0], receipt('电脑生成的完整回执'));
        await settle();
        const serverSnapshot = structuredClone(serverChat);
        await db.table('receipt').clear();
        context.chat = serverSnapshot;
        context.saveChatConditional.mockClear();
        const mobile = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(mobile)).toHaveLength(1);
        expect(memory(mobile)[0]).toMatchObject(receipt('电脑生成的完整回执'));
        expect(context.saveChatConditional).not.toHaveBeenCalled();
        expect(await db.table('receipt').count()).toBe(1);

        mobile.record(context.chatId, context.chat[0], receipt('手机更新的完整回执'));
        await settle();
        context.chat = structuredClone(serverChat);
        desktop.render();
        await settle();
        expect(memory(desktop)[0]).toMatchObject(receipt('手机更新的完整回执'));
    });

    it('旧版本只有 IndexedDB 的有效回执自动迁入当前聊天，已迁移的数据不重复保存', async () => {
        const seed = new RecallDecisionDisplay(store());
        seed.record(context.chatId, context.chat[0], receipt('旧版回执'));
        await settle();
        delete context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY];
        context.saveChatConditional.mockClear();
        const upgraded = new RecallDecisionDisplay(store());
        await settle();
        expect(serverChat[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt.decision).toBe('旧版回执');
        expect(context.saveChatConditional).toHaveBeenCalledTimes(1);
        upgraded.render();
        await settle();
        expect(context.saveChatConditional).toHaveBeenCalledTimes(1);
    });

    it('服务器回执及清除标记优先于其他设备较新的本地旧副本', async () => {
        const desktop = new RecallDecisionDisplay(store());
        desktop.record(context.chatId, context.chat[0], receipt('本地旧结果'));
        await settle();
        const saved = context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt;
        saved.decision = '服务器最新结果';
        saved.timestamp -= 100;
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored)[0].decision).toBe('服务器最新结果');
        expect((await db.table('receipt').toArray())[0].value.decision).toBe('服务器最新结果');

        context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt = null;
        restored.render();
        await settle();
        expect(memory(restored)).toHaveLength(0);
        expect(await db.table('receipt').count()).toBe(0);
        desktop.render();
        await settle();
        expect(memory(desktop)).toHaveLength(0);
    });

    it('批量迁移合并保存，保存中产生的新回执继续提交，排队后切换聊天不会串写', async () => {
        const display = new RecallDecisionDisplay(store());
        await settle();
        let release!: () => void;
        const gate = new Promise<void>(resolve => {release = resolve;});
        context.saveChatConditional.mockImplementationOnce(async () => {await gate;});
        display.record(context.chatId, context.chat[0], receipt('first'));
        await Promise.resolve();
        context.chat.push(user('第二个问题'));
        display.record(context.chatId, context.chat[1], receipt('second'));
        release();
        await (display as any).saving;
        expect(context.saveChatConditional).toHaveBeenCalledTimes(2);
        expect(serverChat.map(message => message.extra[RECALL_RECEIPT_EXTRA_KEY].receipt.decision)).toEqual(['first', 'second']);

        context.saveChatConditional.mockClear();
        display.record(context.chatId, context.chat[1], receipt('pending-save'));
        context.chatId = 'receipt-B';
        context.chat = [user('其他聊天')];
        await (display as any).saving;
        expect(context.saveChatConditional).not.toHaveBeenCalled();
    });

    it('服务器保存失败仍可查看和恢复本地副本，既有接口不保存已离开的聊天', async () => {
        context.saveChatConditional.mockRejectedValue(new Error('offline'));
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('offline-receipt'));
        await settle();
        expect(memory(display)[0].decision).toBe('offline-receipt');
        expect(await db.table('receipt').count()).toBe(1);
        const oldChat = context.chat;
        context.chat = structuredClone(oldChat);
        context.saveChatConditional.mockClear();
        await saveCurrentChat(context.chatId, oldChat);
        expect(context.saveChatConditional).not.toHaveBeenCalled();
    });

    it('服务器附加数据绑定消息与前文，其他聊天及未知版本字段不会被改写', async () => {
        const seed = new RecallDecisionDisplay(store());
        seed.record(context.chatId, context.chat[0], receipt('server-first'));
        context.chat.push(user('后续问题'));
        seed.record(context.chatId, context.chat[1], receipt('server-second'));
        await settle();
        const metadata = structuredClone(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY]);
        context.chatId = 'receipt-B';
        const other = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(other).filter(entry => entry.chatId === 'receipt-B')).toHaveLength(0);
        expect(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual(metadata);
        context.chatId = 'receipt-A';
        context.chat[0].mes = '变更后的前文';
        await db.table('receipt').clear();
        const invalid = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(invalid)).toHaveLength(0);
        expect(context.chat.every((message: any) => message.extra[RECALL_RECEIPT_EXTRA_KEY].receipt === null)).toBe(true);

        context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY] = { version: 2, future: '保留未来字段' };
        invalid.render();
        await settle();
        expect(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY]).toEqual({ version: 2, future: '保留未来字段' });
    });

    it('同样文本的不同楼层、聊天及前文得到不同绑定，不依赖消息对象地址', async () => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('first'));
        context.chat.push(user('钟楼的约定'));
        display.record(context.chatId, context.chat[1], receipt('second'));
        context.chatId = 'receipt-B';
        display.record(context.chatId, context.chat[0], receipt('other-chat'));
        await settle();
        const originalRows = await db.table('receipt').toArray();
        expect(new Set(originalRows.map(row => row.value.id)).size).toBe(3);
        context.chatId = 'receipt-A';
        context.chat[0].mes = '修改前文';
        display.record(context.chatId, context.chat[1], receipt('changed-context'));
        await settle();
        const rows = await db.table('receipt').toArray();
        expect(rows.map(row => row.value.decision)).toEqual(['other-chat', 'changed-context']);
        const updatedId = rows.find(row => row.value.decision === 'changed-context')!.value.id;
        expect(originalRows.map(row => row.value.id)).not.toContain(updatedId);
    });

    it('最多保留最新 100 条回执，重新处理旧楼层会更新保留顺序', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(1000);
        context.chat = [];
        const display = new RecallDecisionDisplay(store());
        for (let index = 0; index < 105; index++) {
            context.chat.push(user(`问题-${index}`));
            display.record(context.chatId, context.chat[index], receipt(`decision-${index}`));
        }
        await settle();
        expect(memory(display)).toHaveLength(100);
        expect(await db.table('receipt').count()).toBe(100);
        expect(context.chat.filter((message: any) => message.extra[RECALL_RECEIPT_EXTRA_KEY]?.receipt)).toHaveLength(100);
        display.record(context.chatId, context.chat[5], receipt('updated-old'));
        await settle();
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored)).toHaveLength(100);
        expect(memory(restored).at(-1).decision).toBe('updated-old');
        expect((await db.table('receipt').orderBy('key').last()).value.decision).toBe('updated-old');
    });

    it('清除被编辑消息及后续回执，不影响其他聊天，刷新后不会恢复旧结果', async () => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('old-first'));
        context.chat.push(user('后续问题'));
        display.record(context.chatId, context.chat[1], receipt('old-second'));
        context.chatId = 'receipt-B';
        display.record(context.chatId, context.chat[0], receipt('other-chat'));
        await settle();
        context.chatId = 'receipt-A';
        context.chat[0].mes = '编辑后的问题';
        display.clearMessage(context.chat[0]);
        await settle();
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored).map(item => item.decision)).toEqual(['other-chat']);
        expect((await db.table('receipt').toArray()).map(row => row.value.chatId)).toEqual(['receipt-B']);
    });

    it('恢复期间清除并重新记录同一消息，新结果不会被旧结果覆盖或删除', async () => {
        const seed = new RecallDecisionDisplay(store());
        seed.record(context.chatId, context.chat[0], receipt('old'));
        await settle();
        const saved = (await db.table('receipt').toArray()).map(row => row.value);
        const persistence = store();
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        vi.spyOn(persistence, 'load').mockImplementation(async () => {await gate; return saved;});
        const display = new RecallDecisionDisplay(persistence);
        display.clearMessage(context.chat[0]);
        display.record(context.chatId, context.chat[0], receipt('new'));
        release();
        await settle();
        expect(memory(display).map(item => item.decision)).toEqual(['new']);
        expect((await db.table('receipt').toArray()).map(row => row.value.decision)).toEqual(['new']);
    });

    it('恢复期间清空不会复活旧回执，后续的新回执仍能保存', async () => {
        const seed = new RecallDecisionDisplay(store());
        seed.record(context.chatId, context.chat[0], receipt('old'));
        await settle();
        const saved = (await db.table('receipt').toArray()).map(row => row.value);
        const persistence = store();
        let release!: () => void;
        const gate = new Promise<void>(resolve => {release = resolve;});
        vi.spyOn(persistence, 'load').mockImplementation(async () => {await gate; return saved;});
        const display = new RecallDecisionDisplay(persistence);
        display.clear();
        display.record(context.chatId, context.chat[0], receipt('after-clear'));
        release();
        await settle();
        expect(memory(display).map(item => item.decision)).toEqual(['after-clear']);
        expect((await db.table('receipt').toArray()).map(row => row.value.decision)).toEqual(['after-clear']);
    });

    it('关闭展示时不记录新回执，已有回执仍可恢复', async () => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('existing'));
        await settle();
        enabled = false;
        context.chat.push(user('关闭期间的问题'));
        display.record(context.chatId, context.chat[1], receipt('hidden'));
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored).map(item => item.decision)).toEqual(['existing']);
        expect(await db.table('receipt').count()).toBe(1);
    });

    it('关闭期间处理同一楼层的不同消息版本，不误删原有有效回执', async () => {
        const display = new RecallDecisionDisplay(store());
        const original = context.chat[0];
        display.record(context.chatId, original, receipt('original'));
        await settle();
        enabled = false;
        context.chat = [user('隐藏展示的新问题')];
        display.clearMessage(context.chat[0]);
        display.record(context.chatId, context.chat[0], receipt('hidden'));
        await settle();
        context.chat = [structuredClone(original)];
        enabled = true;
        display.render();
        await settle();
        expect(memory(display).map(item => item.decision)).toEqual(['original']);
        expect((await db.table('receipt').toArray()).map(row => row.value.decision)).toEqual(['original']);
    });

    it('尚未入列的用户问题不提前保存或绑定，入列后才保存', async () => {
        const display = new RecallDecisionDisplay(store());
        display.recordPending(context.chatId, '新问题', receipt('pending'));
        await settle();
        expect(await db.table('receipt').count()).toBe(0);
        context.chat.push(user('新问题'));
        display.render();
        await settle();
        const saved = (await db.table('receipt').toArray())[0].value;
        expect(saved).toMatchObject({ messageIndex: 1, text: '新问题', decision: 'pending' });
    });

    it.each(['输入正则和宏改写', '助手回复已追加'])('切换对话后，%s仍将待显示回执绑定本轮用户楼层', async source => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('chat-A'));
        await settle();
        const original = structuredClone(context.chat);
        context.chatId = 'receipt-B';
        context.chat = [{ name: 'Assistant', is_user: false, mes: '其他对话的回复' }];
        display.render();
        display.recordPending(context.chatId, '请回忆 {{char}} 的约定', receipt('chat-B'));
        const text = source === '输入正则和宏改写' ? '请回忆 Alice 的约定' : '请回忆 {{char}} 的约定';
        context.chat.push(user(text));
        if (source === '助手回复已追加') {context.chat.push({ name: 'Assistant', is_user: false, mes: '本轮回复' });}
        display.render();
        await settle();
        expect(context.chat[1].extra?.[RECALL_RECEIPT_EXTRA_KEY]?.receipt).toMatchObject({
            chatId: 'receipt-B', messageIndex: 1, text, decision: 'chat-B',
        });
        expect(memory(display).map(item => item.decision)).toEqual(['chat-A', 'chat-B']);
        context.chatId = 'receipt-A';
        context.chat = original;
        display.render();
        await settle();
        expect(context.chat[0].extra[RECALL_RECEIPT_EXTRA_KEY].receipt.decision).toBe('chat-A');
    });

    it('待显示回执不能绑定到尚未追加新消息时的同文旧问题', async () => {
        const display = new RecallDecisionDisplay(store());
        display.recordPending(context.chatId, context.chat[0].mes, receipt('pending'));
        await settle();
        expect(memory(display)).toHaveLength(0);
        expect(await db.table('receipt').count()).toBe(0);
        context.chat.push(user(context.chat[0].mes));
        display.render();
        await settle();
        expect(memory(display)[0]).toMatchObject({ messageIndex: 1, decision: 'pending' });
    });

    it.each(['切换聊天', '改写前文'])('%s后待显示回执不能绑定到另一轮用户问题', async source => {
        const display = new RecallDecisionDisplay(store());
        display.recordPending(context.chatId, '新问题', receipt('pending'));
        if (source === '切换聊天') {context.chatId = 'receipt-B';}
        else {context.chat[0].mes = '改写了处理时的前文';}
        context.chat.push(user('新问题'));
        display.render();
        await settle();
        expect(memory(display)).toHaveLength(0);
        expect(await db.table('receipt').count()).toBe(0);
    });

    it('没有编辑事件的消息内容变化也清除旧回执，改回原文不会复活', async () => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('old'));
        await settle();
        context.chat[0].mes = '外部修改的问题';
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(restored)).toHaveLength(0);
        expect(await db.table('receipt').count()).toBe(0);
        context.chat[0].mes = '钟楼的约定';
        restored.render();
        expect(memory(restored)).toHaveLength(0);
    });

    it('聊天消息尚未加载时不提前清除持久化回执，加载后仍能恢复', async () => {
        const display = new RecallDecisionDisplay(store());
        display.record(context.chatId, context.chat[0], receipt('saved'));
        await settle();
        const chat = structuredClone(context.chat);
        context.chat = [];
        const restored = new RecallDecisionDisplay(store());
        await settle();
        expect(await db.table('receipt').count()).toBe(1);
        context.chat = chat;
        restored.render();
        await settle();
        expect(memory(restored).map(item => item.decision)).toEqual(['saved']);
    });

    it('回执清空不影响两类日志，无效存储记录不参与恢复', async () => {
        await db.table('recall').put({ id: 'recall', value: { id: 'recall' } });
        await db.table('model').put({ id: 'model', value: { id: 'model' } });
        await db.table('receipt').put({ id: 'invalid', value: { id: 'invalid', chatId: 'receipt-A' } });
        const display = new RecallDecisionDisplay(store());
        await settle();
        expect(memory(display)).toHaveLength(0);
        display.clear();
        await settle();
        expect(await db.table('receipt').count()).toBe(0);
        expect(await db.table('recall').count()).toBe(1);
        expect(await db.table('model').count()).toBe(1);
    });
});
