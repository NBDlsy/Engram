import { SettingsManager } from '@/config/settings';
import { mergeSettingsChanges } from '@/config/SettingsChanges';
import { isEqual } from 'lodash';
import { useCallback, useEffect, useRef, useState } from 'react';

/** 订阅账号配置，同时保留未保存的编辑；提交时合并到最新配置。 */
export function useSettingsDraft<T>(read: () => T, write: (value: T) => void) {
    const callbacks = useRef({ read, write });
    callbacks.current = { read, write };
    const draft = useRef<{ base: T; value: T } | null>(null);
    if (!draft.current) {
        const initial = structuredClone(read());
        draft.current = { base: initial, value: initial };
    }
    const [settings, setSettings] = useState(draft.current.value);
    const [hasChanges, setHasChanges] = useState(false);
    const publish = useCallback(() => {
        const { base, value } = draft.current!;
        setSettings(value);
        setHasChanges(!isEqual(base, value));
    }, []);
    const refreshSettings = useCallback(() => {
        const saved = structuredClone(callbacks.current.read());
        const current = draft.current!;
        current.value = mergeSettingsChanges(current.base, current.value, saved, true);
        current.base = saved;
        publish();
    }, [publish]);
    useEffect(() => {
        const unsubscribe = SettingsManager.subscribe(refreshSettings);
        refreshSettings();
        return unsubscribe;
    }, [refreshSettings]);
    const updateSettings = useCallback((update: T | ((previous: T) => T)) => {
        const current = draft.current!;
        current.value = typeof update === 'function' ? (update as (previous: T) => T)(current.value) : update;
        publish();
    }, [publish]);
    const saveSettings = useCallback((): T => {
        const current = draft.current!;
        const latest = structuredClone(callbacks.current.read());
        const value: T = mergeSettingsChanges(current.base, current.value, latest, true);
        if (!isEqual(value, latest)) {callbacks.current.write(value);}
        refreshSettings();
        return value;
    }, [refreshSettings]);
    return { settings, updateSettings, saveSettings, refreshSettings, hasChanges };
}
