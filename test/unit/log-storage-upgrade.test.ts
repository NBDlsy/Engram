import Dexie from 'dexie';
import { expect, it } from 'vitest';

it('独立日志库增加回执表时保留旧版模型、召回日志', async () => {
    const legacy = new Dexie('EngramLogs');
    legacy.version(1).stores({ recall: '++key, &id', model: '++key, &id' });
    await legacy.table('recall').put({ id: 'old-recall', value: { id: 'old-recall' } });
    await legacy.table('model').put({ id: 'old-model', value: { id: 'old-model' } });
    legacy.close();
    const { PersistentLogStore } = await import('@/core/logger/PersistentLogStore');
    const store = new PersistentLogStore<{ id: string }>('receipt', 100);
    await store.save({ id: 'new-receipt' });
    const updated = new Dexie('EngramLogs', { autoOpen: false });
    await updated.open();
    expect(updated.verno).toBe(3);
    expect((await updated.table('recall').toArray())[0].value.id).toBe('old-recall');
    expect((await updated.table('model').toArray())[0].value.id).toBe('old-model');
    expect((await updated.table('receipt').toArray())[0].value.id).toBe('new-receipt');
    updated.close();
});
