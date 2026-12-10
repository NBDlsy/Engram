/**
 * Theme Store - 使用 Zustand 管理主题状态
 *
 * 替换原有的 ThemeContext，提供更简洁的状态管理
 */

import { ThemeManager } from '@/ui/services/ThemeManager';
import { type ThemeName, themes } from '@/ui/styles/themes';
import { SettingsManager } from '@/config/settings';
import { create } from 'zustand';

interface ThemeState {
    /** 当前主题名称 */
    theme: ThemeName;
    /** 是否为暗色模式 */
    isDarkMode: boolean;
    /** 设置主题 */
    setTheme: (theme: ThemeName) => void;
}

/**
 * 主题状态 Store
 *
 * 用法：
 * ```tsx
 * import { useThemeStore } from '@/stores/themeStore';
 *
 * function Component() {
 *     const { theme, setTheme, isDarkMode } = useThemeStore();
 *     // 或者选择性订阅
 *     const theme = useThemeStore(state => state.theme);
 * }
 * ```
 */
const getSavedTheme = (): ThemeName => {
    const theme = SettingsManager.get('theme') as ThemeName;
    return themes[theme] ? theme : 'claudeDark';
};
export const useThemeStore = create<ThemeState>((set) => ({
    isDarkMode: !['tokyoLight', 'catppuccinLatte'].includes(getSavedTheme()),
    setTheme: (theme) => {
        ThemeManager.setTheme(theme);
        set({
            theme,
            isDarkMode: !['tokyoLight', 'catppuccinLatte'].includes(theme)
        });
    },

    theme: getSavedTheme(),
}));
SettingsManager.subscribe(() => {
    const theme = getSavedTheme();
    if (theme !== useThemeStore.getState().theme) {
        useThemeStore.setState({ theme, isDarkMode: !['tokyoLight', 'catppuccinLatte'].includes(theme) });
    }
});
