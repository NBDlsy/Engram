import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { strToU8, zipSync } from 'fflate';
import { prepareDatabaseImports, importPreparedDatabases } from '@/data/DatabaseImport';
import { createDatabaseJsonExport, createDatabasesZipExport } from '@/data/DatabaseExport';
import { exportStoredChatData, getDbForChat, importStoredChatData, tryGetDbForChat } from '@/data/db';
import { syncService } from '@/data/sync/SyncService';
import { useMemoryStore } from '@/state/memoryStore';

let sequence = 0;
let id: string;
function dump(chatId = id) {
    return {
        events: [{
            id: 'event', summary: '中文记忆\n完整内容', timestamp: 5, level: 0, significance_score: 0.5,
            is_archived: true, is_embedded: true, is_locked: true, embedding: [0.1, -0.2],
            source_range: { start_index: 1, end_index: 10 },
            structured_kv: { event: '测试', time_anchor: '今天', role: ['角色'], location: ['家'], logic: [], causality: '' },
            future_field: { retained: true },
        }],
        entities: [{ id: 'entity', name: '角色', type: 'char', aliases: ['别名'], description: '资料', profile: { relation: '朋友' }, last_updated_at: 6, embedding: [0.3], is_locked: true }],
        meta: { chatId, scope_state: { chatId, last_summarized_floor: 10 }, lastModified: 123, syncRevision: 'old', _sync: { lastSyncedAt: 456 }, custom: '保留' },
    };
}
function jsonFile(data: unknown, name = 'backup.json') {return new File([JSON.stringify(data)], name, { type: 'application/json' });}

beforeEach(() => {
    id = `db-import-${++sequence}`;
    vi.spyOn(syncService, 'scheduleUpload').mockImplementation(() => {});
});
afterEach(async () => {
    for (const name of await Dexie.getDatabaseNames()) {
        if (name.startsWith('Engram_db-import-')) {
            tryGetDbForChat(name.slice('Engram_'.length))?.close();
            await Dexie.delete(name);
        }
    }
    vi.restoreAllMocks();
});

