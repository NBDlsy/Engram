import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDbForChat } from '@/data/db';
import { SettingsManager } from '@/config/settings';
import { useMemoryStore } from '@/state/memoryStore';
import { MacroService } from '@/integrations/tavern';
import { EmbeddingClient } from '@/integrations/embedding/EmbeddingClient';
import { ImportTextTask } from '@/modules/batch/tasks/ImportTextTask';
import { BatchEngine } from '@/modules/batch/engine/BatchEngine';
import { BatchUtils } from '@/modules/batch/utils/BatchUtils';
import { llmAdapter } from '@/integrations/llm/Adapter';

vi.mock('@/integrations/llm/Adapter', () => ({ llmAdapter: { generate: vi.fn() } }));
const entityInput = vi.hoisted(() => vi.fn());
vi.mock('@/modules/workflow/definitions/EntityWorkflow', async () => {
    const { SaveEntity } = await import('@/modules/workflow/steps/persistence/SaveEntity');
    return { createEntityWorkflow: () => ({ name: 'EntityWorkflow', steps: [
        { name: 'ModelResponse', execute(context: any) {
            entityInput(context.input.chatHistory);
            context.parsedData = { entities: [{ name: 'Alice', type: 'char', profile: { location: 'market' } }] };
        } }, new SaveEntity(),
    ] }) };
});

let chatId: string;
let sequence = 0;
let settings: any;
beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    chatId = `import-real-${++sequence}`;
    settings = { syncConfig: { enabled: false, autoSync: false }, apiSettings: {
        vectorConfig: { source: 'openai' },
    } };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue({
        chatId, chat: [], characters: [], extensionSettings: { engram: settings },
    } as any);
    useMemoryStore.getState().reset();
    entityInput.mockClear();
    vi.spyOn(MacroService, 'refreshEngramCache').mockResolvedValue();
    vi.spyOn(MacroService, 'refreshCache').mockResolvedValue();
    vi.spyOn(EmbeddingClient, 'callAPI').mockResolvedValue([0.1, 0.2]);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function run(mode: 'fast' | 'detailed', text = 'Alice went to the market.', chunkSize = 2000) {
    const engine = new BatchEngine();
    await engine.execute(new ImportTextTask(text, { mode, chunkSize, overlapSize: 0 }));
    return engine.getQueueState();
}

describe('ImportTextTask 使用真实工作流与数据库', () => {
    it('快速导入保存原文并持久化向量，不改变聊天总结进度', async () => {
        const db = getDbForChat(chatId);
        await db.meta.put({ key: 'scope_state', value: { last_summarized_floor: 20 } });
        const result = await run('fast');
        const events = await db.events.toArray();
        expect(result.tasks[0].status).toBe('done');
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ embedding: [0.1, 0.2], is_embedded: true });
        expect(events[0].summary).toContain('Alice went to the market.');
        expect((await db.meta.get('scope_state'))?.value).toEqual({ last_summarized_floor: 20 });
    });

    it('详细导入读取 context.output，保存摘要、向量和实体且不重复保存原文', async () => {
        vi.spyOn(BatchUtils, 'summarizeChunk').mockResolvedValue('{"events":[{"summary":"Alice shopping","meta":{"event":"market"}}]}');
        const result = await run('detailed');
        const db = getDbForChat(chatId);
        const events = await db.events.toArray();
        expect(result.tasks[0].status).toBe('done');
        expect(events).toHaveLength(1);
        expect(events[0].summary).toContain('Alice shopping');
        expect(events[0].is_embedded).toBe(true);
        expect(await db.entities.count()).toBe(1);
        expect(entityInput).toHaveBeenCalledWith('Alice went to the market.');
    });

    it.each(['', 'not JSON', '{"events":[]}'])('摘要无效时降级保存原文：%s', async response => {
        vi.spyOn(BatchUtils, 'summarizeChunk').mockResolvedValue(response);
        expect((await run('detailed')).tasks[0].status).toBe('done');
        expect((await getDbForChat(chatId).events.toArray())[0].summary).toContain('Alice went to the market.');
        expect(entityInput).not.toHaveBeenCalled();
    });

    it('片段部分失败时保留成功片段，并将队列标记为错误', async () => {
        const save = useMemoryStore.getState().saveEvents;
        vi.spyOn(useMemoryStore.getState(), 'saveEvents')
            .mockImplementationOnce(save).mockRejectedValueOnce(new Error('quota exceeded'));
        const result = await run('fast', 'abcd', 2);
        expect(await getDbForChat(chatId).events.count()).toBe(1);
        expect(result.tasks[0].status).toBe('error');
        expect(result.tasks[0].error).toContain('1/2');
    });

    it('向量请求失败时保留已入库内容，同时报告错误', async () => {
        vi.mocked(EmbeddingClient.callAPI).mockRejectedValue(new Error('embedding unavailable'));
        const result = await run('fast');
        expect(result.tasks[0].status).toBe('error');
        expect(await getDbForChat(chatId).events.count()).toBe(1);
        expect((await getDbForChat(chatId).events.toArray())[0].is_embedded).toBe(false);
    });

    it('未配置向量服务时仍可保存原文', async () => {
        settings.apiSettings = {};
        expect((await run('fast')).tasks[0].status).toBe('done');
        expect(await getDbForChat(chatId).events.count()).toBe(1);
        expect(EmbeddingClient.callAPI).not.toHaveBeenCalled();
    });

    it('向量请求期间切换聊天，结果只写回原聊天，导入标为中止', async () => {
        const originalChatId = chatId;
        const otherDb = getDbForChat('import-other');
        vi.mocked(EmbeddingClient.callAPI).mockImplementationOnce(async () => {
            vi.mocked(window.SillyTavern.getContext).mockReturnValue({
                chatId: 'import-other', chat: [], characters: [], extensionSettings: { engram: settings },
            } as any);
            return [0.3, 0.4];
        });
        const result = await run('fast', 'abcd', 2);
        const events = await getDbForChat(originalChatId).events.toArray();
        expect(events).toHaveLength(1);
        expect(events[0].embedding).toEqual([0.3, 0.4]);
        expect(await otherDb.events.count()).toBe(0);
        expect(result.tasks[0].status).toBe('skipped');
    });

    it('导入摘要模板使用外部片段作为 chatHistory', async () => {
        settings.apiSettings.promptTemplates = [{ category: 'summary', enabled: true, systemPrompt: 'summarize', userPromptTemplate: '{{chatHistory}}' }];
        vi.mocked(llmAdapter.generate).mockResolvedValue({ success: true, content: '{}', tokenUsage: 0 } as any);
        await BatchUtils.summarizeChunk('EXTERNAL TEXT', 0);
        expect(llmAdapter.generate).toHaveBeenCalledWith(expect.objectContaining({ userPrompt: 'EXTERNAL TEXT' }));
    });

    it('非法分片大小报错，不进入死循环', async () => {
        const result = await run('fast', 'text', 0);
        expect(result.isRunning).toBe(false);
        expect(EmbeddingClient.callAPI).not.toHaveBeenCalled();
    });
});
