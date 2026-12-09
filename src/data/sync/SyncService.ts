import { LogModule, Logger } from '@/core/logger';
import { getRequestHeaders, getSTContext } from '@/integrations/tavern';
import type { ChatDataDump, ChatDatabase } from '@/data/db';
import { getDbForChat, exportChatData, importChatData, SyncConflictError } from '@/data/db';
import { getSyncWarningThresholdMB, SettingsManager } from '@/config/settings';
import Dexie from 'dexie';
import { notificationService } from '@/ui/services/NotificationService';
import { getSyncFileName, getLegacySyncFileName, needsLegacyConfirmation, readSyncMetadata } from './SyncFile';

const MODULE = LogModule.DATA_SYNC;
const DEFAULT_UPLOAD_INTERVAL = 60;

interface SyncVersion {
    timestamp: number;
    revision: string;
}

interface LocalSyncState extends SyncVersion {
    acknowledged?: SyncVersion & { syncedAt: number };
}

interface UploadState {
    dirty: boolean;
    uploading: boolean;
    failures: number;
    lastAttemptAt: number;
    pendingSince: number;
    cancelled: boolean;
    timer?: ReturnType<typeof setTimeout>;
    controller?: AbortController;
}

export interface ChatSyncStatus {
    pending: boolean;
    uploading: boolean;
    failed: boolean;
    lastSyncedAt: number;
}

export interface RemoteSyncStatus {
    exists: boolean;
    timestamp: number;
    revision?: string;
    requiresConfirmation?: boolean;
    error?: boolean;
}

export interface LegacySyncPreview {
    fileName: string;
    eventCount: number;
    entityCount: number;
    summaryPreview: string;
}

type ConfirmLegacySync = (preview: LegacySyncPreview) => boolean | Promise<boolean>;

function versionOf(meta: Record<string, any>): SyncVersion {
    return { timestamp: Number(meta.lastModified) || 0, revision: String(meta.syncRevision || '') };
}

function sameVersion(a: SyncVersion, b: SyncVersion): boolean {
    return a.timestamp === b.timestamp && a.revision === b.revision;
}

class SyncService {
    private static instance: SyncService;
    private uploads = new Map<string, UploadState>();
    private operations = new Map<string, Promise<unknown>>();
    private automaticChecks = new Map<string, Promise<void>>();
    private deletedChats = new Set<string>();
    private importingChats = new Map<string, number>();
    private syncConfigKey = '';

    public get isImportingState(): boolean { return this.importingChats.size > 0; }
    public isImportingChat(chatId: string): boolean { return this.importingChats.has(chatId); }

    private constructor() {
        Logger.info(MODULE, 'Initialized SyncService');
        SettingsManager.subscribe(() => {
            const config = SettingsManager.getSettings().syncConfig;
            const key = `${config?.enabled}:${config?.autoSync}:${this.uploadInterval()}`;
            if (key === this.syncConfigKey) {return;}
            this.syncConfigKey = key;
            for (const [chatId, state] of this.uploads) {
                this.clearUploadTimer(state);
                this.queueUpload(chatId, state);
            }
            const currentChatId = getSTContext()?.chatId;
            if (currentChatId && this.autoSyncEnabled()) {void this.autoSyncDownload(currentChatId);}
        });
        this.initEventListeners();
    }

    private initEventListeners() {
        setTimeout(async () => {
            const { EventBus, TavernEventType } = await import('@/integrations/tavern');
            EventBus.on(TavernEventType.CHAT_CHANGED, () => {
                const chatId = getSTContext()?.chatId;
                if (chatId) {setTimeout(() => void this.autoSyncDownload(chatId), 1000);}
            });
            const initialChatId = getSTContext()?.chatId;
            if (initialChatId) {void this.autoSyncDownload(initialChatId);}
            document.addEventListener('visibilitychange', () => {
                const chatId = getSTContext()?.chatId;
                if (document.visibilityState === 'visible' && chatId) {void this.autoSyncDownload(chatId);}
            });
        }, 2000);
    }

