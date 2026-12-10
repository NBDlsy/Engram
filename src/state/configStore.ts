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
import { isEqual } from 'lodash';
import { mergeSettingsChanges as applyChanges } from '@/config/SettingsChanges';
import { create } from 'zustand';

const API_CONFIG_KEYS = ['customMacros', 'embeddingConfig', 'enableAnimations', 'entityExtractConfig',
    'recallConfig', 'regexConfig', 'rerankConfig', 'vectorConfig'] as const;
const GLOBAL_CONFIG_KEYS = ['summarizerConfig', 'preprocessingConfig', 'globalPreviewEnabled',
    'linkedDeletion', 'glassSettings', 'syncConfig'] as const;
const CONFIG_KEYS = [...API_CONFIG_KEYS, ...GLOBAL_CONFIG_KEYS];
type ConfigKey = typeof CONFIG_KEYS[number];
type ConfigValues = Pick<ConfigState, ConfigKey>;

let saveTimeout: ReturnType<typeof setTimeout> | undefined;
let syncingSettings = false;
let persisting = false;
// 保存每个被编辑配置的起点，避免把未编辑的旧开关写回账号设置。
const pendingBases = new Map<ConfigKey, unknown>();

function savePendingConfig(): void {
    if (saveTimeout) {clearTimeout(saveTimeout); saveTimeout = undefined;}
    if (!window.SillyTavern?.getContext?.()?.extensionSettings || !pendingBases.size) {return;}
    persisting = true;
    try {
        syncConfigFromSettings();
        const state = useConfigStore.getState();
        const settings = SettingsManager.getSettings();
        const current = readConfigValues(settings);
        const bases = new Map(pendingBases);
        pendingBases.clear();
        const api = { ...settings.apiSettings };
        for (const key of API_CONFIG_KEYS) {
            if (bases.has(key)) {api[key] = applyChanges(bases.get(key), state[key], current[key]);}
        }
        if (!isEqual(api, settings.apiSettings || {})) {SettingsManager.set('apiSettings', api as any);}
        for (const key of GLOBAL_CONFIG_KEYS) {
            if (!bases.has(key)) {continue;}
            const value = applyChanges(bases.get(key), state[key], current[key]);
            if (!isEqual(value, settings[key])) {SettingsManager.set(key, value);}
        }
    } finally {persisting = false;}
}

const debouncedSave = () => {
    if (saveTimeout) {clearTimeout(saveTimeout);}
    saveTimeout = setTimeout(savePendingConfig, 500);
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

function readConfigValues(settings = SettingsManager.getSettings()): ConfigValues {
    const api = settings.apiSettings;
    const withDefaults = <T>(fallback: T, saved: unknown): T => applyChanges({}, saved || {}, fallback);
    return {
        customMacros: api?.customMacros || defaults.customMacros || [],
        embeddingConfig: withDefaults(DEFAULT_EMBEDDING_CONFIG, api?.embeddingConfig),
        enableAnimations: api?.enableAnimations ?? defaults.enableAnimations ?? true,
        entityExtractConfig: withDefaults(defaults.entityExtractConfig || {
            enabled: false, trigger: 'floor', floorInterval: 10, keepRecentCount: 5 }, api?.entityExtractConfig),
        recallConfig: { ...withDefaults(defaults.recallConfig!, api?.recallConfig),
            recallReceiptWidth: normalizeRecallReceiptWidth(api?.recallConfig?.recallReceiptWidth) },
        regexConfig: withDefaults(defaults.regexConfig!, api?.regexConfig),
        rerankConfig: withDefaults(defaults.rerankConfig!, api?.rerankConfig),
        vectorConfig: withDefaults(defaults.vectorConfig!, api?.vectorConfig),
        summarizerConfig: settings.summarizerConfig || {},
        preprocessingConfig: settings.preprocessingConfig || null,
        globalPreviewEnabled: settings.globalPreviewEnabled ?? true,
        linkedDeletion: settings.linkedDeletion || { enabled: false, deleteWorldbook: false,
            deleteChatWorldbook: false, deleteIndexedDB: false, showConfirmation: true },
        glassSettings: settings.glassSettings || { enabled: true, opacity: 0.3, blur: 10 },
        syncConfig: settings.syncConfig || { enabled: false, autoSync: true, uploadInterval: 60 },
    };
}

export const useConfigStore = create<ConfigState>((set) => ({
    ...readConfigValues(),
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
    deleteCustomMacro: (id) => set((state) => ({
        customMacros: state.customMacros.filter(m => m.id !== id),
        hasChanges: true
    })),
    hasChanges: false,

    saveConfig: () => {
        savePendingConfig();
        set({ hasChanges: false });
    },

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

}));

useConfigStore.subscribe((state, previous) => {
    if (syncingSettings) {return;}
    let changed = false;
    for (const key of CONFIG_KEYS) {
        if (isEqual(state[key], previous[key])) {continue;}
        if (!pendingBases.has(key)) {pendingBases.set(key, structuredClone(previous[key]));}
        changed = true;
    }
    if (changed) {debouncedSave();}
});

// 以账号配置快照比较外部变化；只更新变化的字段，保留其他未保存的输入。
let observedConfig = structuredClone(readConfigValues());
function syncConfigFromSettings(): void {
    if (!window.SillyTavern?.getContext?.()?.extensionSettings) {return;}
    const next = readConfigValues();
    const state = useConfigStore.getState();
    const updates: Partial<ConfigValues> = {};
    for (const key of CONFIG_KEYS) {
        const value = applyChanges(observedConfig[key], next[key], state[key]);
        if (!isEqual(value, state[key])) {updates[key] = value;}
    }
    observedConfig = structuredClone(next);
    syncingSettings = true;
    try {
        if (Object.keys(updates).length) {useConfigStore.setState(updates);}
    } finally {syncingSettings = false;}
    if (pendingBases.size && !saveTimeout && !persisting) {debouncedSave();}
}
SettingsManager.subscribe(syncConfigFromSettings);
