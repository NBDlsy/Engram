import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeSettingsChanges } from '@/config/SettingsChanges';

let context: any;
let SettingsManager: typeof import('@/config/settings').SettingsManager;
const rule = { id: 'sync-rule', name: '同步规则', enabled: true, pattern: '旧文本',
    replacement: '新文本', flags: 'g', scope: 'both' as const };

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    context = { chatId: 'secondary-settings', chat: [], characters: [], saveSettingsDebounced: vi.fn(),
        extensionSettings: { engram: { apiSettings: { entityExtractConfig: { enabled: true, floorInterval: 10 } },
            summarizerConfig: { enabled: true, floorInterval: 10, bufferSize: 3, previewEnabled: false,
                trimConfig: { enabled: true, tokenLimit: 1000 } }, regexRules: [rule], theme: 'odysseia' } } };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    ({ SettingsManager } = await import('@/config/settings'));
});
afterEach(() => {vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks();});

describe('其他设置的运行缓存与编辑合并', () => {
    // 首次导入摘要服务会加载工作流依赖；给并行验证时的模块初始化留出时间。
    it('摘要运行态收到关闭配置，后续只改缓存大小也不重新开启或覆盖精简设置', async () => {
        const { summarizerService } = await import('@/modules/memory/Summarizer');
        expect(summarizerService.getConfig().enabled).toBe(true);
        SettingsManager.set('summarizerConfig', { enabled: false, floorInterval: 20,
            trimConfig: { enabled: false, countLimit: 18 }, previewEnabled: false });
        expect(summarizerService.getConfig()).toMatchObject({ enabled: false, floorInterval: 20 });
        summarizerService.updateConfig({ bufferSize: 8 });
        expect(SettingsManager.getSummarizerSettings()).toMatchObject({ enabled: false,
            bufferSize: 8, previewEnabled: false, trimConfig: { enabled: false, countLimit: 18 } });
    }, 15_000);

    it('实体运行态同步关闭，未变化的构造参数不被无关设置通知覆盖', async () => {
        const { EntityBuilder } = await import('@/modules/memory/EntityExtractor');
        const builder = new EntityBuilder({ floorInterval: 777 });
        SettingsManager.set('theme', 'tokyoLight');
        expect(builder.getConfig().floorInterval).toBe(777);
        SettingsManager.set('apiSettings', { ...SettingsManager.get('apiSettings'),
            entityExtractConfig: { enabled: false, floorInterval: 10 } } as any);
        expect(builder.getConfig()).toMatchObject({ enabled: false, floorInterval: 777 });
    });

    it('精简读取最新配置，多次读取或改另一个参数不会复活旧开关', async () => {
        const { eventTrimmer } = await import('@/modules/memory/EventTrimmer');
        expect(eventTrimmer.getConfig().enabled).toBe(true);
        SettingsManager.setSummarizerSettings({ trimConfig: { enabled: false, tokenLimit: 2000 } });
        expect(eventTrimmer.getConfig()).toMatchObject({ enabled: false, tokenLimit: 2000 });
        expect(eventTrimmer.getConfig().enabled).toBe(false);
        eventTrimmer.updateConfig({ countLimit: 19 });
        expect(eventTrimmer.getConfig()).toMatchObject({ enabled: false, countLimit: 19 });
    });

    it('正则关闭与清空立即应用，重新加载不会恢复默认规则', async () => {
        const { regexProcessor } = await import('@/modules/workflow/steps/processing/RegexProcessor');
        expect(regexProcessor.process('旧文本', 'output')).toBe('新文本');
        SettingsManager.setRegexRules([{ ...rule, enabled: false }]);
        expect(regexProcessor.process('旧文本', 'output')).toBe('旧文本');
        SettingsManager.setRegexRules([]);
        expect(SettingsManager.getRegexRules()).toEqual([]);
        expect(context.extensionSettings.engram.regexRulesConfigured).toBe(true);
        vi.resetModules();
        const reloaded = await import('@/modules/workflow/steps/processing/RegexProcessor');
        expect(reloaded.regexProcessor.getRules()).toEqual([]);
        expect(reloaded.regexProcessor.process('<think>保留原文</think>', 'output')).toBe('<think>保留原文</think>');
    });

    it('未配置过正则的旧安装继续使用默认规则，主题外部更新只刷新界面', async () => {
        context.extensionSettings.engram.regexRules = [];
        expect(SettingsManager.getRegexRules()).toEqual([]);
        expect(SettingsManager.getEffectiveRegexRules().length).toBeGreaterThan(0);
        const { useThemeStore } = await import('@/state/themeStore');
        context.saveSettingsDebounced.mockClear();
        SettingsManager.set('theme', 'tokyoLight');
        expect(useThemeStore.getState()).toMatchObject({ theme: 'tokyoLight', isDarkMode: false });
        vi.advanceTimersByTime(1000);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    it('编辑一个预设时保留该预设的远端开关、其他预设更新以及新记录', () => {
        const base = [{ id: 'a', name: '原名称', enabled: true }, { id: 'b', model: 'old' }];
        const local = [{ ...base[0], name: '正在编辑' }, base[1]];
        const remote = [{ ...base[0], enabled: false }, { id: 'b', model: 'new' }, { id: 'c', name: '另一端新增' }];
        expect(mergeSettingsChanges(base, local, remote, true)).toEqual([
            { id: 'a', name: '正在编辑', enabled: false }, { id: 'b', model: 'new' }, { id: 'c', name: '另一端新增' },
        ]);
    });

    it('已删除的模板不因旧编辑复活，删除本地旧条目不影响远端新增记录', () => {
        const base = [{ id: 'a', enabled: true }, { id: 'b', enabled: true }];
        expect(mergeSettingsChanges(base, [{ ...base[0], enabled: false }, base[1]], [base[1]], true)).toEqual([base[1]]);
        expect(mergeSettingsChanges(base, [], [...base, { id: 'new', enabled: false }], true))
            .toEqual([{ id: 'new', enabled: false }]);
    });

    it('模板重新排序保留远端新增项，普通配置数组保持原有整体替换行为', () => {
        const base = [{ id: 'a' }, { id: 'b' }];
        const remote = [...base, { id: 'c' }];
        expect(mergeSettingsChanges(base, [...base].reverse(), remote, true)).toEqual([{ id: 'b' }, { id: 'a' }, { id: 'c' }]);
        expect(mergeSettingsChanges(base, [base[0]], remote)).toEqual([base[0]]);
        expect(mergeSettingsChanges([1, 2], [], [1, 2, 3], true)).toEqual([]);
    });

    it('世界书或摘要的本地参数编辑只覆盖对应字段，保留远端关闭和未编辑参数', () => {
        const base = { enabled: true, tokenLimit: 1000, disabledEntries: { book: [1] } };
        const local = { ...base, tokenLimit: 1500 };
        const remote = { ...base, enabled: false, disabledEntries: { book: [1, 2] }, other: 'keep' };
        expect(mergeSettingsChanges(base, local, remote, true)).toEqual({ ...remote, tokenLimit: 1500 });
    });
});
