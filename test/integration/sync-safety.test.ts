import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { SettingsManager } from '@/config/settings';
import { deleteDatabase, exportChatData, getDbForChat } from '@/data/db';
import { getLegacySyncFileName, getSyncFileName } from '@/data/sync/SyncFile';
import { syncService } from '@/data/sync/SyncService';

let settings: any;
let files: Map<string, string>;
let deleted: string[];
let sequence = 0;
let chatId: string;

function event(id: string, summary = id) {
    return {
        id,
        summary,
        timestamp: 1,
        level: 0,
        is_archived: false,
        is_embedded: false,
        significance_score: 0.5,
        source_range: { start_index: 1, end_index: 10 },
        structured_kv: { event: '事件', time_anchor: '', role: [], location: [], logic: [], causality: '' },
    };
}

async function seed(id: string, summary = '本地内容', timestamp = 1000) {
    const importing = vi.spyOn(syncService, 'isImportingChat').mockReturnValue(true);
    try {
        const db = getDbForChat(id);
        await db.events.put(event(`event-${id}`, summary));
        await db.meta.put({ key: 'lastModified', value: timestamp });
        return db;
    } finally {
        importing.mockRestore();
    }
}

function streamed(text: string, chunks?: string[]) {
    const data =
        chunks ||
        Array.from({ length: Math.ceil(text.length / 16384) }, (_, i) => text.slice(i * 16384, (i + 1) * 16384));
    let index = 0;
    return new Response(
        new ReadableStream({
            pull(controller) {
                if (index === data.length) {
                    controller.close();
                } else {
                    controller.enqueue(new TextEncoder().encode(data[index++]));
                }
            },
        }),
        { status: 200 },
    );
}

beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    chatId = `sync-safety-${++sequence}`;
    (window.SillyTavern.getContext as any).mockReturnValue({ extensionSettings: {} });
    settings = structuredClone(SettingsManager.getSettings());
    settings.syncConfig = { enabled: false, autoSync: false };
    (window.SillyTavern.getContext as any).mockReturnValue({
        chatId,
        chat: [],
        extensionSettings: { engram: settings },
    });
    files = new Map();
    deleted = [];
    class Reader {
        result = '';
        onload?: () => void;
        onerror?: () => void;
        readAsDataURL(blob: Blob) {
            void blob
                .arrayBuffer()
                .then((data) => {
                    this.result = `data:application/json;base64,${Buffer.from(data).toString('base64')}`;
                    this.onload?.();
                })
                .catch(() => this.onerror?.());
        }
    }
    vi.stubGlobal('FileReader', Reader);
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
            if (input === '/api/files/upload') {
                const body = JSON.parse(init!.body as string);
                files.set(body.name, Buffer.from(body.data, 'base64').toString('utf8'));
                return new Response('{}', { status: 200 });
            }
            if (input === '/api/files/delete') {
                const body = JSON.parse(init!.body as string);
                deleted.push(body.path);
                files.delete(body.path);
                return new Response('{}', { status: 200 });
            }
            const name = new URL(String(input), 'http://test.local').pathname.split('/').at(-1)!;
            return files.has(name) ? streamed(files.get(name)!) : new Response(null, { status: 404 });
        }),
    );
});

function uploadCount() {
    return vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/files/upload').length;
}

