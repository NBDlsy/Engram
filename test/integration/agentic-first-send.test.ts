import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import { getDbForChat } from '@/data/db';
import type { EventNode } from '@/data/types/graph';
import { llmAdapter } from '@/integrations/llm/Adapter';
import { MacroService, TavernEventType, WorldInfoService } from '@/integrations/tavern';
import { EjsProcessor } from '@/integrations/tavern/prompt/ejsProcessor';
import { injector } from '@/modules/rag/injection/Injector';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';
import { brainRecallCache } from '@/modules/rag/retrieval/BrainRecallCache';
import { retriever } from '@/modules/rag/retrieval/Retriever';
import { storyContextService } from '@/modules/memory/StoryContextService';
import { useMemoryStore } from '@/state/memoryStore';
import { notificationService } from '@/ui/services/NotificationService';
import { recallDecisionDisplay } from '@/ui/services/RecallDecisionDisplay';

// 只替换模型和宿主边界，预处理、目录构建、重试、检索与注入均执行实际代码。
const chatId = 'agentic-first-send';
const handlers = new Map<string, (...args: any[]) => any>();
let tavern: any;
const events: EventNode[] = Array.from({ length: 6 }, (_, index) => ({
    id: `first-event-${index}`, summary: `Alice 的约定 ${index}`, level: 0, timestamp: index + 1,
    is_archived: true, is_embedded: false, significance_score: 0.8,
    source_range: { start_index: 1, end_index: 1 },
    structured_kv: { event: `约定 ${index}`, role: ['Alice'], location: ['钟楼'], time_anchor: '', logic: [], causality: '' }
}));
const empty = '<recall_decision>{"recalls":[]}</recall_decision>';
const selected = '<recall_decision>' + JSON.stringify({
    recalls: events.map(event => ({ id: event.id, score: 0.9, reason: '本轮的相关约定' }))
}) + '</recall_decision>';

beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    MacroService.clearCache(); storyContextService.clear(); recallCorpusCache.invalidate(); recallDecisionDisplay.clear();
    tavern = {
        chatId, chat: [{ name: 'User', is_user: true, mes: 'Alice' }], characters: [],
        eventSource: { on: (event: string, handler: any) => {
            const previous = handlers.get(event);
            handlers.set(event, previous ? async (...args: any[]) => { await previous(...args); await handler(...args); } : handler);
        } },
        extensionSettings: { engram: {
            globalPreviewEnabled: false,
            preprocessingConfig: { enabled: true, autoTrigger: true, preview: false, templateId: 'legacy-agentic' },
            apiSettings: {
                recallConfig: { ...DEFAULT_RECALL_CONFIG, useAgenticRAG: true, usePreprocessing: true,
                    useEmbedding: false, useRerank: false, selection: { enabled: false }, storyContext: { enabled: false } },
                promptTemplates: [{ id: 'legacy-agentic', name: '旧自定义召回模板', category: 'preprocessing', enabled: true,
                    systemPrompt: '选择相关事件并输出 recall_decision JSON。', userPromptTemplate: '{{userInput}}' }]
            }
        } }
    };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(tavern);
    await useMemoryStore.getState().initChat();
    const db = getDbForChat(chatId);
    await db.events.clear(); await db.entities.clear(); await db.meta.delete('story_context');
    await db.events.bulkPut(events);
    vi.spyOn(WorldInfoService, 'getActivatedWorldInfo').mockResolvedValue('');
    vi.spyOn(WorldInfoService, 'getScopes').mockReturnValue({ global: [], chat: [] } as any);
    vi.spyOn(EjsProcessor, 'processEJSMacros').mockImplementation(async items => items);
    vi.spyOn(notificationService, 'running').mockReturnValue(undefined as any);
    vi.spyOn(notificationService, 'remove').mockImplementation(() => {});
    vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    injector.init();
    await handlers.get(TavernEventType.CHAT_CHANGED)!();
});
afterEach(() => {
    vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks();
    MacroService.clearCache(); storyContextService.clear(); recallCorpusCache.invalidate();
});
const send = () => handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);

