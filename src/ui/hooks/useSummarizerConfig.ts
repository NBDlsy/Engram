/**
 * UseSummarizerConfig - 摘要和精简配置管理 Hook
 *
 * 管理 summarizerConfig (自动总结) 和 trimConfig (精简)
 */
import { useCallback } from 'react';
import { SettingsManager } from "@/config/settings";
import { DEFAULT_TRIM_CONFIG } from '@/config/types/defaults';
import type { TrimConfig } from '@/config/types/memory';
import { DEFAULT_SUMMARIZER_CONFIG } from '@/modules/memory/types';
import { useSettingsDraft } from './useSettingsDraft';

// 兼容旧的 Summarizer Config 接口
interface SummarizerSettings {
    autoEnabled: boolean;
    floorInterval: number;
    bufferSize: number;
    autoHide: boolean;
}

export interface UseSummarizerConfigReturn {
    summarizerSettings: SummarizerSettings;
    trimConfig: TrimConfig;

    updateSummarizerSettings: (settings: SummarizerSettings) => void;
    updateTrimConfig: (config: TrimConfig) => void;

    saveSummarizerConfig: () => void;
    hasChanges: boolean;
}

export function useSummarizerConfig(): UseSummarizerConfigReturn {
    const { settings, updateSettings, saveSettings, hasChanges } = useSettingsDraft(() => {
        const saved = SettingsManager.getSummarizerSettings();
        const config = { ...DEFAULT_SUMMARIZER_CONFIG, ...saved };
        return {
            summarizerSettings: { autoEnabled: config.enabled, autoHide: config.autoHide ?? false,
                bufferSize: config.bufferSize ?? 3, floorInterval: config.floorInterval } as SummarizerSettings,
            trimConfig: { ...DEFAULT_TRIM_CONFIG, ...saved.trimConfig } as TrimConfig,
        };
    }, value => SettingsManager.setSummarizerSettings({ enabled: value.summarizerSettings.autoEnabled,
        autoHide: value.summarizerSettings.autoHide, bufferSize: value.summarizerSettings.bufferSize,
        floorInterval: value.summarizerSettings.floorInterval, trimConfig: value.trimConfig }));
    const { summarizerSettings, trimConfig } = settings;

    // 更新 Summarizer Settings
    const updateSummarizerSettings = useCallback((settings: SummarizerSettings) => {
        updateSettings(previous => ({ ...previous, summarizerSettings: settings }));
    }, [updateSettings]);

    // 更新 Trim Config
    const updateTrimConfig = useCallback((config: TrimConfig) => {
        updateSettings(previous => ({ ...previous, trimConfig: config }));
    }, [updateSettings]);

    // 保存配置
    const saveSummarizerConfig = useCallback(async () => {
        try {
            saveSettings();
            // 异步加载后读取最新账号配置，避免覆盖等待期间发生的更新。
            const { eventTrimmer } = await import('@/modules/memory/EventTrimmer');
            eventTrimmer.updateConfig(SettingsManager.getSummarizerSettings().trimConfig || DEFAULT_TRIM_CONFIG);
        } catch (error) {
            console.error('Failed to save summarizer config:', error);
        }
    }, [saveSettings]);

    return {
        hasChanges,
        saveSummarizerConfig,
        summarizerSettings,
        trimConfig,
        updateSummarizerSettings,
        updateTrimConfig
    };
}
