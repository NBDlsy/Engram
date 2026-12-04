import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { injector } from '@/modules/rag/injection/Injector';
import { retriever } from '@/modules/rag/retrieval/Retriever';
import { preprocessor } from '@/modules/preprocessing';
import { MacroService, TavernEventType } from '@/integrations/tavern';

const handlers = new Map<string, (...args: any[]) => any>();
let context: any;
beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    context = {
        chatId: 'injector-A', chat: [{ name: 'User', is_user: true, mes: 'Alice' }],
        eventSource: { on: (event: string, handler: any) => handlers.set(event, handler) },
        extensionSettings: { engram: { apiSettings: { recallConfig: {
            enabled: false, useKeywordRecall: true, usePreprocessing: false,
        } } } },
    };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    vi.spyOn(preprocessor, 'getConfig').mockReturnValue({ enabled: false } as any);
    vi.spyOn(MacroService, 'refreshCache').mockResolvedValue();
    vi.spyOn(MacroService, 'refreshCacheWithNodes').mockResolvedValue();
    vi.spyOn(retriever, 'search').mockResolvedValue({ nodes: [{ id: 'event', summary: 'memory' }], entries: [] } as any);
    injector.init();
    await handlers.get(TavernEventType.CHAT_CHANGED)!();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('仅关键词模式会执行检索并注入召回结果', async () => {
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith([{ id: 'event', summary: 'memory' }]);
});

it('关闭全部召回功能时不执行检索', async () => {
    context.extensionSettings.engram.apiSettings.recallConfig.useKeywordRecall = false;
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).not.toHaveBeenCalled();
});

it('检索返回前切换聊天时，不能将旧结果注入新聊天', async () => {
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        context.chatId = 'injector-B';
        return { nodes: [{ id: 'old-event', summary: 'A memory' }], entries: [] } as any;
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});
