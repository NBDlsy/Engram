import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MacroService } from '@/integrations/tavern/prompt/macros';
import { WorldInfoService } from '@/integrations/tavern';
import { EjsProcessor } from '@/integrations/tavern/prompt/ejsProcessor';
import { useMemoryStore } from '@/state/memoryStore';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
function setChat(chatId: string) {
    vi.mocked(window.SillyTavern.getContext).mockReturnValue({ chatId, chat: [], characters: [] } as any);
}
beforeEach(() => {
    vi.restoreAllMocks();
    setChat('A');
    MacroService.clearCache();
    const store = useMemoryStore.getState();
    vi.spyOn(store, 'getEventSummaries').mockResolvedValue('new memory');
    vi.spyOn(store, 'getArchivedEventSummaries').mockResolvedValue('new archive');
    vi.spyOn(store, 'getEntityStates').mockResolvedValue('new entities');
    vi.spyOn(store, 'getAgenticIndex').mockResolvedValue('new index');
    vi.spyOn(store, 'getPureActiveEvents').mockResolvedValue('new active');
    vi.spyOn(WorldInfoService, 'getActivatedWorldInfo').mockResolvedValue('new worldbook');
    vi.spyOn(EjsProcessor, 'processEJSMacros').mockImplementation(async items => items);
});
afterEach(() => { vi.restoreAllMocks(); MacroService.clearCache(); });

it.each(['switch', 'same-chat', 'clear'] as const)('过期记忆刷新不能覆盖新缓存：%s', async mode => {
    const old = deferred<string>();
    const entered = deferred<void>();
    vi.mocked(useMemoryStore.getState().getEventSummaries).mockImplementationOnce(() => {
        entered.resolve(); return old.promise;
    });
    const pending = MacroService.refreshEngramCache();
    await entered.promise;
    if (mode === 'switch') {setChat('B');}
    if (mode !== 'same-chat') {MacroService.clearCache();}
    if (mode !== 'clear') {await MacroService.refreshEngramCache();}
    old.resolve('A private memory');
    await pending;
    expect(MacroService.getSummaries()).toBe(mode === 'clear' ? '' : 'new memory');
    expect(MacroService.getEntityStates()).toBe(mode === 'clear' ? '' : 'new entities');
});

it.each([false, true])('旧世界书请求成功或失败都不能污染新聊天：reject=%s', async fail => {
    const old = deferred<string>();
    vi.mocked(WorldInfoService.getActivatedWorldInfo).mockReturnValueOnce(old.promise);
    const pending = MacroService.refreshWorldbookCache();
    setChat('B');
    MacroService.clearCache();
    await MacroService.refreshWorldbookCache();
    if (fail) {old.reject(new Error('old request failed'));}
    else {old.resolve('A private worldbook');}
    await pending;
    expect(MacroService.getWorldbookContext()).toBe('new worldbook');
});

it('RAG 节点刷新也遵循缓存隔离', async () => {
    const old = deferred<string>();
    const entered = deferred<void>();
    vi.mocked(useMemoryStore.getState().getEventSummaries).mockImplementationOnce(() => {
        entered.resolve(); return old.promise;
    });
    const pending = MacroService.refreshCacheWithNodes([{ id: 'old-event', summary: 'A' }]);
    await entered.promise;
    setChat('B');
    MacroService.clearCache();
    await MacroService.refreshEngramCache();
    old.resolve('A recall');
    await pending;
    expect(MacroService.getSummaries()).toBe('new memory');
});

it('同聊天的召回在注入读取期间取消，不提交晚到的记忆和实体', async () => {
    await MacroService.refreshEngramCache();
    const old = deferred<string>();
    const entered = deferred<void>();
    let current = true;
    vi.mocked(useMemoryStore.getState().getEventSummaries).mockImplementationOnce(() => {
        entered.resolve(); return old.promise;
    });
    const pending = MacroService.refreshCacheWithNodes([{ id: 'old-event', summary: 'A' }], [], () => current);
    await entered.promise;
    current = false;
    old.resolve('取消后晚到的记忆');
    await pending;
    expect(MacroService.getSummaries()).toBe('new memory');
    expect(MacroService.getEntityStates()).toBe('new entities');
});
