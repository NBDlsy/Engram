import { type EngramSettings, SettingsManager } from '@/config/settings';
import {
    type CustomMacro,
    DEFAULT_EMBEDDING_CONFIG,
    type EmbeddingConfig,
    type GlobalRegexConfig,
    type RecallConfig,
    type RerankConfig,
    type VectorConfig,
    getDefaultAPISettings,
} from '@/config/types/defaults';
import type { EntityExtractConfig } from '@/config/types/memory';
import { normalizeRecallReceiptWidth } from '@/config/types/rag';
import { create } from 'zustand';

// 采用 debounce，防止高频 UI 调整（如滑块）导致的存取风暴
let saveTimeout: NodeJS.Timeout | null = null;
const debouncedSave = () => {
    if (saveTimeout) {clearTimeout(saveTimeout);}
    saveTimeout = setTimeout(() => {
        // 等待期间聊天拖动也可能更新宽度，保存执行时再读取最新状态。
        const state = useConfigStore.getState();
        const currentSettings = SettingsManager.getSettings();
        
        // 我们需要把原本在 apiSettings 中的对象再装配进去
        const newApiSettings = {
            ...currentSettings.apiSettings,
            customMacros: state.customMacros,
            embeddingConfig: state.embeddingConfig,
            enableAnimations: state.enableAnimations,
            entityExtractConfig: state.entityExtractConfig,
            recallConfig: state.recallConfig,
            regexConfig: state.regexConfig,
            rerankConfig: state.rerankConfig,
            vectorConfig: state.vectorConfig,
        };

        // 直接更新 SettingsManager
        SettingsManager.set('apiSettings', newApiSettings as any);
        SettingsManager.set('summarizerConfig', state.summarizerConfig);
        SettingsManager.set('preprocessingConfig', state.preprocessingConfig);
        SettingsManager.set('globalPreviewEnabled', state.globalPreviewEnabled);
        SettingsManager.set('linkedDeletion', state.linkedDeletion);
        SettingsManager.set('glassSettings', state.glassSettings);
        SettingsManager.set('syncConfig', state.syncConfig);
    }, 500);
};

export interface ConfigState {
    // API & Core
    vectorConfig: VectorConfig;
    rerankConfig: RerankConfig;
    recallConfig: RecallConfig;
    regexConfig: GlobalRegexConfig;
    entityExtractConfig: EntityExtractConfig;
    embeddingConfig: EmbeddingConfig;
    customMacros: CustomMacro[];
    
    // UI & Settings
    enableAnimations: boolean;
    summarizerConfig: EngramSettings['summarizerConfig'];
    globalPreviewEnabled: boolean;
    preprocessingConfig: EngramSettings['preprocessingConfig'];
    linkedDeletion: EngramSettings['linkedDeletion'];
    glassSettings: EngramSettings['glassSettings'];
    syncConfig: EngramSettings['syncConfig'];

    // Legacy manual updates & status
    hasChanges: boolean;

    // Generic Updater
    updateConfig: <K extends keyof ConfigState>(key: K, value: ConfigState[K] | ((prev: ConfigState[K]) => ConfigState[K])) => void;

    // Specific updaters (kept for backward compatibility, ideally we move towards updateConfig)
    updateVectorConfig: (config: VectorConfig) => void;
    updateRerankConfig: (config: RerankConfig) => void;
    updateRecallConfig: (config: RecallConfig) => void;
    updateRegexConfig: (config: GlobalRegexConfig) => void;
    updateEntityExtractConfig: (config: EntityExtractConfig) => void;
    updateEmbeddingConfig: (config: EmbeddingConfig) => void;
    updateEnableAnimations: (enabled: boolean) => void;

    // Batch update to reduce re-renders
    updateMultipleConfigs: (updates: Partial<ConfigState>) => void;

    addCustomMacro: () => void;
    updateCustomMacro: (id: string, updates: Partial<CustomMacro>) => void;
    deleteCustomMacro: (id: string) => void;
    toggleCustomMacro: (id: string) => void;

    saveConfig: () => void; // Legacy manual save
}

const defaults = getDefaultAPISettings();
const globalSettings = SettingsManager.getSettings();
const savedContext: any = globalSettings.apiSettings || {};

