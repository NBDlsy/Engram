/**
 * UseRegexRules - 正则替换规则管理
 */

import { useCallback, useEffect, useState } from 'react';
import type { RegexRule} from '@/modules/workflow/steps';
import { DEFAULT_REGEX_RULES } from '@/modules/workflow/steps';
import { SettingsManager } from "@/config/settings";
import { useSettingsDraft } from './useSettingsDraft';

export interface UseRegexRulesReturn {
    regexRules: RegexRule[];
    editingRule: RegexRule | null;
    hasChanges: boolean;

    selectRule: (id: string) => void;
    addRule: () => void;
    updateRule: (updates: Partial<RegexRule>) => void;
    toggleRule: (id: string) => void;
    deleteRule: (id: string) => void;
    resetRules: () => void;
    reorderRules: (rules: RegexRule[]) => void;
    saveRegexRules: () => Promise<void>;
}

export function useRegexRules(): UseRegexRulesReturn {
    const { settings: regexRules, updateSettings: setRegexRules, saveSettings, hasChanges } =
        useSettingsDraft(() => SettingsManager.getEffectiveRegexRules(), rules => SettingsManager.setRegexRules(rules));
    const [editingRule, setEditingRule] = useState<RegexRule | null>(null);
    useEffect(() => {
        setEditingRule(current => current ? regexRules.find(rule => rule.id === current.id) || null : null);
    }, [regexRules]);

    const selectRule = useCallback((id: string) => {
        const rule = regexRules.find(r => r.id === id);
        setEditingRule(rule || null);
    }, [regexRules]);

    const addRule = useCallback(() => {
        const newRule: RegexRule = {
            description: '',
            enabled: true,
            flags: 'gi',
            id: `rule_${Date.now()}`,
            name: '新规则',
            pattern: '',
            replacement: '',
            scope: 'both',
        };
        setRegexRules(prev => [...prev, newRule]);
        setEditingRule(newRule);
    }, []);

    const updateRule = useCallback((updates: Partial<RegexRule>) => {
        if (!editingRule) {return;}
        const updated = { ...editingRule, ...updates };
        setEditingRule(updated);
        setRegexRules(prev => prev.map(r => r.id === updated.id ? updated : r));
    }, [editingRule]);

    const toggleRule = useCallback((id: string) => {
        setRegexRules(prev => prev.map(r =>
            r.id === id ? { ...r, enabled: !r.enabled } : r
        ));
    }, []);

    const deleteRule = useCallback((id: string) => {
        setRegexRules(prev => prev.filter(r => r.id !== id));
        setEditingRule(current => current?.id === id ? null : current);
    }, []);

    const resetRules = useCallback(() => {
        setRegexRules([...DEFAULT_REGEX_RULES]);
        setEditingRule(null);
    }, []);

    const reorderRules = useCallback((newOrder: RegexRule[]) => {
        setRegexRules(newOrder);
    }, []);

    const saveRegexRules = useCallback(async () => {
        saveSettings();
        // 同步更新 Processor
        const { regexProcessor } = await import('@/modules/workflow/steps');
        regexProcessor.setRules(SettingsManager.getEffectiveRegexRules());
    }, [saveSettings]);

    return {
        addRule,
        deleteRule,
        editingRule,
        hasChanges,
        regexRules,
        reorderRules,
        resetRules,
        saveRegexRules,
        selectRule,
        toggleRule,
        updateRule,
    };
}
