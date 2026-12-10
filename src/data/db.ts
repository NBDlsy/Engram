/**
 * Engram Database (Dexie.js)
 *
 * V0.6 Multi-Database Architecture
 * Each chat_id gets its own isolated IndexedDB database.
 */

import type { Table } from 'dexie';
import Dexie from 'dexie';
import type { EntityNode, EventNode } from './types/graph';
import { generateShortUUID } from '@/core/utils';

/**
 * 每个聊天的元数据存储
 */
export interface ChatMeta {
    key: string;
    value: unknown;
}

export interface CommittedChangeBatch {
    from: string; to: string; full: boolean; eventIds: string[]; entityIds: string[];
}

import { Logger } from '../core/logger';
import { syncService } from './sync/SyncService';
import { getSyncFileName } from './sync/SyncFile';

const MODULE = 'Database';

/**
 * ChatDatabase - 单个聊天的数据库类
 */
export class ChatDatabase extends Dexie {
    events!: Table<EventNode, string>;
    entities!: Table<EntityNode, string>;
    meta!: Table<ChatMeta, string>;

    private chatId: string;
    private committedChanges: CommittedChangeBatch[] = [];

    /** 仅信任当前连接已提交且版本连续的变更；跨连接或通知缺口交由完整读取处理。 */
    getCommittedChanges(from: string, to: string): CommittedChangeBatch | undefined {
        if (from === to) {return undefined;}
        const start = this.committedChanges.findIndex(change => change.from === from);
        if (start < 0) {return undefined;}
        const result: CommittedChangeBatch = { from, to: from, full: false, eventIds: [], entityIds: [] };
        const events = new Set<string>(), entities = new Set<string>();
        for (const change of this.committedChanges.slice(start)) {
            if (change.from !== result.to) {return undefined;}
            result.to = change.to; result.full ||= change.full;
            change.eventIds.forEach(id => events.add(id)); change.entityIds.forEach(id => entities.add(id));
            if (events.size + entities.size > 512) {result.full = true;}
            if (result.to === to) {return { ...result, eventIds: [...events], entityIds: [...entities] };}
        }
        return undefined;
    }