describe('同步频率、任务合并与可靠性', () => {
    it.each([undefined, 30, 60, 300, 0, -1, 500, NaN])('自动上传间隔兼容旧配置和无效值：%s', async interval => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true, uploadInterval: interval };
        await db.events.update(`event-${chatId}`, { summary: '等待合并上传' });
        await vi.advanceTimersByTimeAsync(600);
        const seconds = interval && interval >= 30 && interval <= 300 ? interval : 60;
        await vi.advanceTimersByTimeAsync(seconds * 1000 - 1000);
        expect(uploadCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(1000);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
        await vi.waitFor(async () => expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(false));
    });

    it('连续写入不会重置合并窗口，上传最新内容且不重复上传', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        for (let i = 0; i < 6; i++) {
            await db.events.update(`event-${chatId}`, { summary: `第 ${i} 次修改` });
            await vi.advanceTimersByTimeAsync(10_000);
        }
        expect(uploadCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(1000);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).events[0].summary).toBe('第 5 次修改');
        await vi.advanceTimersByTimeAsync(180_000);
        expect(uploadCount()).toBe(1);
    });

    it('20 个并发上传合并为一个请求，确认记录不进入同步文件', async () => {
        const db = await seed(chatId);
        expect(await Promise.all(Array.from({ length: 20 }, () => syncService.upload(chatId)))).toEqual(Array(20).fill(true));
        expect(uploadCount()).toBe(1);
        expect((await db.meta.get('_sync'))?.value).toBeDefined();
        expect((await exportChatData(db)).meta._sync).toBeUndefined();
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).meta._sync).toBeUndefined();
        expect(await syncService.getChatSyncStatus(chatId)).toMatchObject({ pending: false, uploading: false, failed: false });
    });

    it('已上传版本的自动调度不重新导出，也不再发网络请求', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await syncService.upload(chatId);
        const eventsRead = vi.spyOn(db.events, 'toArray');
        const entitiesRead = vi.spyOn(db.entities, 'toArray');
        vi.mocked(fetch).mockClear();
        syncService.scheduleUpload(chatId);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(eventsRead).not.toHaveBeenCalled();
        expect(entitiesRead).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('上传中的修改保留待同步状态，间隔到期后只上传最新版本', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        const original = vi.mocked(fetch).getMockImplementation()!;
        let release!: () => void;
        let enter!: () => void;
        const entered = new Promise<void>(resolve => {enter = resolve;});
        const gate = new Promise<void>(resolve => {release = resolve;});
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            if (input === '/api/files/upload' && uploadCount() === 1) {enter(); await gate;}
            return original(input, init);
        });
        const first = syncService.upload(chatId);
        await entered;
        expect((await syncService.getChatSyncStatus(chatId)).uploading).toBe(true);
        for (let i = 0; i < 5; i++) {await db.events.update(`event-${chatId}`, { summary: `上传期间的修改 ${i}` });}
        await vi.advanceTimersByTimeAsync(600);
        release();
        expect(await first).toBe(true);
        expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(true);
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).events[0].summary).toBe('本地内容');
        await vi.advanceTimersByTimeAsync(58_000);
        expect(uploadCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(2000);
        await vi.waitFor(() => expect(uploadCount()).toBe(2));
        await vi.waitFor(async () => expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(false));
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).events[0].summary).toBe('上传期间的修改 4');
    });

    it('手动上传排在旧上传之后，会发送期间产生的新版本', async () => {
        const db = await seed(chatId);
        const original = vi.mocked(fetch).getMockImplementation()!;
        let release!: () => void;
        let enter!: () => void;
        const entered = new Promise<void>(resolve => {enter = resolve;});
        const gate = new Promise<void>(resolve => {release = resolve;});
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            if (input === '/api/files/upload' && uploadCount() === 1) {enter(); await gate;}
            return original(input, init);
        });
        const first = syncService.upload(chatId);
        await entered;
        await db.events.update(`event-${chatId}`, { summary: '第二版' });
        const second = syncService.upload(chatId);
        expect(uploadCount()).toBe(1);
        release();
        expect(await Promise.all([first, second])).toEqual([true, true]);
        expect(uploadCount()).toBe(2);
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).events[0].summary).toBe('第二版');
    });

    it('失败不能确认版本，无新修改也可以重试成功', async () => {
        const db = await seed(chatId);
        const original = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (input, init) => input === '/api/files/upload'
            ? new Response(null, { status: 503 }) : original(input, init));
        const pending = syncService.upload(chatId);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
        await vi.advanceTimersByTimeAsync(3500);
        expect(await pending).toBe(false);
        expect((await db.meta.get('_sync'))?.value).toBeUndefined();
        expect(await syncService.getChatSyncStatus(chatId)).toMatchObject({ pending: true, failed: true });
        vi.mocked(fetch).mockImplementation(original);
        expect(await syncService.upload(chatId, false)).toBe(true);
        expect(await syncService.getChatSyncStatus(chatId)).toMatchObject({ pending: false, failed: false });
    });

    it('自动上传失败按退避间隔重试，期间不会连续轰炸服务端', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        const original = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (input, init) => input === '/api/files/upload'
            ? new Response(null, { status: 503 }) : original(input, init));
        await db.events.update(`event-${chatId}`, { summary: '离线时的修改' });
        await vi.advanceTimersByTimeAsync(61_000);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
        await vi.advanceTimersByTimeAsync(3500);
        await vi.waitFor(async () => expect((await syncService.getChatSyncStatus(chatId)).failed).toBe(true));
        expect(uploadCount()).toBe(3);
        vi.mocked(fetch).mockImplementation(original);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(uploadCount()).toBe(3);
        await vi.advanceTimersByTimeAsync(60_000);
        await vi.waitFor(() => expect(uploadCount()).toBe(4));
        await vi.waitFor(async () => expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(false));
    });

    it('恢复丢失备份的强制上传失败时，旧确认记录不能阻止自动重试', async () => {
        await seed(chatId);
        await syncService.upload(chatId);
        files.clear();
        settings.syncConfig = { enabled: true, autoSync: true };
        const original = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (input, init) => input === '/api/files/upload'
            ? new Response(null, { status: 503 }) : original(input, init));
        const pending = syncService.upload(chatId);
        await vi.waitFor(() => expect(uploadCount()).toBe(2));
        await vi.advanceTimersByTimeAsync(3500);
        expect(await pending).toBe(false);
        expect(await syncService.getChatSyncStatus(chatId)).toMatchObject({ pending: true, failed: true });
        vi.mocked(fetch).mockImplementation(original);
        await vi.advanceTimersByTimeAsync(120_000);
        await vi.waitFor(() => expect(files.has(getSyncFileName(chatId))).toBe(true));
        await vi.waitFor(async () => expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(false));
        expect(uploadCount()).toBe(5);
    });

    it('关闭自动同步取消排队，重新启用后恢复待同步修改', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await db.events.update(`event-${chatId}`, { summary: '待同步' });
        await vi.advanceTimersByTimeAsync(600);
        SettingsManager.set('syncConfig', { enabled: true, autoSync: false });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(uploadCount()).toBe(0);
        expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(true);
        SettingsManager.set('syncConfig', { enabled: true, autoSync: true });
        await vi.advanceTimersByTimeAsync(61_000);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
    });

    it('修改无关设置不会推迟自动上传', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await db.events.update(`event-${chatId}`, { summary: '不能被界面设置推迟' });
        await vi.advanceTimersByTimeAsync(600);
        for (let i = 0; i < 5; i++) {
            await vi.advanceTimersByTimeAsync(10_000);
            SettingsManager.set('theme', `theme-${i}`);
        }
        await vi.advanceTimersByTimeAsync(11_000);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
    });

    it('立即同步绕过间隔，远端无备份时建立备份，重复点击不重传', async () => {
        await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true, uploadInterval: 300 };
        syncService.scheduleUpload(chatId);
        expect(await syncService.autoSync(chatId)).toBe('uploaded');
        expect(await syncService.autoSync(chatId)).toBe('synced');
        expect(uploadCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(301_000);
        expect(uploadCount()).toBe(1);
    });

    it('未启用自动同步仍允许手动立即同步', async () => {
        await seed(chatId);
        expect(await syncService.autoSync(chatId)).toBe('uploaded');
        expect(uploadCount()).toBe(1);
    });

    it('空库且远端无备份时不上传空文件', async () => {
        expect(await syncService.autoSync(chatId)).toBe('ignored');
        expect(uploadCount()).toBe(0);
    });

    it('无需下载的状态检查不读取事件和实体全表', async () => {
        const db = await seed(chatId);
        files.set(getSyncFileName(chatId), JSON.stringify(await exportChatData(db)));
        const eventsRead = vi.spyOn(db.events, 'toArray');
        const entitiesRead = vi.spyOn(db.entities, 'toArray');
        expect(await syncService.autoSync(chatId)).toBe('synced');
        settings.syncConfig = { enabled: true, autoSync: true };
        await syncService.autoSyncDownload(chatId);
        expect(eventsRead).not.toHaveBeenCalled();
        expect(entitiesRead).not.toHaveBeenCalled();
        expect(uploadCount()).toBe(0);
    });

    it('检查远端期间另一标签页修改本地，返回冲突且不导出全库', async () => {
        const db = await seed(chatId);
        const eventsRead = vi.spyOn(db.events, 'toArray');
        let release!: (status: { exists: boolean; timestamp: number }) => void;
        let enter!: () => void;
        const entered = new Promise<void>(resolve => {enter = resolve;});
        vi.spyOn(syncService, 'getRemoteStatus').mockImplementationOnce(() => {
            enter(); return new Promise(resolve => {release = resolve;});
        });
        const pending = syncService.autoSync(chatId);
        await entered;
        const otherTab = new (db.constructor as typeof import('@/data/db').ChatDatabase)(chatId);
        await otherTab.events.update(`event-${chatId}`, { summary: '另一标签页刚提交' });
        otherTab.close();
        release({ exists: true, timestamp: 2000 });
        expect(await pending).toBe('conflict');
        expect(eventsRead).not.toHaveBeenCalled();
        expect(uploadCount()).toBe(0);
        expect((await db.events.get(`event-${chatId}`))?.summary).toBe('另一标签页刚提交');
    });

    it('远端读取失败不会当成无备份并覆盖服务端', async () => {
        await seed(chatId);
        vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 500 }));
        expect(await syncService.autoSync(chatId)).toBe('error');
        expect(uploadCount()).toBe(0);
    });

    it('本地和远端同时修改时保留双方数据，自动上传也不得覆盖', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await syncService.upload(chatId);
        await db.events.update(`event-${chatId}`, { summary: '本地新版本' });
        const localTimestamp = Number((await db.meta.get('lastModified'))!.value);
        const remote = JSON.stringify({ events: [event('remote', '远端新版本')], entities: [], meta: { chatId, lastModified: localTimestamp + 100, syncRevision: 'remote-change' } });
        files.set(getSyncFileName(chatId), remote);
        expect(await syncService.autoSync(chatId)).toBe('conflict');
        await vi.advanceTimersByTimeAsync(65_000);
        expect(uploadCount()).toBe(1);
        expect(files.get(getSyncFileName(chatId))).toBe(remote);
        expect((await db.events.get(`event-${chatId}`))?.summary).toBe('本地新版本');
    });

    it('已同步的本地库可以下载远端新版本，导入不触发回传', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await syncService.upload(chatId);
        files.set(getSyncFileName(chatId), JSON.stringify({ events: [event('remote', '远端更新')], entities: [], meta: { chatId, lastModified: 2000, syncRevision: 'remote-change' } }));
        expect(await syncService.autoSync(chatId)).toBe('downloaded');
        expect((await db.events.get('remote'))?.summary).toBe('远端更新');
        expect((await db.meta.get('lastModified'))?.value).toBe(2000);
        expect((await syncService.getChatSyncStatus(chatId)).pending).toBe(false);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(uploadCount()).toBe(1);
    });

    it('重新加载调度状态后仍能从本地确认记录识别待同步数据', async () => {
        const db = await seed(chatId);
        await syncService.upload(chatId);
        await db.events.update(`event-${chatId}`, { summary: '未上传的数据' });
        await vi.advanceTimersByTimeAsync(600);
        await syncService.cancelSync(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await syncService.autoSyncDownload(chatId);
        await vi.advanceTimersByTimeAsync(61_000);
        await vi.waitFor(() => expect(uploadCount()).toBe(2));
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).events[0].summary).toBe('未上传的数据');
    });

    it('仅修改进度元数据也生成版本并自动上传', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await db.meta.put({ key: 'scope_state', value: { last_summarized_floor: 88 } });
        expect((await db.meta.get('syncRevision'))?.value).toBeTruthy();
        await vi.advanceTimersByTimeAsync(61_000);
        await vi.waitFor(() => expect(uploadCount()).toBe(1));
        expect(JSON.parse(files.get(getSyncFileName(chatId))!).meta.scope_state.last_summarized_floor).toBe(88);
    });

    it('事务回滚也撤销同步版本，部分成功的批量写入仍生成版本', async () => {
        const db = await seed(chatId);
        await expect(db.transaction('rw', db.events, async () => {
            await db.events.update(`event-${chatId}`, { summary: '回滚' });
            throw new Error('rollback');
        })).rejects.toThrow('rollback');
        expect((await db.meta.get('lastModified'))?.value).toBe(1000);
        expect((await db.meta.get('syncRevision'))?.value).toBeUndefined();
        await db.transaction('rw', db.events, async () => {
            await db.events.bulkAdd([event(`event-${chatId}`), event('partial-success')]).catch(() => undefined);
        });
        expect(await db.events.get('partial-success')).toBeDefined();
        expect((await db.meta.get('syncRevision'))?.value).toBeTruthy();
    });

    it('删除有排队上传的聊天后不会重建数据库或上传空备份', async () => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        await db.events.update(`event-${chatId}`, { summary: '等待上传' });
        await vi.advanceTimersByTimeAsync(600);
        await deleteDatabase(chatId);
        expect(await syncService.getChatSyncStatus(chatId)).toEqual({ pending: false, uploading: false, failed: false, lastSyncedAt: 0 });
        // 初始化或焦点事件即使稍晚到达，也不能撤销用户的删除。
        await syncService.autoSyncDownload(chatId);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(await Dexie.exists(`Engram_${chatId}`)).toBe(false);
        expect(uploadCount()).toBe(0);
    });

    it('时间戳相同但版本不同的两端不能相互覆盖', async () => {
        await seed(chatId);
        await syncService.upload(chatId);
        files.set(getSyncFileName(chatId), JSON.stringify({ events: [event('other')], entities: [], meta: { chatId, lastModified: 1000, syncRevision: 'other-device' } }));
        expect(await syncService.autoSync(chatId)).toBe('conflict');
        expect(uploadCount()).toBe(1);
    });

    it('浏览器共享锁参与同步操作，并发请求仍只上传一次', async () => {
        await seed(chatId);
        const request = vi.fn((_name: string, _options: unknown, operation: () => Promise<unknown>) => operation());
        vi.stubGlobal('navigator', { locks: { request } });
        expect(await Promise.all([syncService.upload(chatId), syncService.upload(chatId)])).toEqual([true, true]);
        expect(request).toHaveBeenCalledTimes(2);
        expect(uploadCount()).toBe(1);
    });

    it('大于 100 KB 的首个网络分块仍可只读元数据并取消后续下载', async () => {
        const text = JSON.stringify({ meta: { chatId, lastModified: 2000 }, events: [event('large', 'x'.repeat(200_000))], entities: [] });
        const cancel = vi.fn();
        let offset = 0;
        vi.mocked(fetch).mockResolvedValueOnce(new Response(new ReadableStream({
            pull(controller) {
                if (offset >= text.length) {controller.close(); return;}
                controller.enqueue(new TextEncoder().encode(text.slice(offset, offset + 131072)));
                offset += 131072;
            },
            cancel,
        })));
        expect(await syncService.getRemoteStatus(chatId)).toEqual({ exists: true, timestamp: 2000 });
        expect(cancel).toHaveBeenCalledOnce();
    });

    it('删除正在上传的聊天会取消请求，不能写回确认记录或重建库', async () => {
        await seed(chatId);
        let enter!: () => void;
        const entered = new Promise<void>(resolve => {enter = resolve;});
        vi.mocked(fetch).mockImplementationOnce((_input, init) => {
            enter();
            return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
        });
        const pending = syncService.upload(chatId);
        await entered;
        await deleteDatabase(chatId);
        expect(await pending).toBe(false);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(await Dexie.exists(`Engram_${chatId}`)).toBe(false);
    });
});

