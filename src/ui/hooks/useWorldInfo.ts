import { SettingsManager } from "@/config/settings";
import type { EngramAPISettings, WorldbookConfig, WorldbookConfigProfile } from '@/config/types/defaults';
import { getDefaultAPISettings } from '@/config/types/defaults';
import { WorldInfoService, getTavernHelper } from '@/integrations/tavern/worldbook';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSettingsDraft } from './useSettingsDraft';

export interface UseWorldInfoReturn {
    worldbookStructure: Record<string, any[]>;
    disabledEntries: Record<string, number[]>;
    disabledWorldbooks: string[];
    currentCharWorldbook: string | null;
    worldbookConfig: WorldbookConfig | undefined;
    worldbookProfiles: WorldbookConfigProfile[];
    worldbookScopes: { global: string[]; chat: string[]; installed: string[] };

    toggleWorldbook: (name: string, disabled: boolean) => void;
    toggleEntry: (worldbook: string, uid: number, disabled: boolean) => void;
    updateWorldbookConfig: (config: WorldbookConfig) => void;

    addProfile: (profile: WorldbookConfigProfile) => void;
    updateProfile: (id: string, updates: Partial<WorldbookConfigProfile>) => void;
    deleteProfile: (id: string) => void;

    refreshWorldbooks: () => Promise<void>;
    saveWorldInfo: () => Promise<void>;
    hasChanges: boolean;
}

export function useWorldInfo(): UseWorldInfoReturn {
    const [worldbookStructure, setWorldbookStructure] = useState<Record<string, any[]>>({});
    const [currentCharWorldbook, setCurrentCharWorldbook] = useState<string | null>(null);
    const [worldbookScopes, setWorldbookScopes] = useState<{ global: string[]; chat: string[]; installed: string[] }>({ chat: [], global: [], installed: [] });
    const defaults = useMemo(() => getDefaultAPISettings().worldbookConfig, []);
    const { settings, updateSettings, saveSettings, refreshSettings, hasChanges } = useSettingsDraft(() => {
        const api = SettingsManager.get('apiSettings');
        return { worldbookConfig: { ...defaults, ...api?.worldbookConfig } as WorldbookConfig,
            worldbookProfiles: api?.worldbookProfiles || [] };
    }, value => SettingsManager.set('apiSettings', { ...SettingsManager.get('apiSettings'), ...value } as EngramAPISettings));
    const { worldbookConfig, worldbookProfiles } = settings;
    const disabledEntries = worldbookConfig.disabledEntries || {};
    const disabledWorldbooks = worldbookConfig.disabledWorldbooks || [];

    const loadWorldbookState = useCallback(async () => {
        // 1. 加载结构
        const structure = await WorldInfoService.getWorldbookStructure();
        setWorldbookStructure(structure);

        // 加载作用域
        const scopes = WorldInfoService.getScopes();
        setWorldbookScopes(scopes);

        // 2. 加载当前角色状态 (仅记录当前角色世界书用于 fallback)
        const helper = getTavernHelper();
        const charBooks = helper?.getCharWorldbookNames?.('current');
        setCurrentCharWorldbook(charBooks?.primary || null);
        refreshSettings();
    }, [refreshSettings]);

    useEffect(() => {
        loadWorldbookState();
    }, [loadWorldbookState]);

    const toggleWorldbook = useCallback((name: string, disabled: boolean) => {
        updateSettings(previous => {
            const names = previous.worldbookConfig.disabledWorldbooks || [];
            return { ...previous, worldbookConfig: { ...previous.worldbookConfig,
                disabledWorldbooks: disabled ? [...new Set([...names, name])] : names.filter(item => item !== name) } };
        });
    }, [updateSettings]);

    const toggleEntry = useCallback((worldbook: string, uid: number, disabled: boolean) => {
        updateSettings(previous => {
            const entries = previous.worldbookConfig.disabledEntries || {};
            const currentList = entries[worldbook] || [];
            const nextList = disabled ? [...new Set([...currentList, uid])] : currentList.filter(id => id !== uid);
            return { ...previous, worldbookConfig: { ...previous.worldbookConfig,
                disabledEntries: { ...entries, [worldbook]: nextList } } };
        });
    }, [updateSettings]);

    const updateWorldbookConfig = useCallback((config: WorldbookConfig) => {
        updateSettings(previous => ({ ...previous, worldbookConfig: config }));
    }, [updateSettings]);

    const addProfile = useCallback((profile: WorldbookConfigProfile) => {
        updateSettings(previous => ({ ...previous, worldbookProfiles: [...previous.worldbookProfiles, profile] }));
    }, [updateSettings]);

    const updateProfile = useCallback((id: string, updates: Partial<WorldbookConfigProfile>) => {
        updateSettings(previous => ({ ...previous, worldbookProfiles: previous.worldbookProfiles.map(p =>
            p.id === id ? { ...p, ...updates, updatedAt: Date.now() } : p) }));
    }, [updateSettings]);

    const deleteProfile = useCallback((id: string) => {
        updateSettings(previous => ({ ...previous, worldbookProfiles: previous.worldbookProfiles.filter(p => p.id !== id) }));
    }, [updateSettings]);

    const saveWorldInfo = useCallback(async () => {
        saveSettings();
    }, [saveSettings]);

    return {
        addProfile,
        currentCharWorldbook,
        deleteProfile,
        disabledEntries,
        disabledWorldbooks,
        hasChanges,
        refreshWorldbooks: loadWorldbookState,
        saveWorldInfo,
        toggleEntry,
        toggleWorldbook,
        updateProfile,
        updateWorldbookConfig,
        worldbookConfig,
        worldbookProfiles,
        worldbookScopes,
        worldbookStructure,
    };
}
