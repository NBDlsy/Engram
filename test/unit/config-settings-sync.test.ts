import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let context: any;
let callbacks: Map<string, Set<(...args: any[]) => void>>;
let SettingsManager: typeof import('@/config/settings').SettingsManager;
let useConfigStore: typeof import('@/state/configStore').useConfigStore;

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    callbacks = new Map();
    context = { chatId: 'config-sync', chat: [], extensionSettings: { engram: {
        apiSettings: { recallConfig: { enabled: true, useEmbedding: true, useAgenticRAG: false,
            recallReceiptWidth: 520, keywordTopK: { events: 50, entities: 30 } },
            embeddingConfig: { enabled: true, concurrency: 5, trigger: 'with_trim' },
            vectorConfig: { source: 'openai', model: 'existing-model' }, preserved: 'other-api-setting' },
        preprocessingConfig: { enabled: true, templateId: 'existing-template' },
    } }, saveSettingsDebounced: vi.fn(), eventSource: {
        on: vi.fn((event: string, callback: (...args: any[]) => void) => {
            if (!callbacks.has(event)) {callbacks.set(event, new Set());}
            callbacks.get(event)!.add(callback);
        }),
        removeListener: vi.fn((event: string, callback: (...args: any[]) => void) => callbacks.get(event)?.delete(callback)),
    } };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    ({ SettingsManager } = await import('@/config/settings'));
});

afterEach(() => {vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks();});

async function loadStore() {
    ({ useConfigStore } = await import('@/state/configStore'));
    SettingsManager.initSettings();
    context.saveSettingsDebounced.mockClear();
}

function remoteSettings() {
    const api = context.extensionSettings.engram.apiSettings;
    return { ...context.extensionSettings.engram, apiSettings: { ...api,
        recallConfig: { ...api.recallConfig, useEmbedding: false, useAgenticRAG: true },
        embeddingConfig: { ...api.embeddingConfig, enabled: false },
    }, preprocessingConfig: { enabled: false, templateId: 'remote-template' } };
}