    public static getInstance(): SyncService {
        if (!SyncService.instance) {SyncService.instance = new SyncService();}
        return SyncService.instance;
    }

    private uploadInterval(): number {
        const seconds = Number(SettingsManager.getSettings().syncConfig?.uploadInterval);
        return (Number.isFinite(seconds) && seconds >= 30 && seconds <= 300 ? seconds : DEFAULT_UPLOAD_INTERVAL) * 1000;
    }

    private autoSyncEnabled(): boolean {
        const config = SettingsManager.getSettings().syncConfig;
        return Boolean(config?.enabled && config.autoSync);
    }

    private uploadState(chatId: string): UploadState {
        if (!this.uploads.has(chatId)) {
            this.uploads.set(chatId, { dirty: false, uploading: false, failures: 0, lastAttemptAt: 0, pendingSince: 0, cancelled: false });
        }
        return this.uploads.get(chatId)!;
    }

    private clearUploadTimer(state: UploadState): void {
        clearTimeout(state.timer);
        state.timer = undefined;
    }

    // 上传、下载共用队列，确保旧上传不能在新下载后覆盖服务端。
    private withChatLock<T>(chatId: string, operation: () => Promise<T>): Promise<T> {
        const previous = this.operations.get(chatId) ?? Promise.resolve();
        const task = previous.catch(() => undefined).then(async () => {
            const state = this.uploads.get(chatId);
            const controller = new AbortController();
            if (state && !state.cancelled) {state.controller = controller;}
            const timeout = setTimeout(() => controller.abort(), 120_000);
            try {
                // 同源标签页可共享浏览器锁；普通 HTTP 环境沿用本页队列。
                if (typeof navigator !== 'undefined' && navigator.locks && !state?.cancelled) {
                    let entered = false;
                    try {
                        return await navigator.locks.request(`engram-sync:${getSyncFileName(chatId)}`, { signal: controller.signal }, () => {
                            entered = true;
                            return operation();
                        });
                    } catch (error) {
                        if (entered || !controller.signal.aborted) {throw error;}
                    }
                }
                return await operation();
            } finally {
                clearTimeout(timeout);
                if (state) {state.controller = undefined;}
            }
        });
        const completion = task.finally(() => {
            if (this.operations.get(chatId) === completion) {
                this.operations.delete(chatId);
                const state = this.uploads.get(chatId);
                if (state) {this.queueUpload(chatId, state);}
            }
        });
        this.operations.set(chatId, completion);
        return completion;
    }

    private async readLocalState(db: ChatDatabase): Promise<LocalSyncState> {
        const rows = await db.meta.bulkGet(['lastModified', 'syncRevision', '_sync']);
        return {
            timestamp: Number(rows[0]?.value) || 0,
            revision: String(rows[1]?.value || ''),
            acknowledged: rows[2]?.value as LocalSyncState['acknowledged'],
        };
    }

    public async getChatSyncStatus(chatId: string): Promise<ChatSyncStatus> {
        // 状态面板轮询不得在用户删除聊天后重新创建空库。
        if (this.deletedChats.has(chatId) || !await Dexie.exists(`Engram_${chatId}`)) {
            return { pending: false, uploading: false, failed: false, lastSyncedAt: 0 };
        }
        const local = await this.readLocalState(getDbForChat(chatId));
        const state = this.uploads.get(chatId);
        return {
            pending: Boolean(state?.dirty || (local.timestamp && (!local.acknowledged || !sameVersion(local, local.acknowledged)))),
            uploading: Boolean(state?.uploading),
            failed: Boolean(state?.failures),
            lastSyncedAt: local.acknowledged?.syncedAt || 0,
        };
    }