export const useConfigStore = create<ConfigState>((set) => ({
    // Init from SettingsManager
    addCustomMacro: () => set((state) => {
        const newMacro: CustomMacro = {
            id: `custom_${Date.now()}`,
            name: '新宏',
            content: '',
            enabled: true,
            createdAt: Date.now(),
        };
        return { customMacros: [...state.customMacros, newMacro], hasChanges: true };
    }),
    customMacros: savedContext.customMacros || defaults.customMacros || [],
    deleteCustomMacro: (id) => set((state) => ({
        customMacros: state.customMacros.filter(m => m.id !== id),
        hasChanges: true
    })),
    embeddingConfig: savedContext.embeddingConfig || defaults.embeddingConfig || DEFAULT_EMBEDDING_CONFIG,
    enableAnimations: savedContext.enableAnimations ?? defaults.enableAnimations ?? true,
    entityExtractConfig: savedContext.entityExtractConfig || defaults.entityExtractConfig || { enabled: false, trigger: 'floor', floorInterval: 10, keepRecentCount: 5 },
    glassSettings: globalSettings.glassSettings || { enabled: true, opacity: 0.3, blur: 10 },
    globalPreviewEnabled: globalSettings.globalPreviewEnabled ?? true,

    hasChanges: false,
    linkedDeletion: globalSettings.linkedDeletion || { enabled: false, deleteWorldbook: false, deleteChatWorldbook: false, deleteIndexedDB: false, showConfirmation: true },
    preprocessingConfig: globalSettings.preprocessingConfig || null,
    recallConfig: savedContext.recallConfig || defaults.recallConfig!,
    regexConfig: savedContext.regexConfig || defaults.regexConfig!,
    rerankConfig: savedContext.rerankConfig || defaults.rerankConfig!,

    saveConfig: () => {
        debouncedSave();
        set({ hasChanges: false });
    },

    summarizerConfig: globalSettings.summarizerConfig || {},

    syncConfig: globalSettings.syncConfig || { enabled: false, autoSync: true, uploadInterval: 60 },
    toggleCustomMacro: (id) => set((state) => ({
        customMacros: state.customMacros.map(m => m.id === id ? { ...m, enabled: !m.enabled } : m),
        hasChanges: true
    })),
    updateConfig: (key, value) => {
        set((state) => {
            const nextValue = typeof value === 'function' ? (value as any)(state[key]) : value;
            return { [key]: nextValue, hasChanges: true } as any;
        });
    },
    updateCustomMacro: (id, updates) => set((state) => ({
        customMacros: state.customMacros.map(m => m.id === id ? { ...m, ...updates } : m),
        hasChanges: true
    })),
    updateEmbeddingConfig: (config) => set({ embeddingConfig: config, hasChanges: true }),
    updateEnableAnimations: (enabled) => set({ enableAnimations: enabled, hasChanges: true }),
    updateEntityExtractConfig: (config) => set({ entityExtractConfig: config, hasChanges: true }),

    updateMultipleConfigs: (updates) => set({ ...updates, hasChanges: true }),

    updateRecallConfig: (config) => set({ recallConfig: config, hasChanges: true }),

    updateRegexConfig: (config) => set({ regexConfig: config, hasChanges: true }),

    updateRerankConfig: (config) => set({ rerankConfig: config, hasChanges: true }),

    updateVectorConfig: (config) => set({ vectorConfig: config, hasChanges: true }),

    vectorConfig: savedContext.vectorConfig || defaults.vectorConfig!
}));

// Setup auto-persistence via subscription
let syncingReceiptWidth = false;
useConfigStore.subscribe(() => {
    if (!syncingReceiptWidth) {debouncedSave();}
});

// 聊天中的拖动直接保存到 SettingsManager；只同步宽度，保留界面其他未保存的编辑。
let observedReceiptWidth = normalizeRecallReceiptWidth(SettingsManager.get('apiSettings')?.recallConfig?.recallReceiptWidth);
SettingsManager.subscribe(() => {
    const width = normalizeRecallReceiptWidth(SettingsManager.get('apiSettings')?.recallConfig?.recallReceiptWidth);
    // 无关设置的通知不能覆盖用户仍在输入的宽度。
    if (width === observedReceiptWidth) {return;}
    observedReceiptWidth = width;
    const state = useConfigStore.getState();
    if (normalizeRecallReceiptWidth(state.recallConfig.recallReceiptWidth) === width) {return;}
    syncingReceiptWidth = true;
    try {
        useConfigStore.setState({ recallConfig: { ...state.recallConfig, recallReceiptWidth: width } });
    } finally {
        syncingReceiptWidth = false;
    }
});