afterEach(() => {
    settings.syncConfig = { enabled: false, autoSync: false };
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('同步数据隔离、旧文件兼容与大文件', () => {
    it.each(['autoSyncDownload', 'autoSync', 'download'] as const)('下载期间新增记忆不被覆盖：%s', async method => {
        const db = await seed(chatId);
        settings.syncConfig = { enabled: true, autoSync: true };
        vi.spyOn(syncService, 'getRemoteStatus').mockResolvedValue({ exists: true, timestamp: 2000 });
        let finish!: (response: Response) => void;
        let enter!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        vi.mocked(fetch).mockImplementationOnce(() => {
            enter();
            return new Promise<Response>(resolve => { finish = resolve; });
        });
        const pending = syncService[method](chatId);
        await entered;
        // 模拟另一个标签页写入，上传调度仍在 500ms 防抖窗口内，但版本已原子提交。
        const otherTab = new (db.constructor as typeof import('@/data/db').ChatDatabase)(chatId);
        await otherTab.events.add(event('new-local'));
        otherTab.close();
        const localTimestamp = (await db.meta.get('lastModified'))?.value;
        expect(localTimestamp).not.toBe(1000);
        finish(streamed(JSON.stringify({ events: [event('remote')], entities: [], meta: { chatId, lastModified: 2000 } })));
        const result = await pending;
        if (method !== 'autoSyncDownload') {expect(result).toBe('conflict');}
        expect(await db.events.get('new-local')).toBeDefined();
        expect(await db.events.get('remote')).toBeUndefined();
        expect((await db.meta.get('lastModified'))?.value).toBe(localTimestamp);
    });

    it('覆盖检查同时保护实体和进度元数据', async () => {
        const db = await seed(chatId);
        const snapshot = await exportChatData(db);
        await db.meta.put({ key: 'scope_state', value: { last_summarized_floor: 88 } });
        const { importChatData } = await import('@/data/db');
        await expect(importChatData(db, { events: [], entities: [], meta: {} }, snapshot)).rejects.toThrow('本地记忆发生变化');
        expect(await db.events.count()).toBe(1);
        expect((await db.meta.get('scope_state'))?.value).toEqual({ last_summarized_floor: 88 });
    });

    it('状态检查之后远程文件变旧时不覆盖本地', async () => {
        const db = await seed(chatId);
        vi.spyOn(syncService, 'getRemoteStatus').mockResolvedValue({ exists: true, timestamp: 2000 });
        files.set(getSyncFileName(chatId), JSON.stringify({ events: [], entities: [], meta: { chatId, lastModified: 500 } }));
        expect(await syncService.autoSync(chatId)).toBe('synced');
        expect(await db.events.count()).toBe(1);
    });
    it('中文、大小写和长聊天名使用不同且长度受控的文件', async () => {
        const ids = [`${chatId}-甲`, `${chatId}-乙`, `${chatId}-A`, `${chatId}-a`, `${chatId}-${'长名称'.repeat(200)}`];
        for (const id of ids) {
            await seed(id, `记忆属于 ${id}`);
            expect(await syncService.upload(id)).toBe(true);
        }
        expect(files.size).toBe(ids.length);
        expect(new Set([...files.keys()].map((name) => name.toLowerCase())).size).toBe(ids.length);
        expect([...files.keys()].every((name) => name.length < 255)).toBe(true);
        for (const id of ids) {
            expect(await syncService.download(id)).toBe('success');
            expect((await getDbForChat(id).events.toArray())[0].summary).toBe(`记忆属于 ${id}`);
        }
    });

    it('新大文件的时间戳位于开头，分块读取也能正确识别', async () => {
        const db = await seed(chatId, 'x'.repeat(180000), 1234567890000);
        expect(await syncService.upload(chatId)).toBe(true);
        const dump = JSON.stringify(await exportChatData(db));
        expect(dump.indexOf('"lastModified"')).toBeLessThan(102400);
        expect(await syncService.getRemoteStatus(chatId)).toEqual({ exists: true, timestamp: 1234567890000 });
    });

    it('旧文件的 meta 在末尾且实体含同名字段时，仍读取真正的同步时间', async () => {
        files.set(
            getLegacySyncFileName(chatId),
            JSON.stringify({
                entities: [{ profile: { lastModified: 9999999999999 } }],
                events: [event('large', 'x'.repeat(180000))],
                meta: { lastModified: 1234567890000, scope_state: { chatId } },
            }),
        );
        expect(await syncService.getRemoteStatus(chatId)).toEqual({ exists: true, timestamp: 1234567890000 });
    });

    it('时间戳在分块边界被截断时，不返回部分数字', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(
            streamed('', [
                '{"meta":{"lastModified":12345',
                `67890000,"chatId":${JSON.stringify(chatId)},"note":"包含 } 与转义 \\\""},"events":[],"entities":[]}`,
            ]),
        );
        expect(await syncService.getRemoteStatus(chatId)).toEqual({ exists: true, timestamp: 1234567890000 });
    });

    it('已标明归属的旧备份可自动恢复并迁移，原文件保留', async () => {
        const id = `${chatId}-中文`;
        const db = await seed(id);
        const legacyName = getLegacySyncFileName(id);
        files.set(
            legacyName,
            JSON.stringify({
                events: [event('remote', '旧版记忆')],
                entities: [],
                meta: { lastModified: 2000, scope_state: { chatId: id, last_summarized_floor: 10 } },
            }),
        );
        settings.syncConfig = { enabled: true, autoSync: true };
        await syncService.autoSyncDownload(id);
        expect((await db.events.toArray()).map((item) => item.id)).toEqual(['remote']);
        expect(files.has(getSyncFileName(id))).toBe(true);
        expect(files.has(legacyName)).toBe(true);
        expect(await syncService.getRemoteStatus(id)).toEqual({ exists: true, timestamp: 2000 });
    });

    it.each(['中文', 'Latin', 'legacy_name'])(
        '无法确认归属的旧备份不会自动覆盖，需核对内容后明确恢复：%s',
        async (suffix) => {
            const id = `${chatId}-${suffix}`;
            const db = await seed(id);
            files.set(
                getLegacySyncFileName(id),
                JSON.stringify({
                    events: [event('legacy', '待核对的内容')],
                    entities: [],
                    meta: { lastModified: 2000 },
                }),
            );
            settings.syncConfig = { enabled: true, autoSync: true };
            await syncService.autoSyncDownload(id);
            expect(await syncService.autoSync(id)).toBe('legacy_unverified');
            expect(await syncService.download(id)).toBe('legacy_unverified');
            expect(await syncService.download(id, () => false)).toBe('cancelled');
            expect((await db.events.toArray())[0].summary).toBe('本地内容');

            const confirm = vi.fn(() => true);
            expect(await syncService.download(id, confirm)).toBe('success');
            expect(confirm).toHaveBeenCalledWith(
                expect.objectContaining({ eventCount: 1, summaryPreview: '待核对的内容' }),
            );
            expect((await db.events.toArray())[0].id).toBe('legacy');
            expect((await db.meta.get('chatId'))?.value).toBe(id);
            expect(files.has(getSyncFileName(id))).toBe(true);
        },
    );

    it.each([false, true])('拒绝属于其他聊天的备份，legacy=%s', async (legacy) => {
        const db = await seed(chatId);
        files.set(
            legacy ? getLegacySyncFileName(chatId) : getSyncFileName(chatId),
            JSON.stringify({
                events: [event('other')],
                entities: [],
                meta: { chatId: '另一个聊天', lastModified: 2000 },
            }),
        );
        const confirm = vi.fn(() => true);
        expect(await syncService.download(chatId, confirm)).toBe('error');
        expect(confirm).not.toHaveBeenCalled();
        expect((await db.events.toArray())[0].summary).toBe('本地内容');
    });

    it('删除聊天时保留归属不明的旧文件，避免删除另一聊天的备份', async () => {
        const id = `${chatId}-中文`;
        files.set(
            getLegacySyncFileName(id),
            JSON.stringify({ events: [], entities: [], meta: { lastModified: 2000 } }),
        );
        await syncService.purge(id);
        expect(deleted).toEqual([getSyncFileName(id)]);
        expect(files.has(getLegacySyncFileName(id))).toBe(true);
    });

    it('回滚的事务不会更新时间戳或上传未提交的数据', async () => {
        const db = await seed(chatId);
        const schedule = vi.spyOn(syncService, 'scheduleUpload');
        settings.syncConfig = { enabled: true, autoSync: true };
        await expect(
            db.transaction('rw', db.events, async () => {
                await db.events.update(`event-${chatId}`, { summary: '必须撤销的内容' });
                throw new Error('取消事务');
            }),
        ).rejects.toThrow('取消事务');
        await vi.advanceTimersByTimeAsync(4000);
        expect((await db.events.toArray())[0].summary).toBe('本地内容');
        expect((await db.meta.get('lastModified'))?.value).toBe(1000);
        expect(schedule).not.toHaveBeenCalled();
        expect(files.size).toBe(0);
    });

    it.each([{ summary: '编辑后的记忆' }, { is_archived: true }, { is_embedded: true, embedding: [0.1, 0.2] }])(
        '已有事件变更会更新时间戳并上传：%j',
        async (updates) => {
            const db = await seed(chatId);
            settings.syncConfig = { enabled: true, autoSync: true };
            const schedule = vi.spyOn(syncService, 'scheduleUpload');
            await db.events.update(`event-${chatId}`, updates);
            await vi.advanceTimersByTimeAsync(600);
            await vi.waitFor(() => expect(schedule).toHaveBeenCalledWith(chatId));
            expect((await db.meta.get('lastModified'))?.value).not.toBe(1000);
            await vi.advanceTimersByTimeAsync(60_100);
            await vi.waitFor(() => expect(files.has(getSyncFileName(chatId))).toBe(true));
            expect(JSON.parse(files.get(getSyncFileName(chatId))!).events[0]).toMatchObject(updates);
        },
    );
});