    /** 合并固定时间窗口内的修改，持续写入也不会无限延后上传。 */
    public scheduleUpload(chatId: string): void {
        if (this.isImportingChat(chatId)) {return;}
        // 真正的新写入可以重新启用该聊天；初始化或焦点事件不能撤销删除。
        this.deletedChats.delete(chatId);
        const state = this.uploadState(chatId);
        if (!state.dirty) {state.pendingSince = Date.now();}
        state.dirty = true;
        this.queueUpload(chatId, state);
    }

    private queueUpload(chatId: string, state: UploadState): void {
        if (!state.dirty || state.cancelled || this.deletedChats.has(chatId) || state.timer || this.operations.has(chatId) || !this.autoSyncEnabled()) {return;}
        const interval = this.uploadInterval();
        const retryDelay = Math.min(300_000, interval * 2 ** Math.min(state.failures, 3));
        const delay = Math.max(0, (state.lastAttemptAt ? state.lastAttemptAt + retryDelay : state.pendingSince + interval) - Date.now());
        state.timer = setTimeout(() => {
            state.timer = undefined;
            if (!this.autoSyncEnabled() || state.cancelled) {return;}
            void this.withChatLock(chatId, async () => {
                if (!this.autoSyncEnabled() || state.cancelled) {return;}
                // 手动上传可能排在定时任务前面，需要重新检查频率。
                if (state.lastAttemptAt && Date.now() - state.lastAttemptAt < this.uploadInterval()) {return;}
                const local = await this.readLocalState(getDbForChat(chatId));
                if (!state.failures && local.acknowledged && sameVersion(local, local.acknowledged)) {
                    await this.performUpload(chatId, state, false);
                    return;
                }
                const remote = await this.getRemoteStatus(chatId);
                if (state.cancelled || !this.autoSyncEnabled()) {return;}
                if (remote.error || remote.requiresConfirmation || this.remoteConflicts(local, remote)) {
                    state.failures++;
                    state.lastAttemptAt = Date.now();
                    return;
                }
                await this.performUpload(chatId, state, false);
            }).catch(error => Logger.error(MODULE, `Auto-upload failed for ${chatId}`, error));
        }, delay);
    }

    private getSyncFileUrl(fileName: string): string { return `/user/files/${fileName}?t=${Date.now()}`; }

    private async fetchRemoteFile(chatId: string) {
        const candidates = [getSyncFileName(chatId), getLegacySyncFileName(chatId)];
        for (const [index, fileName] of candidates.entries()) {
            const response = await fetch(this.getSyncFileUrl(fileName), { signal: this.uploads.get(chatId)?.controller?.signal });
            if (response.status === 404) {await response.body?.cancel(); continue;}
            if (!response.ok) {throw new Error(`同步读取失败: HTTP ${response.status}`);}
            return { response, fileName, legacy: index === 1 };
        }
        return null;
    }

    /** 默认保留强制上传行为；并发调用合并为同一版本的一次上传。 */
    public upload(chatId: string, force = true): Promise<boolean> {
        this.deletedChats.delete(chatId);
        const state = this.uploadState(chatId);
        const busy = this.operations.has(chatId);
        this.clearUploadTimer(state);
        return this.withChatLock(chatId, () => this.performUpload(chatId, state, force && !busy));
    }