describe('酒馆账号设置与配置界面同步', () => {
    it('插件先加载、账号设置后就绪时恢复关闭向量的状态，不写回默认开启值', async () => {
        const saved = remoteSettings();
        delete context.extensionSettings;
        await loadStore();
        expect(useConfigStore.getState().recallConfig.useEmbedding).toBe(true);
        context.extensionSettings = { engram: saved };
        SettingsManager.initSettings();
        expect(useConfigStore.getState().recallConfig.useEmbedding).toBe(false);
        expect(useConfigStore.getState().embeddingConfig.enabled).toBe(false);
        useConfigStore.getState().updateEnableAnimations(false);
        vi.advanceTimersByTime(500);
        expect(context.extensionSettings.engram.apiSettings.recallConfig.useEmbedding).toBe(false);
        expect(context.extensionSettings.engram.apiSettings.embeddingConfig.enabled).toBe(false);
    });

    it.each(['settings_loaded', 'settings_loaded_after', 'extension_settings_loaded', 'settings_updated'])(
        '酒馆触发 %s 后刷新所有开关和模型配置，不产生自动保存循环', async event => {
            await loadStore();
            context.extensionSettings.engram = remoteSettings();
            context.extensionSettings.engram.apiSettings.vectorConfig.model = 'remote-model';
            callbacks.get(event)?.forEach(callback => callback());
            expect(useConfigStore.getState().recallConfig).toMatchObject({ useEmbedding: false, useAgenticRAG: true });
            expect(useConfigStore.getState().embeddingConfig.enabled).toBe(false);
            expect(useConfigStore.getState().vectorConfig.model).toBe('remote-model');
            expect(useConfigStore.getState().preprocessingConfig).toEqual({ enabled: false, templateId: 'remote-template' });
            vi.advanceTimersByTime(2000);
            expect(context.saveSettingsDebounced).not.toHaveBeenCalled();
        });

    it('其他入口关闭向量后，修改外观不能把向量或预处理重新打开', async () => {
        await loadStore();
        SettingsManager.set('apiSettings', remoteSettings().apiSettings);
        SettingsManager.set('preprocessingConfig', { enabled: false, templateId: 'remote-template' } as any);
        useConfigStore.getState().updateEnableAnimations(false);
        vi.advanceTimersByTime(500);
        expect(context.extensionSettings.engram.apiSettings.recallConfig.useEmbedding).toBe(false);
        expect(context.extensionSettings.engram.apiSettings.embeddingConfig.enabled).toBe(false);
        expect(context.extensionSettings.engram.preprocessingConfig).toEqual({ enabled: false, templateId: 'remote-template' });
        expect(context.extensionSettings.engram.apiSettings.preserved).toBe('other-api-setting');
    });

    it('未保存的关键词参数保留，外部变更的向量和宽度同步后一起正确保存', async () => {
        await loadStore();
        const state = useConfigStore.getState();
        state.updateRecallConfig({ ...state.recallConfig, keywordTopK: { events: 17, entities: 30 } });
        const remote = remoteSettings().apiSettings;
        remote.recallConfig.recallReceiptWidth = 700;
        SettingsManager.set('apiSettings', remote);
        expect(useConfigStore.getState().recallConfig).toMatchObject({ useEmbedding: false,
            recallReceiptWidth: 700, keywordTopK: { events: 17, entities: 30 } });
        vi.advanceTimersByTime(500);
        expect(context.extensionSettings.engram.apiSettings.recallConfig).toMatchObject({ useEmbedding: false,
            recallReceiptWidth: 700, keywordTopK: { events: 17, entities: 30 } });
    });

    it('保存只写实际改动的字段，保留未发通知的最新账号设置及其他插件数据', async () => {
        await loadStore();
        const state = useConfigStore.getState();
        state.updateRecallConfig({ ...state.recallConfig, keywordTopK: { events: 17, entities: 30 } });
        context.extensionSettings.engram = remoteSettings();
        context.extensionSettings.otherPlugin = { value: 'keep' };
        vi.advanceTimersByTime(500);
        expect(context.extensionSettings.engram.apiSettings.recallConfig).toMatchObject({ useEmbedding: false,
            keywordTopK: { events: 17, entities: 30 } });
        expect(context.extensionSettings.engram.preprocessingConfig).toEqual({ enabled: false, templateId: 'remote-template' });
        expect(context.extensionSettings.otherPlugin).toEqual({ value: 'keep' });
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    it('账号接口尚未就绪时保留本地编辑，配置就绪后只提交该编辑', async () => {
        const saved = remoteSettings();
        delete context.extensionSettings;
        await loadStore();
        useConfigStore.getState().updateEnableAnimations(false);
        vi.advanceTimersByTime(500);
        expect(context.saveSettingsDebounced).not.toHaveBeenCalled();
        context.extensionSettings = { engram: saved };
        SettingsManager.initSettings();
        vi.advanceTimersByTime(500);
        expect(context.extensionSettings.engram.apiSettings.enableAnimations).toBe(false);
        expect(context.extensionSettings.engram.apiSettings.recallConfig.useEmbedding).toBe(false);
    });

    it('手动保存立即提交实际编辑，不等防抖且不重写未编辑的模型配置', async () => {
        await loadStore();
        useConfigStore.getState().updateConfig('globalPreviewEnabled', false);
        useConfigStore.getState().saveConfig();
        expect(context.extensionSettings.engram.globalPreviewEnabled).toBe(false);
        expect(context.extensionSettings.engram.apiSettings.vectorConfig).toEqual({ source: 'openai', model: 'existing-model' });
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(500);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    it('宿主重建事件源且未提供 removeListener 时仍能刷新配置，同一事件源不重复订阅', async () => {
        await loadStore();
        const previous = context.eventSource;
        const registered = new Map<string, (...args: any[]) => void>();
        context.eventSource = { on: vi.fn((event: string, callback: (...args: any[]) => void) => registered.set(event, callback)) };
        context.extensionSettings.engram = remoteSettings();
        SettingsManager.initSettings();
        registered.get('settings_loaded_after')?.();
        SettingsManager.getSettings();
        SettingsManager.initSettings();
        expect(context.eventSource.on).toHaveBeenCalledTimes(4);
        expect(useConfigStore.getState().recallConfig.useEmbedding).toBe(false);
        expect(previous.removeListener).not.toHaveBeenCalled();
    });
});
