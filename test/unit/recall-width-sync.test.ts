import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let context: any;
let SettingsManager: typeof import('@/config/settings').SettingsManager;
let useConfigStore: typeof import('@/state/configStore').useConfigStore;

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    context = { chatId: 'width-sync', chat: [], saveSettingsDebounced: vi.fn(),
        extensionSettings: { engram: { apiSettings: { recallConfig: { enabled: true, useEmbedding: false,
            useRerank: false, usePreprocessing: false, useAgenticRAG: true, useKeywordRecall: true,
            recallReceiptWidth: 520, keywordTopK: { events: 50, entities: 30 } } } } } };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    ({ SettingsManager } = await import('@/config/settings'));
    ({ useConfigStore } = await import('@/state/configStore'));
});
afterEach(() => {vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks();});

function externalWidth(width: number) {
    const api = SettingsManager.get('apiSettings')!;
    SettingsManager.set('apiSettings', { ...api, recallConfig: { ...api.recallConfig!, recallReceiptWidth: width } });
}

describe('召回宽度的配置同步', () => {
    it('拖动保存的宽度同步到配置界面，保留正在编辑的其他召回参数', () => {
        const initial = useConfigStore.getState().recallConfig;
        useConfigStore.getState().updateRecallConfig({ ...initial, keywordTopK: { events: 17, entities: 30 } });
        externalWidth(700);
        expect(useConfigStore.getState().recallConfig).toMatchObject({ recallReceiptWidth: 700,
            keywordTopK: { events: 17, entities: 30 }, useEmbedding: false, useAgenticRAG: true });
        vi.advanceTimersByTime(500);
        expect(SettingsManager.get('apiSettings')?.recallConfig).toMatchObject({ recallReceiptWidth: 700,
            keywordTopK: { events: 17, entities: 30 }, useEmbedding: false, useAgenticRAG: true });
    });

    it('已排队的旧保存不能覆盖后来拖动设置的宽度', () => {
        const initial = useConfigStore.getState().recallConfig;
        useConfigStore.getState().updateRecallConfig({ ...initial, recallReceiptWidth: 650 });
        externalWidth(750);
        vi.advanceTimersByTime(500);
        expect(SettingsManager.get('apiSettings')?.recallConfig?.recallReceiptWidth).toBe(750);
        expect(useConfigStore.getState().recallConfig.recallReceiptWidth).toBe(750);
    });

    it('无关设置通知不覆盖尚未提交的宽度输入', () => {
        const initial = useConfigStore.getState().recallConfig;
        useConfigStore.getState().updateRecallConfig({ ...initial, recallReceiptWidth: 650 });
        SettingsManager.set('theme', 'odysseia');
        expect(useConfigStore.getState().recallConfig.recallReceiptWidth).toBe(650);
        vi.advanceTimersByTime(500);
        expect(SettingsManager.get('apiSettings')?.recallConfig?.recallReceiptWidth).toBe(650);
    });

    it('外部宽度同步不触发重复保存或配置通知循环', () => {
        externalWidth(700);
        expect(useConfigStore.getState().recallConfig.recallReceiptWidth).toBe(700);
        const saves = context.saveSettingsDebounced.mock.calls.length;
        vi.advanceTimersByTime(2000);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(saves);
    });
});