describe('单库及批量数据库文件导入', () => {
    it('预览不写数据库，确认后完整恢复 JSON 并可重新导出，且不触发自动上传', async () => {
        const original = dump();
        const preview = await prepareDatabaseImports([jsonFile(original)]);
        expect(preview.errors).toEqual([]);
        expect(await Dexie.exists(`Engram_${id}`)).toBe(false);
        const result = await importPreparedDatabases(preview.entries);
        expect(result).toEqual({ imported: [{ fileName: 'backup.json', chatId: id }], errors: [] });
        const restored = await exportStoredChatData(id);
        expect(restored.events).toEqual(original.events);
        expect(restored.entities).toEqual(original.entities);
        expect(restored.meta.scope_state).toEqual(original.meta.scope_state);
        expect(restored.meta.custom).toBe('保留');
        expect(restored.meta._sync).toBeUndefined();
        expect(restored.meta.syncRevision).not.toBe('old');
        const file = await createDatabaseJsonExport(id);
        expect(JSON.parse(await file.blob.text())).toEqual(restored);
        expect(syncService.scheduleUpload).not.toHaveBeenCalled();
    });

    it('重复导入和并发同名导入另存副本，重绑元数据且保留已有数据', async () => {
        const existing = getDbForChat(id);
        await existing.events.put({ ...dump().events[0], summary: '原库内容' });
        const before = await exportStoredChatData(id);
        const results = await Promise.all([importStoredChatData(dump(), id), importStoredChatData(dump(), id)]);
        expect(new Set(results).size).toBe(2);
        expect(results.every(chatId => chatId.startsWith(`${id}__import_`))).toBe(true);
        expect(await exportStoredChatData(id)).toEqual(before);
        expect(existing.isOpen()).toBe(true);
        for (const chatId of results) {
            const restored = await exportStoredChatData(chatId);
            expect(restored.meta.chatId).toBe(chatId);
            expect(restored.meta.scope_state.chatId).toBe(chatId);
            expect(restored.events).toEqual(dump().events);
        }
    });

    it('上一轮导出的 ZIP 可以批量导入，逐库保留内容并报告进度', async () => {
        await importStoredChatData(dump(), id);
        await importStoredChatData(dump(`${id}-second`), `${id}-second`);
        const exported = await createDatabasesZipExport([id, `${id}-second`]);
        const preview = await prepareDatabaseImports([new File([exported.blob], exported.fileName)]);
        expect(preview.entries).toHaveLength(2);
        expect(preview.errors).toEqual([]);
        const progress = vi.fn();
        const result = await importPreparedDatabases(preview.entries, progress);
        expect(result.imported).toHaveLength(2);
        expect(result.errors).toEqual([]);
        expect(progress.mock.calls).toEqual([[1, 2], [2, 2]]);
        for (const imported of result.imported) {expect((await exportStoredChatData(imported.chatId)).events).toEqual(dump().events);}
    });

    it('批量可混选 JSON 和 ZIP；坏文件独立报错，预览期间不写入', async () => {
        const zip = zipSync({ 'valid.json': strToU8(JSON.stringify(dump(`${id}-zip`))), 'bad.json': strToU8('{bad'), 'note.txt': strToU8('说明') });
        const preview = await prepareDatabaseImports([jsonFile(dump()), new File([zip], 'batch.zip'), new File(['broken'], 'bad.json')]);
        expect(preview.entries).toHaveLength(2);
        expect(preview.errors.map(error => error.fileName)).toEqual(['batch.zip/bad.json', 'bad.json']);
        expect(await Dexie.exists(`Engram_${id}`)).toBe(false);
        const result = await importPreparedDatabases(preview.entries);
        expect(result.imported).toHaveLength(2);
    });

    it('兼容 BOM、旧元数据标识、缺失元数据及旧字符串地点', async () => {
        const legacy: any = dump();
        delete legacy.meta.chatId;
        legacy.events[0].structured_kv.location = '旧地点';
        const preview = await prepareDatabaseImports([new File(['\uFEFF' + JSON.stringify(legacy)], 'legacy.json')]);
        expect(preview.entries[0].sourceChatId).toBe(id);
        expect(preview.entries[0].data.events[0].structured_kv.location).toEqual(['旧地点']);
        const missingMeta = await prepareDatabaseImports([jsonFile({ events: [], entities: [] }, `${id}-empty.json`)]);
        const result = await importPreparedDatabases(missingMeta.entries);
        expect(result.imported[0].chatId).toBe(`${id}-empty`);
        expect((await exportStoredChatData(`${id}-empty`)).events).toEqual([]);
    });

    it('拒绝错误数组、重复 ID、非数值向量及矛盾的聊天标识', async () => {
        const duplicate = dump(); duplicate.events.push(duplicate.events[0]);
        const invalidVector: any = dump(); invalidVector.events[0].embedding = ['bad'];
        const conflict = dump(); conflict.meta.scope_state.chatId = 'other';
        const preview = await prepareDatabaseImports([jsonFile({ events: {}, entities: [] }), jsonFile(duplicate), jsonFile(invalidVector), jsonFile(conflict)]);
        expect(preview.entries).toEqual([]);
        expect(preview.errors).toHaveLength(4);
        expect(await Dexie.exists(`Engram_${id}`)).toBe(false);
    });

    it('事务失败撤销整个新库，批次中其他库仍可完成', async () => {
        const invalid = dump(); invalid.events.push(invalid.events[0]);
        const result = await importPreparedDatabases([
            { fileName: 'invalid.json', sourceChatId: id, data: invalid as any },
            { fileName: 'valid.json', sourceChatId: `${id}-valid`, data: dump(`${id}-valid`) as any },
        ]);
        expect(result.errors).toHaveLength(1);
        expect(result.imported).toEqual([{ fileName: 'valid.json', chatId: `${id}-valid` }]);
        expect(await Dexie.exists(`Engram_${id}`)).toBe(false);
    });

    it('导入后的库可执行原有穿梭合并，源库内容与索引保持不变', async () => {
        await importStoredChatData(dump(), id);
        const currentId = `${id}-current`;
        (window.SillyTavern.getContext as any).mockReturnValue({ chatId: currentId, chat: [], characters: [] });
        const source = new Dexie(`Engram_${id}`);
        await source.open();
        const indexes = source.table('events').schema.indexes.map(index => index.name);
        const before = await exportStoredChatData(id);
        source.close();
        expect(await useMemoryStore.getState().importDatabase(`Engram_${id}`)).toEqual({ events: 1, entities: 1 });
        const imported = (await exportStoredChatData(currentId)).events;
        expect(imported.map(({ source, ...event }) => event)).toEqual(before.events.map(({ source, ...event }) => event));
        expect(imported.every(event => event.source?.kind === 'import')).toBe(true);
        expect(await exportStoredChatData(id)).toEqual(before);
        await source.open();
        expect(source.table('events').schema.indexes.map(index => index.name)).toEqual(indexes);
        source.close();
    });
});
