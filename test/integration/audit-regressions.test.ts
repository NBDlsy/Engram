import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteDatabase, getDbForChat } from '@/data/db';
import { useMemoryStore } from '@/state/memoryStore';
import { EmbeddingService } from '@/modules/rag/embedding/EmbeddingService';
import { embeddingService } from '@/modules/rag/embedding/EmbeddingService';
import { ApplyTrim } from '@/modules/workflow/steps/persistence/ApplyTrim';
import { BuildPrompt } from '@/modules/workflow/steps/context/BuildPrompt';
import { MacroService } from '@/integrations/tavern';
import { EmbeddingClient } from '@/integrations/embedding/EmbeddingClient';
import { createBenchmarkEvent } from '@/modules/rag/benchmark/RecallBenchmarkFixtures';

const firstId = 'test_audit_current_a', secondId = 'test_audit_current_b';
let tavern: any;
function event(id = 'shared') {return { ...createBenchmarkEvent(0, 1000), id, embedding: [1, 0], is_embedded: true };}
beforeEach(async () => {
    vi.restoreAllMocks();
    tavern = { chatId: firstId, chat: [], extensionSettings: { engram: { syncConfig: { enabled: false } } } };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(tavern);
    useMemoryStore.getState().reset();
    for (const id of [firstId, secondId]) {
        const db = getDbForChat(id); await db.events.clear(); await db.entities.clear(); await db.meta.clear(); await db.events.put(event());
    }
    useMemoryStore.setState({ currentChatId: firstId });
});
afterEach(() => vi.restoreAllMocks());

