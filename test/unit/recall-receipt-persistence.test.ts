import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsManager } from '@/config/settings';
import { LOG_DATABASE_NAME, PersistentLogStore } from '@/core/logger/PersistentLogStore';
import { RecallDecisionDisplay, type RecallDecisionReceipt, type StoredRecallDecisionReceipt } from '@/ui/services/RecallDecisionDisplay';

const db = new Dexie(LOG_DATABASE_NAME);
db.version(1).stores({ recall: '++key, &id', model: '++key, &id' });
db.version(2).stores({ receipt: '++key, &id' });
db.version(3).stores({ brain: '++key, &id' });
const stores: PersistentLogStore<StoredRecallDecisionReceipt>[] = [];
let context: any;
let enabled: boolean;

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
    context = { chatId: 'receipt-A', chat: [user('钟楼的约定')] };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    vi.spyOn(SettingsManager, 'get').mockImplementation(() => ({ recallConfig: { showRecallReceipt: enabled } }) as any);
});

afterEach(async () => {
    await settle();
    vi.restoreAllMocks();
});

describe('聊天召回回执持久化', () => {
    it('刷新后恢复完整回执，新消息对象仍绑定同一记录，正文与 extra 保持不变', async () => {
        const display = new RecallDecisionDisplay(store());
        const original = structuredClone(context.chat[0]);
        display.record(context.chatId, context.chat[0], receipt());
        await settle();
        const saved = (await db.table('receipt').toArray())[0].value;
        expect(saved).toMatchObject({ chatId: 'receipt-A', text: '钟楼的约定', messageIndex: 0, ...receipt() });
        expect(context.chat[0]).toEqual(original);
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
