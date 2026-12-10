import { SettingsManager } from '@/config/settings';
import { Logger } from '@/core/logger';
import type { ThemeName} from '../styles/themes';
import { themes } from '../styles/themes';
import manifest from '../../../manifest.json';

/**
 * ThemeManager - 全局主题管理器
 * 负责在 React 生命周期之外管理 CSS 变量和样式表
 */
export class ThemeManager {
    private static STORAGE_KEY = 'engram-theme';
    private static currentTheme: ThemeName = 'claudeDark';
    private static subscribed = false;
    private static observedSettings?: string;

    /**
     * 初始化主题系统
     */
    public static init() {
        // 1. 注入 CSS 文件
        this.injectStyles();

        // 2. 加载并应用已保存的主题
        // 优先使用 extension_settings，如果没有则回退到 localStorage (顺便尝试迁移)
        const settings = SettingsManager.loadSettings();
        let saved = settings.theme as ThemeName;

        if (!saved) {
            saved = localStorage.getItem(this.STORAGE_KEY) as ThemeName;
            if (saved) {
                // Migrate to SettingsManager
                SettingsManager.set('theme', saved);
            }
        }

        this.syncSavedTheme();
        if (!this.subscribed) {
            this.subscribed = true;
            SettingsManager.subscribe(() => this.syncSavedTheme());
        }
        Logger.info('ThemeManager', `主题系统初始化完成: ${this.currentTheme}`);
    }

    private static syncSavedTheme(): void {
        const settings = SettingsManager.getSettings();
        const theme = themes[settings.theme as ThemeName] ? settings.theme as ThemeName : 'claudeDark';
        const signature = JSON.stringify([theme, settings.glassSettings]);
        if (signature === this.observedSettings && theme === this.currentTheme) {return;}
        this.observedSettings = signature;
        this.applyTheme(theme);
    }

    private static applyTheme(theme: ThemeName): void {
        this.currentTheme = theme;
        try {localStorage.setItem(this.STORAGE_KEY, theme);} catch { /* 本地冗余缓存不影响账号主题。 */ }
        this.applyThemeVariables(theme);
    }

    /**
     * 切换主题
     */
    public static setTheme(themeName: ThemeName) {
        if (!themes[themeName]) {
            Logger.warn('ThemeManager', `未知主题: ${themeName}, 回退到 claudeDark`);
            themeName = 'claudeDark';
        }

        if (SettingsManager.get('theme') !== themeName) {SettingsManager.set('theme', themeName);}
        this.applyTheme(themeName);
    }

    /**
     * 获取当前主题
     */
    public static getTheme(): ThemeName {
        return this.currentTheme;
    }

    /**
     * 在宿主未加载样式时，补充当前版本的样式表。
     */
    private static injectStyles() {
        // 开发模式的 CSS 由 Vite 接管。
        if (process.env.NODE_ENV === 'development') {return;}
        const cssId = 'engram-styles';
        if (document.querySelector(`#${cssId}`)) {return;}
        const scriptUrl = import.meta.url;
        const styleFile = manifest.css.split('/').at(-1)!;
        const styleUrl = new URL(styleFile, scriptUrl).href;
        if (Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).some(link => link.href === styleUrl)) {return;}

        const link = document.createElement('link');
        link.id = cssId;
        link.rel = 'stylesheet';
        link.type = 'text/css';
        // 相对实际加载的脚本定位，支持用户自行重命名扩展目录。
        link.href = styleUrl;
        document.head.append(link);
    }

    /**
     * 应用 CSS 变量到根元素
     */
    private static applyThemeVariables(themeName: ThemeName) {
        const themeConfig = themes[themeName];
        if (!themeConfig) {return;}

        const root = document.documentElement;

        // Helper to set variable
        const setVar = (key: string, value: string) => {
            root.style.setProperty(key, value);
        };

        // 1. Colors
        // Universal Transparency Logic
        const settings = SettingsManager.getSettings();
        const glassEnabled = settings.glassSettings?.enabled ?? true;

        // 如果禁用了毛玻璃，强制不透明度为 1 (不透明)
        const opacity = glassEnabled ? (settings.glassSettings?.opacity ?? 1) : 1;

        const isGlassTheme = themeName === 'glass';
        // Only apply mix if not glass theme (glass handles it internally) and opacity < 1
        // 注意：如果是 glass 主题，通常由主题自己定义透明度，但这里我们允许通过 opacity 覆盖
        const shouldApplyTransparency = !isGlassTheme && opacity < 1;
        // Calculate transparency percentage for color-mix (e.g., opacity 0.8 -> 20% transparent)
        const transparencyPercent = Math.round((1 - opacity) * 100);

        // Keys that should be transparentized (backgrounds/borders only, NOT text colors)
        const transparentKeys = new Set([
            'background', 'card', 'popover', 'sidebar',
            'secondary', 'muted', 'input', 'border', 'sidebarBorder'
        ]);

        Object.entries(themeConfig.colors).forEach(([key, value]) => {
            // camelCase -> kebab-case (e.g., cardForeground -> --card-foreground)
            let cssVar = `--${key.replace(/([A-Z])/g, '-$1').toLowerCase()}`;
            // Handle numbers (chart1 -> --chart-1)
            cssVar = cssVar.replace(/(\d+)/, '-$1');

            let finalValue = value;

            if (shouldApplyTransparency && transparentKeys.has(key)) {
                // Use color-mix to inject transparency dynamically

                // Border Resistance Logic:
                // Borders should fade much slower than backgrounds to maintain structure
                // If is border, reduce transparency mix by 60% (keep 40% of the fade effect)
                const isBorder = key.toLowerCase().includes('border');
                const effectiveTransparency = isBorder
                    ? Math.round(transparencyPercent * 0.1)
                    : transparencyPercent;

                // Syntax: color-mix(in srgb, OriginalColor, transparent Percentage%)
                finalValue = `color-mix(in srgb, ${value}, transparent ${effectiveTransparency}%)`;
            }

            setVar(cssVar, finalValue);
        });

        // 2. Variables (radius, etc)
        Object.entries(themeConfig.variables).forEach(([key, value]) => {
            setVar(`--${key}`, value);
        });

        // 3. Toggle dark mode class
        const isDark = !['tokyoLight', 'catppuccinLatte'].includes(themeName);
        root.classList.toggle('dark', isDark);

        // 4. Inject Glass Settings
        const {glassSettings} = SettingsManager.getSettings();
        if (glassSettings && glassSettings.enabled) {
            setVar('--glass-opacity', glassSettings.opacity.toString());
            setVar('--glass-blur', `${glassSettings.blur}px`);

            // 只要设置了 blur，就应用到所有主题 (不仅仅是 glass)
            if (glassSettings.blur > 0) {
                setVar('--glass-backdrop-filter', `blur(${glassSettings.blur}px)`);
            } else {
                setVar('--glass-backdrop-filter', 'none');
            }
        } else {
            // Fallback / Disabled
            setVar('--glass-opacity', '1');
            setVar('--glass-blur', '0px');
            setVar('--glass-backdrop-filter', 'none');
        }
    }
}