    constructor(chatId: string) {
        // 数据库名格式: Engram_{chatId}
        super(`Engram_${chatId}`);
        this.chatId = chatId;

        // V0.9.4: Schema 升级 - entities 表添加 *aliases
        // V1.5.0: Schema 升级 - 添加 is_archived, is_embedded 索引支持 Dashboard 高效统计
        this.version(3).stores({
            // Events: 核心记忆单元
            events: 'id, timestamp, significance_score, level, is_archived, is_embedded',
            // Entities: 图谱实体 (添加 is_archived 索引)
            entities: 'id, type, name, *aliases, is_archived',
            // Meta: 状态存储 (lastSummarizedFloor 等)
            meta: 'key'
        });

        // 把版本与内容写入同一事务，其他标签页也能立即识别修改；回滚时一起撤销。
        // 只增加已有 meta 表的事务范围，不修改数据库 schema。
        const scheduledTransactions = new WeakSet<object>();
        const changesByTransaction = new WeakMap<object, { from: string; to: string; full: boolean; events: Set<string>; entities: Set<string> }>();
        this.use({
            stack: 'dbcore',
            name: 'EngramSyncRevision',
            create: down => ({
                ...down,
                transaction: (stores, mode, options) => down.transaction(
                    mode === 'readwrite' ? [...new Set([...stores, 'meta'])] : stores, mode, options,
                ),
                table: name => {
                    const table = down.table(name);
                    return {
                        ...table,
                        mutate: async request => {
                            const result = await table.mutate(request);
                            const changesContent = name !== 'meta' || request.type === 'deleteRange' ||
                                (request.type === 'delete' ? request.keys : request.values.map(value => value.key))
                                    .some(key => !['_sync', 'syncRevision', 'lastModified'].includes(key));
                            const requestedCount = request.type === 'deleteRange' ? 1 : request.type === 'delete' ? request.keys.length : request.values.length;
                            if (!changesContent || result.numFailures >= requestedCount || syncService.isImportingChat(this.chatId)) {return result;}
                            const meta = down.table('meta');
                            const [previous, previousRevision] = await Promise.all([
                                meta.get({ trans: request.trans, key: 'lastModified' }), meta.get({ trans: request.trans, key: 'syncRevision' }),
                            ]);
                            const nextRevision = generateShortUUID('sync_', 20);
                            const version = await meta.mutate({
                                type: 'put', trans: request.trans,
                                values: [
                                    { key: 'syncRevision', value: nextRevision },
                                    { key: 'lastModified', value: Math.max(Date.now(), (Number(previous?.value) || 0) + 1) },
                                ],
                            });
                            if (version.numFailures) {request.trans.abort(); throw new Error('同步版本写入失败');}
                            const before = String(previousRevision?.value || '');
                            const trace = changesByTransaction.get(request.trans) || { from: before, to: before, full: false, events: new Set<string>(), entities: new Set<string>() };
                            if (trace.to !== before) {trace.full = true;}
                            trace.to = nextRevision;
                            if (name === 'events' || name === 'entities') {
                                const ids = request.type === 'deleteRange' ? undefined : request.type === 'delete' ? request.keys
                                    : request.values.map(value => value?.id);
                                if (!ids || ids.some(id => typeof id !== 'string')) {trace.full = true;}
                                else if (!trace.full) {ids.forEach(id => trace[name].add(id as string));}
                                if (trace.events.size + trace.entities.size > 512) {trace.full = true;}
                            }
                            if (trace.full) {trace.events.clear(); trace.entities.clear();}
                            changesByTransaction.set(request.trans, trace);
                            if (!scheduledTransactions.has(request.trans)) {
                                scheduledTransactions.add(request.trans);
                                const transaction = request.trans as unknown as IDBTransaction;
                                transaction.addEventListener('complete', () => {
                                    const changes = changesByTransaction.get(request.trans)!;
                                    this.committedChanges.push({ from: changes.from, to: changes.to, full: changes.full,
                                        eventIds: [...changes.events], entityIds: [...changes.entities] });
                                    if (this.committedChanges.length > 32) {this.committedChanges.shift();}
                                    this.scheduleCommittedUpload();
                                }, { once: true });
                            }
                            return result;
                        },
                    };
                },
            }),
        });
    }

    private lastUpdateTimer: any = null;

    /**
     * 合并事务提交后的上传调度；版本已与数据一起写入。
     */
    private scheduleCommittedUpload() {
        // 检查导入锁 - 如果正在导入，完全跳过
        if (syncService.isImportingChat(this.chatId)) {
            return;
        }

        // 如果已经有一个在排队了，直接跳过 (500ms 窗口防抖)
        if (this.lastUpdateTimer) {return;}

        this.lastUpdateTimer = setTimeout(() => {
            this.lastUpdateTimer = null;
            
            // 再次检查导入状态（防止在延时期间状态变化）
            if (syncService.isImportingChat(this.chatId)) {
                return;
            }

            if (this.isOpen()) {syncService.scheduleUpload(this.chatId);}
        }, 500);
    }

    override close(): void {
        this.committedChanges = [];
        clearTimeout(this.lastUpdateTimer);
        this.lastUpdateTimer = null;
        super.close();
    }
}

// ======================== 数据库工厂 ========================

// 导出数据接口
export interface ChatDataDump {
    events: EventNode[];
    entities: EntityNode[];
    meta: Record<string, any>;
}

/**
 * 导出数据库所有数据
 */
