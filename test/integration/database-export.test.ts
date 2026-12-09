import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { strFromU8, unzipSync } from 'fflate';
import { createDatabaseJsonExport, createDatabasesZipExport } from '@/data/DatabaseExport';
import { exportStoredChatData, getDbForChat, importChatData } from '@/data/db';
import { syncService } from '@/data/sync/SyncService';
import { EntityType } from '@/data/types/graph';

const databases: Dexie[] = [];
let sequence = 0;

async function seed(label = '中文聊天', chatId = `export-${++sequence}-${label}`) {
    const db = getDbForChat(chatId);
    databases.push(db);
    await db.events.put({
        id: 'event', summary: '包含中文、换行\n和向量的记忆', timestamp: 1, level: 1,
        significance_score: 0.5, is_archived: true, is_embedded: true, is_locked: true,
        embedding: [0.1, -0.2, 0.3], source_range: { start_index: 1, end_index: 10 },
        structured_kv: { event: '测试', time_anchor: '今天', role: ['Alice'], location: [], logic: [], causality: '' },
    });
    await db.entities.put({
        id: 'entity', name: 'Alice', type: EntityType.Character, aliases: ['艾丽丝'],
        description: '角色资料', profile: { identity: '朋友' }, last_updated_at: 2,
        is_locked: true, is_archived: true, embedding: [0.4, 0.5], is_embedded: true,
    });
    await db.meta.bulkPut([
        { key: 'lastModified', value: 1000 },
        { key: 'syncRevision', value: 'existing-revision' },
        { key: 'scope_state', value: { chatId, last_summarized_floor: 10 } },
        { key: '_sync', value: { lastSyncedAt: 1000 } },
    ]);
    return { chatId, db };
}

beforeEach(() => {
    vi.spyOn(syncService, 'isImportingChat').mockReturnValue(true);
    vi.spyOn(syncService, 'scheduleUpload').mockImplementation(() => {});
});

afterEach(async () => {
    for (const db of databases.splice(0)) {
        db.close();
        await Dexie.delete(db.name);
    }
    vi.restoreAllMocks();
});

describe('数据库 JSON 与批量 ZIP 导出', () => {
    it('完整保留事件、实体、向量和进度，兼容已有导入格式，且不改写或关闭源库', async () => {
        const { chatId, db } = await seed();
        const before = await db.meta.toArray();
        const file = await createDatabaseJsonExport(chatId);
        const dump = JSON.parse(await file.blob.text());
        expect(file.fileName).toMatch(/^Engram_.*中文聊天.*\.json$/);
        expect(file.blob.type).toBe('application/json;charset=utf-8');
        expect(dump.events).toEqual(await db.events.toArray());
        expect(dump.entities).toEqual(await db.entities.toArray());
        expect(dump.meta).toEqual({ chatId, lastModified: 1000, syncRevision: 'existing-revision', scope_state: { chatId, last_summarized_floor: 10 } });
        expect(await db.meta.toArray()).toEqual(before);
        expect(db.isOpen()).toBe(true);
        expect(syncService.scheduleUpload).not.toHaveBeenCalled();

        const restored = getDbForChat(`${chatId}-restored`);
        databases.push(restored);
        await importChatData(restored, dump);
        expect(await restored.events.toArray()).toEqual(dump.events);
        expect(await restored.entities.toArray()).toEqual(dump.entities);
    });

    it('批量仅包含选中的库，每个 ZIP 条目都是兼容单库格式的 JSON，并报告进度', async () => {
        const first = await seed('选中一');
        const second = await seed('选中二');
        await seed('未选中');
        const progress = vi.fn();
        const file = await createDatabasesZipExport([first.chatId, second.chatId, first.chatId], progress);
        const entries = unzipSync(new Uint8Array(await file.blob.arrayBuffer()));
        expect(file.fileName).toMatch(/^Engram_databases_.*\.zip$/);
        expect(file.blob.type).toBe('application/zip');
        expect(Object.keys(entries)).toHaveLength(2);
        expect(Object.values(entries).map(bytes => JSON.parse(strFromU8(bytes)))).toEqual([
            await exportStoredChatData(first.chatId), await exportStoredChatData(second.chatId),
        ]);
        expect(progress.mock.calls).toEqual([[1, 2], [2, 2]]);
    });

    it('空数据库仍可导出，旧版数据库不会被升级', async () => {
        const chatId = `export-${++sequence}-legacy`;
        const db = new Dexie(`Engram_${chatId}`);
        db.version(1).stores({ events: 'id', entities: 'id', meta: 'key' });
        databases.push(db);
        await db.open();
        const file = await createDatabaseJsonExport(chatId);
        expect(JSON.parse(await file.blob.text())).toEqual({ meta: { chatId }, events: [], entities: [] });
        expect(db.verno).toBe(1);
        const probe = new Dexie(db.name);
        try {
            await probe.open();
            expect(probe.verno).toBe(1);
            expect(probe.table('events').schema.indexes).toEqual([]);
        } finally {probe.close();}
    });

    it('缺失的数据库不会被创建；批量中途失败时不返回不完整的备份', async () => {
        const missing = `export-${++sequence}-missing`;
        await expect(createDatabaseJsonExport(missing)).rejects.toMatchObject({ name: 'NoSuchDatabaseError' });
        const present = await seed();
        await expect(createDatabasesZipExport([present.chatId, missing])).rejects.toMatchObject({ name: 'NoSuchDatabaseError' });
        expect(await Dexie.exists(`Engram_${missing}`)).toBe(false);
        expect(present.db.isOpen()).toBe(true);
    });

    it('拒绝空选择和空聊天标识', async () => {
        await expect(createDatabasesZipExport([])).rejects.toThrow('请先选择');
        await expect(createDatabaseJsonExport('')).rejects.toThrow('请选择');
    });

    it('特殊字符、大小写和长名称不会产生非法或重复的 ZIP 文件名', async () => {
        const labels = ['同名/聊天', '同名:聊天', 'Case', 'case', '\u0000\u001f聊天', "价格$&$`$'聊天", '😀'.repeat(100)];
        const prefix = `export-${++sequence}-`;
        const ids = [];
        for (const label of labels) {ids.push((await seed(label, prefix + label)).chatId);}
        const file = await createDatabasesZipExport(ids);
        const names = Object.keys(unzipSync(new Uint8Array(await file.blob.arrayBuffer())));
        expect(new Set(names.map(name => name.toLowerCase())).size).toBe(labels.length);
        expect(names.some(name => name.includes("价格$&$`$'聊天"))).toBe(true);
        for (const name of names) {
            expect(name).not.toMatch(/[<>:"/\\|?*\u0000-\u001f]/);
            expect(new TextEncoder().encode(name).length).toBeLessThan(256);
        }
    });
});
