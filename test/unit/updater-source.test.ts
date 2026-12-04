import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import manifest from '../../manifest.json';
import { UpdateService } from '@/core/updater/Updater';

vi.mock('@/integrations/tavern', () => ({ getRequestHeaders: () => ({}) }));
vi.mock('@/ui/services/NotificationService', () => ({ notificationService: { warning: vi.fn(), error: vi.fn() } }));

const repository = new URL(manifest.homePage).pathname.replace(/\.git\/?$/, '');
beforeEach(() => {
    UpdateService.clearCache();
    vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { UpdateService.clearCache(); vi.unstubAllGlobals(); });

it('运行版本取自发布清单', () => {
    expect(UpdateService.getCurrentVersion()).toBe(manifest.version);
});

it('版本和更新日志从清单指定的仓库读取，并重新验证网络缓存', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ version: '1.5.7' })));
    expect(await UpdateService.getLatestVersion()).toBe('1.5.7');
    expect(fetch).toHaveBeenNthCalledWith(1, `https://raw.githubusercontent.com${repository}/master/manifest.json`, { cache: 'no-cache' });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('release notes'));
    expect(await UpdateService.getChangelog()).toBe('release notes');
    expect(fetch).toHaveBeenNthCalledWith(2, `https://raw.githubusercontent.com${repository}/master/CHANGELOG.md`, { cache: 'no-cache' });
});

it('提交哈希也从同一仓库查询，清除缓存后可以获取新版本', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ sha: '1234567890' })));
    expect(await UpdateService.getLatestHash()).toBe('1234567');
    expect(fetch).toHaveBeenCalledWith(`https://api.github.com/repos${repository}/commits/master`, { cache: 'no-cache' });
    UpdateService.clearCache();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ sha: 'abcdefg123' })));
    expect(await UpdateService.getLatestHash()).toBe('abcdefg');
});