describe('全项目审查：数据归属和向量一致性', () => {
    it('停止批量向量任务后，新查询向量请求不会让旧任务继续调用 API', async () => {
        const service = new EmbeddingService();
        service.setConfig({ source: 'openai', model: 'test' } as any);
        service.setConcurrency(1);
        let finishFirst!: (embedding: number[]) => void;
        const call = vi.spyOn(EmbeddingClient, 'callAPI')
            .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
            .mockResolvedValue([0, 1]);
        const batch = service.embedBatch([{ id: 'first', text: '旧任务第一条' }, { id: 'second', text: '不应继续的第二条' }]);
        service.stop();
        expect(await service.embed('新查询')).toEqual([0, 1]);
        finishFirst([1, 0]);
        await batch;
        expect(call).toHaveBeenCalledTimes(2);
    });
    it('单条导入向量在切换聊天后只写回原库，不覆盖新聊天的同 ID 记忆', async () => {
        const service = new EmbeddingService();
        service.setConfig({ source: 'openai', model: 'test' } as any);
        vi.spyOn(EmbeddingClient, 'callAPI').mockImplementationOnce(async () => {
            tavern.chatId = secondId; return [0, 1];
        });
        await service.embedEvent(event());
        expect((await getDbForChat(firstId).events.get('shared'))!.embedding).toEqual([0, 1]);
        expect((await getDbForChat(secondId).events.get('shared'))!.embedding).toEqual([1, 0]);
    });
    it('单条向量请求期间删除原库，晚到结果不能重建数据库', async () => {
        const service = new EmbeddingService();
        service.setConfig({ source: 'openai', model: 'test' } as any);
        vi.spyOn(EmbeddingClient, 'callAPI').mockImplementationOnce(async () => {
            await deleteDatabase(firstId); return [0, 1];
        });
        await expect(service.embedEvent(event())).rejects.toThrow('UserCancelled');
        expect(await Dexie.exists('Engram_' + firstId)).toBe(false);
    });
    it('穿梭合并不覆盖当前库的同 ID 记录，外来事件保留历史来源', async () => {
        const destination = getDbForChat(firstId), source = getDbForChat('test_audit_merge_source');
        await source.events.clear(); await source.entities.clear();
        const current = { ...event(), summary: '当前库用户修改后的记忆' };
        const incoming = { ...event('new-source'), summary: '历史来源的新记忆', source: { kind: 'chat' as const, fingerprint: 'other-chat' } };
        await destination.events.put(current); await source.events.bulkPut([{ ...event(), summary: '源库旧记忆' }, incoming]);
        const originalSource = await source.events.toArray();
        await useMemoryStore.getState().importDatabase(source.name);
        expect(await destination.events.get('shared')).toEqual(current);
        expect((await destination.events.get('new-source'))!.source?.kind).toBe('import');
        expect(await source.events.toArray()).toEqual(originalSource);
    });
    it('旧数据误标已嵌入但没有向量时，仍可被待处理向量任务修复', async () => {
        const db = getDbForChat(firstId), service = new EmbeddingService();
        await db.events.put({ ...event(), embedding: undefined, is_embedded: true });
        vi.spyOn(service, 'embedBatch').mockResolvedValue([{ id: 'shared', embedding: [0, 1] }]);
        expect(await service.embedUnprocessedEvents()).toEqual({ success: 1, failed: 0 });
        expect((await db.events.get('shared'))!.embedding).toEqual([0, 1]);
    });
    it('提示词替换将美元符号内容作为字面文本保留', async () => {
        const text = "符号 $& 和 $' 的原文";
        tavern.extensionSettings.engram.apiSettings = { promptTemplates: [{ id: 'audit-prompt', name: '审查模板',
            systemPrompt: '{{userInput}}', userPromptTemplate: '{{userInput}}\n{{chatHistory}}', category: 'summary', enabled: true }] };
        const context: any = { input: { text, chatHistory: text }, config: {}, metadata: {} };
        await new BuildPrompt({ templateId: 'audit-prompt' }).execute(context);
        expect(context.prompt.system).toBe(text); expect(context.prompt.user).toBe(text + '\n' + text);
    });
    it('精简联动向量化失败不会把失败事件标为已嵌入，可以继续重试', async () => {
        const db = getDbForChat(firstId), pending = { ...event(), embedding: undefined, is_embedded: false };
        await db.events.put(pending);
        tavern.extensionSettings.engram.apiSettings = { embeddingConfig: { enabled: true, trigger: 'with_trim' }, vectorConfig: { source: 'openai', model: 'test' } };
        const embed = vi.spyOn(embeddingService, 'embedBatch').mockResolvedValue([{ id: 'shared', embedding: [], error: 'API unavailable' }]);
        vi.spyOn(MacroService, 'refreshCache').mockResolvedValue();
        await new ApplyTrim().execute({ chatId: firstId, input: { eventsToMerge: [pending] }, parsedData: { events: [{ summary: '合并摘要', meta: { event: '精简' } }] },
            data: {}, config: {}, metadata: {} } as any);
        expect((await db.events.get('shared'))!.is_embedded).toBe(false);
        embed.mockResolvedValue([{ id: 'shared', embedding: [0, 1] }]);
        expect(await embeddingService.embedUnprocessedEvents()).toEqual({ success: 1, failed: 0 });
    });
    it('聊天刚切换而 Store 仍保留旧 ID 时，只删除当前宿主聊天的数据库', async () => {
        tavern.chatId = secondId;
        await useMemoryStore.getState().deleteChatDatabase();
        expect(await Dexie.exists('Engram_' + firstId)).toBe(true);
        expect(await Dexie.exists('Engram_' + secondId)).toBe(false);
    });
    it('没有当前聊天时，不根据旧 Store 状态删除历史数据库', async () => {
        tavern.chatId = null;
        await expect(useMemoryStore.getState().deleteChatDatabase()).rejects.toThrow('未连接到聊天');
        expect(await Dexie.exists('Engram_' + firstId)).toBe(true);
    });
    it('编辑摘要会使旧向量失效，单条和批量修改一致', async () => {
        const db = getDbForChat(firstId), store = useMemoryStore.getState();
        await store.updateEvent('shared', { summary: '用户修改后的新摘要' });
        expect((await db.events.get('shared'))!.embedding).toBeUndefined();
        expect((await db.events.get('shared'))!.is_embedded).toBe(false);
        await db.events.put(event());
        await store.updateEvents([{ id: 'shared', updates: { summary: '批量修改后的新摘要' } }]);
        expect((await db.events.get('shared'))!.embedding).toBeUndefined();
        expect((await db.events.get('shared'))!.is_embedded).toBe(false);
    });
    it('重新向量化失败保留已有向量，允许以后重试', async () => {
        const db = getDbForChat(firstId), service = new EmbeddingService();
        vi.spyOn(service, 'embedBatch').mockResolvedValue([{ id: 'shared', embedding: [], error: 'API unavailable' }]);
        const result = await service.reembedAllEvents();
        expect(result).toEqual({ success: 0, failed: 1 });
        expect((await db.events.get('shared'))!.embedding).toEqual([1, 0]);
    });
    it('重新向量化读取期间切换聊天，不把旧聊天向量写入同 ID 的新聊天记录', async () => {
        const db = getDbForChat(firstId), service = new EmbeddingService(), collection = db.events.filter(() => true);
        vi.spyOn(collection, 'toArray').mockImplementation(async () => {tavern.chatId = secondId; return [event()];});
        vi.spyOn(db.events, 'filter').mockReturnValue(collection);
        vi.spyOn(service, 'embedBatch').mockResolvedValue([{ id: 'shared', embedding: [0, 1] }]);
        await expect(service.reembedAllEvents()).rejects.toThrow('UserCancelled');
        expect((await getDbForChat(secondId).events.get('shared'))!.embedding).toEqual([1, 0]);
    });
    it('向量请求期间摘要被编辑，旧摘要的返回结果不能覆盖新记忆', async () => {
        const db = getDbForChat(firstId), service = new EmbeddingService();
        vi.spyOn(service, 'embedBatch').mockImplementation(async () => {
            await db.events.update('shared', { summary: '用户修改后的摘要' });
            return [{ id: 'shared', embedding: [0, 1] }];
        });
        const result = await service.embedEvents([event()]);
        expect(result).toEqual({ success: 0, failed: 1 });
        expect((await db.events.get('shared'))!.embedding).toEqual([1, 0]);
    });
});