export async function exportChatData(db: Dexie): Promise<ChatDataDump> {
    const eventsTable = db.table<EventNode, string>('events');
    const entitiesTable = db.table<EntityNode, string>('entities');
    const metaTable = db.table<ChatMeta, string>('meta');
    return db.transaction('r', eventsTable, entitiesTable, metaTable, async () => {
        const events = await eventsTable.toArray();
        const entities = await entitiesTable.toArray();
        const metaArr = await metaTable.toArray();
        // 本机上传确认不进入远端文件，也不参与内容快照比较。
        const meta = Object.fromEntries(metaArr.filter(({ key }) => key !== '_sync').map(({ key, value }) => [key, value]));

        // 元数据保持在文件头部，兼容同步状态的流式读取。
        return { meta: { ...meta, chatId: db.name.slice('Engram_'.length) }, entities, events };
    });
}

/** 只打开已有数据库，不创建、升级数据库，也不关闭当前聊天使用的连接。 */
export async function exportStoredChatData(chatId: string): Promise<ChatDataDump> {
    if (!chatId) {throw new Error('请选择要导出的聊天数据库');}
    const db = new Dexie(`Engram_${chatId}`, { autoOpen: false });
    try {
        await db.open();
        return await exportChatData(db);
    } finally {
        db.close();
    }
}

export class SyncConflictError extends Error {
    constructor() { super('下载期间本地记忆发生变化，已保留本地数据'); }
}

/**
 * 导入数据到数据库（覆盖）
 */
export async function importChatData(db: Dexie, data: ChatDataDump, expectedLocal?: ChatDataDump): Promise<void> {
    const eventsTable = db.table<EventNode, string>('events');
    const entitiesTable = db.table<EntityNode, string>('entities');
    const metaTable = db.table<ChatMeta, string>('meta');
    await db.transaction('rw', eventsTable, entitiesTable, metaTable, async () => {
        // 与覆盖使用同一事务，也能识别尚未更新 lastModified 的写入及其他标签页的编辑。
        if (expectedLocal && JSON.stringify(await exportChatData(db)) !== JSON.stringify(expectedLocal)) {
            throw new SyncConflictError();
        }
        // 清空
        await eventsTable.clear();
        await entitiesTable.clear();
        await metaTable.clear();

        // 批量添加
        await eventsTable.bulkAdd(data.events);
        await entitiesTable.bulkAdd(data.entities);

        // 转换 meta 因为它是一个 KV 表
        const metaEntries = Object.entries(data.meta || {}).filter(([key]) => key !== '_sync').map(([key, value]) => ({ key, value }));
        await metaTable.bulkAdd(metaEntries);
    });
}

/** 原生 open 的创建事件用于原子占用名称，已有库不升级、不写入。 */
function reserveImportDatabase(name: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
        let created = false;
        const request = indexedDB.open(name);
        request.onupgradeneeded = () => {created = true;};
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            request.result.close();
            resolve(created);
        };
    });
}

/** 恢复到独立的本地库；名称已占用时另存副本，不覆盖已有聊天。 */
export async function importStoredChatData(data: ChatDataDump, sourceChatId: string): Promise<string> {
    if (!sourceChatId) {throw new Error('导入数据库缺少名称');}
    for (let attempt = 0; attempt < 5; attempt++) {
        const chatId = attempt === 0 ? sourceChatId : `${sourceChatId}__import_${generateShortUUID('', 12)}`;
        const name = `Engram_${chatId}`;
        const restore = async () => {
            if (!await reserveImportDatabase(name)) {return null;}
            // 沿用现有 schema；实际数据用独立连接写入，不触发自动上传。
            const schemaDb = new ChatDatabase(chatId);
            const db = new Dexie(name, { autoOpen: false });
            try {
                await schemaDb.open();
                schemaDb.close();
                await db.open();
                const meta = {
                    ...data.meta, chatId, lastModified: Date.now(), syncRevision: generateShortUUID('sync_', 20),
                    ...(data.meta.scope_state ? { scope_state: { ...data.meta.scope_state, chatId } } : {}),
                };
                // 其他标签页在占名后写入了数据时，保留该库并改用另一个副本名。
                await importChatData(db, { ...data, meta }, { meta: { chatId }, entities: [], events: [] });
                return chatId;
            } catch (error) {
                if (error instanceof SyncConflictError) {return null;}
                schemaDb.close();
                db.close();
                await Dexie.delete(name);
                throw error;
            } finally {
                schemaDb.close();
                db.close();
            }
        };
        const restored = typeof navigator !== 'undefined' && navigator.locks
            ? await navigator.locks.request(`engram-sync:${getSyncFileName(chatId)}`, restore)
            : await restore();
        if (restored) {return restored;}
    }
    throw new Error('无法分配导入数据库名称，请重试');
}

