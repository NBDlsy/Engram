import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRAIN_RECALL_CONFIG } from '@/config/types/defaults';
import { PersistentLogStore, LOG_DATABASE_NAME } from '@/core/logger/PersistentLogStore';
import { ScopedBrainRecallCache, type StoredBrainState } from '@/modules/rag/retrieval/ScopedBrainRecallCache';
import type { EntityNode, EventNode } from '@/data/types/graph';
import { deleteDatabase, getDbForChat } from '@/data/db';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';

const db = new Dexie(LOG_DATABASE_NAME);
db.version(1).stores({ recall: '++key, &id', model: '++key, &id' });
db.version(2).stores({ receipt: '++key, &id' });
db.version(3).stores({ brain: '++key, &id' });
let context: any;
const stores: PersistentLogStore<StoredBrainState>[] = [];
const event = (id: string, summary = id): EventNode => ({ id, summary, structured_kv: {} as any, source_range: { start_index: 0, end_index: 0 },
    is_archived: true, is_embedded: false, level: 0, significance_score: 0.5, timestamp: 1 });
const entity = (id: string): EntityNode => ({ id, name: 'Alice', type: 'char' as any, aliases: [], profile: { identity: '人物' },
    description: 'Alice', is_archived: false, last_updated_at: 1 });
const config = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true, workingLimit: 4, shortTermLimit: 10 };
function store() {const value = new PersistentLogStore<StoredBrainState>('brain', 100); stores.push(value); return value;}
async function settle() {for (let round = 0; round < 3; round++) {await Promise.all(stores.map(value => value.flush()));}}
async function process(cache: ScopedBrainRecallCache, events: EventNode[], entities: EntityNode[] = []) {
    await cache.prepare(context.chatId, { events, entities });
    cache.setConfig(config);
    cache.nextRound();
    cache.process([...events.map(node => ({ id: node.id, label: node.summary, category: 'event' as const, embeddingScore: 0.8, embeddingVector: [1, 2, 3] })),
        ...entities.map(node => ({ id: node.id, label: node.name, category: 'entity' as const, embeddingScore: 0.8 }))]);
    await cache.persist(context.chatId);
}
beforeEach(async () => {
    await db.table('brain').clear();
    stores.length = 0;
    context = { chatId: 'brain-A', chat: [{ name: 'User', is_user: true, mes: '第一轮问题' }] };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
});
afterEach(async () => {await settle(); vi.restoreAllMocks();});