it.each([21, 23])('实际发送中模型返回 %s 条，回执、宏注入和结果均限制为 20 条', async count => {
    tavern.extensionSettings.engram.apiSettings.recallConfig.selection = { enabled: true, eventLimit: 20, maxTokens: 1 };
    const extra = Array.from({ length: count }, (_, index) => ({ ...events[0], id: `receipt-limit-${index}`, summary: `约定 ${index}` }));
    await getDbForChat(chatId).events.bulkPut(extra);
    const recalls = extra.map((event, index) => ({ id: event.id, score: 0.99 - index / 100, reason: '模型选择' }));
    const decision = JSON.stringify({ recalls });
    vi.spyOn(llmAdapter, 'generate').mockResolvedValue({ success: true, content: `<recall_decision>${decision}</recall_decision>` });
    const apply = vi.spyOn(MacroService, 'refreshCacheWithNodes');
    await send();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0].map(event => event.id)).toEqual(extra.slice(0, 20).map(event => event.id));
    expect(recallDecisionDisplay.record).toHaveBeenCalledWith(chatId, tavern.chat[0], expect.objectContaining({
        decision, status: 'applied', events: 20, detail: expect.stringContaining(`过滤 ${count - 20} 条`)
    }));
    const saved = vi.mocked(recallDecisionDisplay.record).mock.calls[0][2];
    expect(JSON.parse(saved.appliedDecision!).recalls.map((item: any) => item.id)).toEqual(extra.slice(0, 20).map(event => event.id));
    expect(llmAdapter.generate).toHaveBeenCalledTimes(1);
});

it('首次为空后自动复查命中六条，旧自定义模板的两次请求都包含目录', async () => {
    const generate = vi.spyOn(llmAdapter, 'generate')
        .mockResolvedValueOnce({ success: true, content: empty })
        .mockResolvedValueOnce({ success: true, content: selected });
    await send();
    expect(generate).toHaveBeenCalledTimes(2);
    for (const [request] of generate.mock.calls) {
        for (const event of events) {expect(request.userPrompt).toContain(`id="${event.id}"`);}
        expect((request.userPrompt.match(/<record /g) || []).length).toBe(6);
    }
    expect(generate.mock.calls[1][0].userPrompt).toContain('唯一一次复查');
    expect(recallDecisionDisplay.record).toHaveBeenCalledWith(chatId, tavern.chat[0], expect.objectContaining({
        status: 'applied', events: 6, detail: expect.stringContaining('自动复查一次')
    }));
    expect(tavern.chat[0].mes).toBe('Alice');
});

it('两次空决策先完成关键词兜底，删除后立即重发能重新执行 Agentic', async () => {
    const generate = vi.spyOn(llmAdapter, 'generate')
        .mockResolvedValueOnce({ success: true, content: empty })
        .mockResolvedValueOnce({ success: true, content: empty })
        .mockResolvedValueOnce({ success: true, content: selected });
    await send();
    expect(generate).toHaveBeenCalledTimes(2);
    expect(recallDecisionDisplay.record).toHaveBeenLastCalledWith(chatId, tavern.chat[0], expect.objectContaining({
        status: 'fallback', events: 6, detail: expect.stringContaining('关键词兜底')
    }));
    tavern.chat.pop();
    await handlers.get(TavernEventType.MESSAGE_DELETED)!(0);
    tavern.chat.push({ name: 'User', is_user: true, mes: 'Alice' });
    await send();
    expect(generate).toHaveBeenCalledTimes(3);
    expect(recallDecisionDisplay.record).toHaveBeenLastCalledWith(chatId, tavern.chat[0], expect.objectContaining({
        status: 'applied', events: 6
    }));
});


it.each(['normal', 'regenerate', 'swipe'])('Agentic 成功召回后多次 %s 模型重试，不重复模型筛选、检索或类脑轮次', async type => {
    tavern.extensionSettings.engram.apiSettings.recallConfig.brainRecall = { ...DEFAULT_RECALL_CONFIG.brainRecall, enabled: true };
    const generate = vi.spyOn(llmAdapter, 'generate').mockResolvedValue({ success: true, content: selected });
    const search = vi.spyOn(retriever, 'agenticSearch');
    const apply = vi.spyOn(MacroService, 'refreshCacheWithNodes');
    await send();
    const round = brainRecallCache.getCurrentRound();
    expect(round).toBeGreaterThan(0);
    const receipt = vi.mocked(recallDecisionDisplay.record).mock.calls[0][2];
    await vi.advanceTimersByTimeAsync(1000);
    for (let attempt = 0; attempt < 3; attempt++) {
        await handlers.get(TavernEventType.GENERATION_ENDED)!();
        tavern.chat = tavern.chat.map(({ _engram_processed, ...message }: any) => ({ ...message }));
        await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(type, { automatic_trigger: false }, false);
    }
    expect(generate).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(brainRecallCache.getCurrentRound()).toBe(round);
    expect(recallDecisionDisplay.record).toHaveBeenLastCalledWith(chatId, tavern.chat[0], receipt);
    expect(MacroService.getMemorySummaries()).toContain(events[0].summary);
});