    private async performUpload(chatId: string, state: UploadState, force: boolean): Promise<boolean> {
        if (state.cancelled) {return false;}
        try {
            const db = getDbForChat(chatId);
            const local = await this.readLocalState(db);
            // 强制恢复远端备份失败后，即使本地版本没变，也必须允许重试。
            if (!force && !state.failures && local.acknowledged && sameVersion(local, local.acknowledged)) {
                state.dirty = false;
                state.failures = 0;
                return true;
            }
            state.uploading = true;
            state.dirty = true;
            state.lastAttemptAt = Date.now();
            if (!local.timestamp) {
                await db.transaction('rw', db.meta, async () => {
                    if (!(await db.meta.get('lastModified'))?.value) {
                        await db.meta.put({ key: 'lastModified', value: Math.max(1, Date.now()) });
                    }
                });
            }
            const dump = await exportChatData(db);
            // 版本必须来自同一个快照，不能读到导出完成后才产生的时间戳。
            const jsonString = JSON.stringify(dump);
            const blob = new Blob([jsonString], { type: 'application/json' });
            const warningThresholdMB = getSyncWarningThresholdMB(SettingsManager.getSettings().syncConfig?.warningThresholdMB);
            if (blob.size / 1024 / 1024 > warningThresholdMB) {
                Logger.warn(MODULE, `同步内容较大 (${(blob.size / 1024 / 1024).toFixed(2)} MB)`);
                notificationService.warning(`当前聊天同步数据为 ${(blob.size / 1024 / 1024).toFixed(2)} MB，超过设置的 ${warningThresholdMB} MB 提醒阈值，同步可能需要更长时间。可在「设置 → 数据管理 → 数据提醒」调整。`, '数据提醒');
            }
            const base64Data = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve((reader.result as string).split(',')[1]);
                reader.onerror = () => reject(new Error('Base64 encoding failed'));
                reader.readAsDataURL(blob);
            });
            if (state.cancelled) {return false;}
            state.controller ??= new AbortController();
            let response: Response | undefined;
            for (let attempt = 0; attempt < 3; attempt++) {
                if (state.cancelled) {return false;}
                try {
                    response = await fetch('/api/files/upload', {
                        method: 'POST', headers: getRequestHeaders(), signal: state.controller.signal,
                        body: JSON.stringify({ name: getSyncFileName(chatId), data: base64Data }),
                    });
                    if (response.ok) {break;}
                    await response.body?.cancel();
                } catch (error) {
                    if (state.cancelled || attempt === 2) {throw error;}
                }
                if (attempt < 2) {await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));}
            }
            if (state.cancelled) {return false;}
            if (!response?.ok) {throw new Error(`Upload failed: HTTP ${response?.status}`);}
            const acknowledged = { ...versionOf(dump.meta), syncedAt: Date.now() };
            await db.meta.put({ key: '_sync', value: acknowledged });
            const current = await this.readLocalState(db);
            state.dirty = !sameVersion(current, acknowledged);
            if (!state.dirty) {state.pendingSince = 0;}
            state.failures = 0;
            Logger.success(MODULE, `上传完成: ${getSyncFileName(chatId)}`);
            return true;
        } catch (error) {
            if (!state.cancelled) {
                state.dirty = true;
                state.failures++;
                Logger.error(MODULE, `Upload error for ${chatId}`, error);
            }
            return false;
        } finally {
            state.uploading = false;
        }
    }

    /** 删除数据库前取消排队任务并等正在进行的操作结束，避免重新创建空库。 */
    public async cancelSync(chatId: string, preventAutomatic = false): Promise<void> {
        if (preventAutomatic) {this.deletedChats.add(chatId);}
        const state = this.uploadState(chatId);
        state.cancelled = true;
        this.clearUploadTimer(state);
        state.controller?.abort();
        await this.operations.get(chatId)?.catch(() => undefined);
        this.uploads.delete(chatId);
    }

    public async purge(chatId: string): Promise<void> {
        await this.cancelSync(chatId, true);
        try {
            const deleteFile = (fileName: string) => fetch('/api/files/delete', {
                body: JSON.stringify({ path: fileName }), headers: getRequestHeaders(), method: 'POST',
            });
            await deleteFile(getSyncFileName(chatId));
            const response = await fetch(this.getSyncFileUrl(getLegacySyncFileName(chatId)));
            if (response.ok && !needsLegacyConfirmation(chatId, await readSyncMetadata(response), true)) {
                await deleteFile(getLegacySyncFileName(chatId));
            }
        } catch { /* 保持旧的清理失败容错行为。 */ }
    }

    public async getRemoteStatus(chatId: string): Promise<RemoteSyncStatus> {
        try {
            const remote = await this.fetchRemoteFile(chatId);
            if (!remote) {return { exists: false, timestamp: 0 };}
            const meta = await readSyncMetadata(remote.response);
            const requiresConfirmation = needsLegacyConfirmation(chatId, meta, remote.legacy);
            return {
                exists: true, timestamp: Number(meta.lastModified) || 0,
                ...(meta.syncRevision ? { revision: String(meta.syncRevision) } : {}),
                ...(requiresConfirmation ? { requiresConfirmation: true } : {}),
            };
        } catch (error) {
            Logger.warn(MODULE, `无法读取 ${chatId} 的同步状态`, error);
            return { exists: false, timestamp: 0, error: true };
        }
    }

    private remoteConflicts(local: LocalSyncState, remote: RemoteSyncStatus): boolean {
        if (!remote.exists) {return false;}
        const remoteVersion = { timestamp: remote.timestamp, revision: remote.revision || '' };
        if (sameVersion(local, remoteVersion)) {return false;}
        // 本地与远端都在上次同步后发生修改时，整库覆盖无法自动合并。
        return remote.timestamp >= local.timestamp || Boolean(local.acknowledged &&
            !sameVersion(local, local.acknowledged) && !sameVersion(remoteVersion, local.acknowledged));
    }

    public download(chatId: string, confirmLegacy?: ConfirmLegacySync, expectedLocal?: ChatDataDump): Promise<string> {
        this.deletedChats.delete(chatId);
        const state = this.uploadState(chatId);
        return this.withChatLock(chatId, () => this.performDownload(chatId, state, confirmLegacy, expectedLocal));
    }

    private async performDownload(chatId: string, state: UploadState, confirmLegacy?: ConfirmLegacySync, expectedLocal?: ChatDataDump): Promise<string> {
        try {
            if (state.cancelled) {return 'cancelled';}
            const db = getDbForChat(chatId);
            const localSnapshot = expectedLocal ?? await exportChatData(db);
            const remote = await this.fetchRemoteFile(chatId);
            if (!remote) {return 'no_data';}
            const dump = await remote.response.json() as ChatDataDump;
            if (!Array.isArray(dump.events) || !Array.isArray(dump.entities)) {throw new Error('Invalid file format: missing events or entities');}
            const meta = dump.meta || {};
            if (needsLegacyConfirmation(chatId, meta, remote.legacy)) {
                if (!confirmLegacy) {return 'legacy_unverified';}
                if (!await confirmLegacy({
                    fileName: remote.fileName, eventCount: dump.events.length, entityCount: dump.entities.length,
                    summaryPreview: dump.events.slice(0, 2).map(event => String(event.summary || '').slice(0, 150)).join('\n'),
                })) {return 'cancelled';}
            }
            if (expectedLocal && (Number(meta.lastModified) || 0) <= (Number(expectedLocal.meta.lastModified) || 0)) {return 'synced';}
            if (state.cancelled) {return 'cancelled';}
            dump.meta = { ...meta, chatId };
            if (meta.scope_state) {dump.meta.scope_state = { ...meta.scope_state, chatId };}
            this.importingChats.set(chatId, (this.importingChats.get(chatId) || 0) + 1);
            try {await importChatData(db, dump, localSnapshot);}
            finally {
                const remaining = (this.importingChats.get(chatId) || 1) - 1;
                if (remaining) {this.importingChats.set(chatId, remaining);} else {this.importingChats.delete(chatId);}
            }
            const acknowledged = { ...versionOf(dump.meta), syncedAt: Date.now() };
            await db.meta.put({ key: '_sync', value: acknowledged });
            state.dirty = !sameVersion(await this.readLocalState(db), acknowledged);
            state.failures = 0;
            this.clearUploadTimer(state);
            // 已在同一个聊天队列里，直接迁移，保留旧文件。
            if (remote.legacy) {await this.performUpload(chatId, state, true);}
            return 'success';
        } catch (error) {
            if (error instanceof SyncConflictError) {
                notificationService.warning(error.message, 'Engram');
                return 'conflict';
            }
            Logger.error(MODULE, `Download failed for ${chatId}`, error);
            return 'error';
        }
    }

    /** 自动检查只下载；同一聊天的重复焦点事件共用一次检查。 */
    public autoSyncDownload(chatId: string): Promise<void> {
        if (!this.autoSyncEnabled() || this.deletedChats.has(chatId)) {return Promise.resolve();}
        const active = this.automaticChecks.get(chatId);
        if (active) {return active;}
        const state = this.uploadState(chatId);
        const task = this.withChatLock(chatId, () => this.synchronize(chatId, state, false))
            .then(result => {
                if (result === 'downloaded') {notificationService.success('已自动同步云端数据', 'Engram', { timeOut: 3000 });}
            })
            .catch(error => Logger.error(MODULE, `Sync check failed for ${chatId}`, error))
            .finally(() => this.automaticChecks.delete(chatId));
        this.automaticChecks.set(chatId, task);
        return task;
    }

    /** 手动立即同步：本地更新时直接上传，绕过自动上传间隔。 */
    public autoSync(chatId: string): Promise<string> {
        this.deletedChats.delete(chatId);
        const state = this.uploadState(chatId);
        this.clearUploadTimer(state);
        return this.withChatLock(chatId, () => this.synchronize(chatId, state, true));
    }

    private async synchronize(chatId: string, state: UploadState, allowUpload: boolean): Promise<string> {
        if (state.cancelled || (!allowUpload && (!this.autoSyncEnabled() || this.deletedChats.has(chatId)))) {return 'ignored';}
        const db = getDbForChat(chatId);
        // 普通检查只读取三条 meta；确认需要下载后才获取完整冲突保护快照。
        const before = await this.readLocalState(db);
        if (before.timestamp && (!before.acknowledged || !sameVersion(before, before.acknowledged))) {
            if (!state.dirty) {state.pendingSince = Date.now();}
            state.dirty = true;
        }
        const remote = await this.getRemoteStatus(chatId);
        if (state.cancelled || (!allowUpload && !this.autoSyncEnabled())) {return 'ignored';}
        if (remote.error) {return 'error';}
        if (remote.requiresConfirmation) {return 'legacy_unverified';}
        const local = await this.readLocalState(db);
        if (!sameVersion(before, local)) {return 'conflict';}
        const remoteVersion = { timestamp: remote.timestamp, revision: remote.revision || '' };
        if (remote.exists && sameVersion(local, remoteVersion)) {
            await db.meta.put({ key: '_sync', value: { timestamp: local.timestamp, revision: local.revision, syncedAt: local.acknowledged?.syncedAt || Date.now() } });
            state.dirty = false;
            state.failures = 0;
            return 'synced';
        }
        if (remote.exists && remote.timestamp === local.timestamp) {return 'conflict';}
        if (remote.exists && local.acknowledged && !sameVersion(local, local.acknowledged) && !sameVersion(remoteVersion, local.acknowledged)) {return 'conflict';}
        if (remote.exists && remote.timestamp > local.timestamp) {
            const snapshot = await exportChatData(db);
            if (!sameVersion(local, versionOf(snapshot.meta))) {return 'conflict';}
            const result = await this.performDownload(chatId, state, undefined, snapshot);
            return result === 'success' ? 'downloaded' : result === 'conflict' || result === 'synced' ? result : 'error';
        }
        if (!allowUpload) {return remote.exists ? 'synced' : 'ignored';}
        if (!remote.exists && !local.timestamp) {return 'ignored';}
        return await this.performUpload(chatId, state, true) ? 'uploaded' : 'error';
    }
}

export const syncService = SyncService.getInstance();