/** 数据库实例缓存 */
const dbCache = new Map<string, ChatDatabase>();

/**
 * 获取某个聊天的数据库实例（带缓存）
 */
export function getDbForChat(chatId: string): ChatDatabase {
    if (!chatId) {
        throw new Error('[Engram DB] chatId is required');
    }

    if (!dbCache.has(chatId)) {
        Logger.debug(MODULE, `Creating database for chat: ${chatId}`);
        dbCache.set(chatId, new ChatDatabase(chatId));
    }
    return dbCache.get(chatId)!;
}

/**
 * 关闭并移除缓存的数据库
 */
function closeDb(chatId: string): void {
    const db = dbCache.get(chatId);
    if (db) {
        db.close();
        dbCache.delete(chatId);
        Logger.debug(MODULE, `Closed database for chat: ${chatId}`);
    }
}

/**
 * 检查某个聊天的数据库是否存在（不会自动创建）
 */
export function hasDbForChat(chatId: string): boolean {
    return dbCache.has(chatId);
}

/**
 * 获取数据库实例（如果存在），不自动创建
 */
export function tryGetDbForChat(chatId: string): ChatDatabase | null {
    return dbCache.get(chatId) || null;
}

/**
 * 删除整个聊天的数据库
 */
export async function deleteDatabase(chatId: string): Promise<void> {
    await syncService.cancelSync(chatId, true);
    const { brainRecallCache } = await import('@/modules/rag/retrieval/BrainRecallCache');
    await brainRecallCache.removeChat(chatId);
    closeDb(chatId);
    await Dexie.delete(`Engram_${chatId}`);
    Logger.info(MODULE, `Deleted database for chat: ${chatId}`);
}

/**
 * 列出所有 Engram 数据库名称
 */
export async function listAllDatabases(): Promise<string[]> {
    const allDbs = await Dexie.getDatabaseNames();
    return allDbs.filter(name => name.startsWith('Engram_'));
}

/**
 * 获取所有 Engram 数据库的 chatId 列表
 */
export async function listAllChatIds(): Promise<string[]> {
    const dbNames = await listAllDatabases();
    return dbNames.map(name => name.replace('Engram_', ''));
}

/**
 * 删除所有 Engram 数据库 (危险操作！)
 */
export async function deleteAllDatabases(): Promise<number> {
    const dbNames = await listAllDatabases();
    for (const name of dbNames) {
        await deleteDatabase(name.slice('Engram_'.length));
    }
    dbCache.clear();
    Logger.warn(MODULE, `Deleted ${dbNames.length} databases`);
    return dbNames.length;
}

export interface DatabaseStats {
    chatId: string;
    lastUpdateTime: number;
}

/**
 * 获取单个数据库的统计信息（仅包含基础信息）
 */
export async function getDatabaseStats(chatId: string): Promise<DatabaseStats> {
    try {
        // 使用单独的实例，查询完毕后迅速关闭
        const tempDb = new ChatDatabase(chatId);
        if (!await Dexie.exists(tempDb.name)) {
             tempDb.close();
             return { chatId, lastUpdateTime: 0 };
        }
        
        // 快速读取 meta 设置
        const lastModifiedMeta = await tempDb.meta.get('lastModified');
        tempDb.close();
        
        return {
            chatId,
            lastUpdateTime: lastModifiedMeta ? Number(lastModifiedMeta.value) : 0
        };
    } catch (error) {
        Logger.error(MODULE, `Failed to get stats for chat ${chatId}`, error);
        return { chatId, lastUpdateTime: 0 };
    }
}