describe('类脑状态隔离与恢复', () => {
    it('相同 ID 在两个聊天中独立竞争，切回及重新加载保留原来的轮次和命中计数', async () => {
        const cache = new ScopedBrainRecallCache(store());
        const a = event('shared', 'A 的记忆');
        await process(cache, [a]);
        await process(cache, [a]);
        const expected = cache.getShortTermSnapshot();
        context.chatId = 'brain-B';
        expect(cache.getCurrentRound()).toBe(0);
        expect(cache.getShortTermSnapshot()).toEqual([]);
        const b = event('shared', 'B 的记忆');
        await process(cache, [b]);
        expect(cache.getShortTermSnapshot()[0]).toMatchObject({ label: 'B 的记忆', recallCount: 1 });
        context.chatId = 'brain-A';
        expect(cache.getCurrentRound()).toBe(2);
        expect(cache.getShortTermSnapshot()).toEqual(expected);
        const restored = new ScopedBrainRecallCache(store());
        await restored.prepare(context.chatId, { events: [a], entities: [] });
        expect(restored.getCurrentRound()).toBe(2);
        expect(restored.getShortTermSnapshot()).toEqual(expected.map(slot => ({ ...slot, embeddingVector: undefined })));
        expect((await db.table('brain').toArray()).map(row => row.value.id).sort()).toEqual(['brain-A', 'brain-B']);
    });
    it('追加消息不重置已有计数，编辑、删除或换回复会重置已处理消息的状态', async () => {
        const cache = new ScopedBrainRecallCache(store()), node = event('event');
        await process(cache, [node]);
        context.chat.push({ name: 'Character', is_user: false, mes: '原回复' }, { name: 'User', is_user: true, mes: '下一轮' });
        await process(cache, [node]);
        expect(cache.getCurrentRound()).toBe(2);
        expect(cache.getShortTermSnapshot()[0].recallCount).toBe(2);
        context.chat[1].mes = '换了一条回复';
        const restored = new ScopedBrainRecallCache(store());
        await restored.prepare(context.chatId, { events: [node], entities: [] });
        expect(restored.getCurrentRound()).toBe(0);
        expect(restored.getShortTermSnapshot()).toEqual([]);
        await process(restored, [node]);
        context.chat.splice(0, 1);
        await restored.prepare(context.chatId, { events: [node], entities: [] });
        expect(restored.getCurrentRound()).toBe(0);
        expect((await db.table('brain').toArray())[0].value.slots).toEqual([]);
    });
    it('修改、归档和删除只移除对应记忆的旧强化，不影响其他槽位', async () => {
        const cache = new ScopedBrainRecallCache(store()), a = event('a'), b = event('b'), person = entity('alice');
        await process(cache, [a, b], [person]);
        const changed = { ...a, summary: '修改了摘要' };
        const archived = { ...person, is_archived: true };
        const restored = new ScopedBrainRecallCache(store());
        await restored.prepare(context.chatId, { events: [changed, b], entities: [archived] });
        expect(restored.getCurrentRound()).toBe(1);
        expect(restored.getShortTermSnapshot().map(slot => slot.id)).toEqual(['b']);
        await restored.prepare(context.chatId, { events: [changed], entities: [] });
        expect(restored.getShortTermSnapshot()).toEqual([]);
    });
    it('重建向量不影响状态保存，保存不会改变聊天库同步版本', async () => {
        const chatDb = getDbForChat(context.chatId), node = event('event');
        await chatDb.events.put(node);
        const revision = (await chatDb.meta.get('syncRevision'))?.value;
        const cache = new ScopedBrainRecallCache(store());
        await process(cache, [node]);
        const saved = (await db.table('brain').toArray())[0].value;
        expect(saved.slots[0].embeddingVector).toBeUndefined();
        expect((await chatDb.meta.get('syncRevision'))?.value).toBe(revision);
        const restored = new ScopedBrainRecallCache(store());
        await restored.prepare(context.chatId, { events: [{ ...node, embedding: [4, 5], is_embedded: true }], entities: [] });
        expect(restored.getShortTermSnapshot()[0].recallCount).toBe(1);
    });
    it('实际数据库的增量修改和删除会清除旧槽位，保留其他记忆的强化', async () => {
        const chatDb = getDbForChat(context.chatId), a = event('a'), b = event('b'), person = entity('alice');
        await chatDb.events.bulkPut([a, b]); await chatDb.entities.put(person);
        const cache = new ScopedBrainRecallCache(store());
        const first = (await recallCorpusCache.read(chatDb)).corpus;
        await cache.prepare(context.chatId, first);
        cache.setConfig(config); cache.nextRound();
        cache.process([{ id: 'a', embeddingScore: 0.8 }, { id: 'b', embeddingScore: 0.8 },
            { id: 'alice', category: 'entity', embeddingScore: 0.8 }]);
        await cache.persist(context.chatId);
        await chatDb.entities.put({ ...person, profile: { identity: '编辑后的身份' } });
        await chatDb.events.delete('a');
        await cache.prepare(context.chatId, (await recallCorpusCache.read(chatDb)).corpus);
        expect(cache.getShortTermSnapshot().map(slot => slot.id)).toEqual(['b']);
        expect(cache.getShortTermSnapshot()[0].recallCount).toBe(1);
        const restored = new ScopedBrainRecallCache(store());
        await restored.prepare(context.chatId, (await recallCorpusCache.read(chatDb)).corpus);
        expect(restored.getShortTermSnapshot().map(slot => slot.id)).toEqual(['b']);
    });
    it('恢复前删除槽位不会复活，其余状态正常恢复', async () => {
        const seed = new ScopedBrainRecallCache(store()), a = event('a'), b = event('b');
        await process(seed, [a, b]);
        const restored = new ScopedBrainRecallCache(store());
        restored.forget('a');
        await restored.prepare(context.chatId, { events: [a, b], entities: [] });
        expect(restored.getShortTermSnapshot().map(slot => slot.id)).toEqual(['b']);
        expect((await db.table('brain').toArray())[0].value.slots.map((slot: any) => slot.id)).toEqual(['b']);
    });
    it('恢复途中切换聊天不会应用到新聊天，也不会推进任何轮次', async () => {
        const seed = new ScopedBrainRecallCache(store()), node = event('shared');
        await process(seed, [node]);
        const saved = (await db.table('brain').toArray())[0].value;
        const persistence = store();
        let release!: () => void;
        const gate = new Promise<void>(resolve => {release = resolve;});
        vi.spyOn(persistence, 'get').mockImplementation(async () => {await gate; return saved;});
        const restored = new ScopedBrainRecallCache(persistence);
        const pending = restored.prepare(context.chatId, { events: [node], entities: [] });
        context.chatId = 'brain-B';
        release();
        await expect(pending).rejects.toThrow('UserCancelled');
        expect(restored.getCurrentRound()).toBe(0);
        expect(restored.getShortTermSnapshot()).toEqual([]);
    });
    it('删除聊天会清除对应持久化状态，恢复中的旧读取不能复活它', async () => {
        const seed = new ScopedBrainRecallCache(store()), node = event('shared');
        await process(seed, [node]);
        const saved = (await db.table('brain').toArray())[0].value;
        const persistence = store();
        let release!: () => void;
        const gate = new Promise<void>(resolve => {release = resolve;});
        vi.spyOn(persistence, 'get').mockImplementation(async () => {await gate; return saved;});
        const restored = new ScopedBrainRecallCache(persistence);
        const pending = restored.prepare(context.chatId, { events: [node], entities: [] });
        await restored.removeChat(context.chatId);
        release();
        await expect(pending).rejects.toThrow('UserCancelled');
        expect(await db.table('brain').count()).toBe(0);
        expect(restored.getShortTermSnapshot()).toEqual([]);
        await process(seed, [node]);
        const chatDb = getDbForChat(context.chatId);
        await chatDb.events.put(node);
        await deleteDatabase(context.chatId);
        expect(await db.table('brain').count()).toBe(0);
    });
    it('超过内存缓存数量后按聊天重新加载，不混入其他聊天', async () => {
        const cache = new ScopedBrainRecallCache(store());
        for (const id of ['A', 'B', 'C', 'D']) {context.chatId = id; await process(cache, [event('shared', id)]);}
        context.chatId = 'A';
        await cache.prepare('A', { events: [event('shared', 'A')], entities: [] });
        expect(cache.getCurrentRound()).toBe(1);
        expect(cache.getShortTermSnapshot()[0].label).toBe('A');
    });
    it('损坏或归属错误的持久化记录不会参与竞争，存储失败保持内存召回', async () => {
        const cache = new ScopedBrainRecallCache(store()), node = event('event');
        await process(cache, [node]);
        const row = (await db.table('brain').toArray())[0];
        await db.table('brain').put({ ...row, value: { ...row.value, id: 'other-chat' } });
        const restored = new ScopedBrainRecallCache(store());
        await restored.prepare(context.chatId, { events: [node], entities: [] });
        expect(restored.getShortTermSnapshot()).toEqual([]);
        restored.setConfig(config); restored.nextRound(); restored.process([{ id: node.id, embeddingScore: 0.8 }]);
        vi.spyOn(Dexie.prototype, 'transaction').mockRejectedValueOnce(new Error('quota'));
        await restored.persist(context.chatId);
        expect(restored.getShortTermSnapshot()[0].id).toBe(node.id);
    });
});
