import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@/core/logger';
import { ModelLoggerClass, type StoredModelLog } from '@/core/logger/ModelLogger';
import { RecallLogServiceClass } from '@/core/logger/RecallLogger';
import { LOG_DATABASE_NAME, PersistentLogStore } from '@/core/logger/PersistentLogStore';
import type { RecallLogEntry } from '@/ui/views/dev-log/types';

const db = new Dexie(LOG_DATABASE_NAME);
db.version(1).stores({ recall: '++key, &id', model: '++key, &id' });
db.version(2).stores({ receipt: '++key, &id' });
db.version(3).stores({ brain: '++key, &id' });
const stores: PersistentLogStore<any>[] = [];

function makeStore<T extends { id: string }>(name: 'recall' | 'model'): PersistentLogStore<T> {
    const store = new PersistentLogStore<T>(name);
    stores.push(store);
    return store;
}

async function settle(): Promise<void> {
    // 初次读取结束时，恢复未完成请求可能继续排队保存取消状态。
    for (let round = 0; round < 3; round++) {
        await Promise.all(stores.map(store => store.flush()));
    }
}

function recallData(query: string): Omit<RecallLogEntry, 'id' | 'timestamp'> {
    return {
        query, mode: 'keyword',
        results: [{ eventId: query, summary: `详情 ${query}`, category: '约定',
            embeddingScore: 0, keywordScore: 0.8, isTopK: true, isReranked: false }],
        recalledEntities: [{ id: 'entity', name: '人物', profile: '完整实体资料' }],
        stats: { totalCandidates: 1, topKCount: 1, rerankCount: 0, latencyMs: 10 },
    };
}

function savedRecall(id: string): RecallLogEntry {
    return { id, timestamp: 1, ...recallData(id) };
}

function savedModel(id: string): StoredModelLog {
    return { id, sent: { id, timestamp: 1, direction: 'sent', type: 'query',
        status: 'pending', systemPrompt: '系统', userPrompt: '问题' } };
}

beforeEach(async () => {
    await db.transaction('rw', db.table('recall'), db.table('model'), async () => {
        await db.table('recall').clear();
        await db.table('model').clear();
    });
    stores.length = 0;
});

afterEach(async () => {
    await settle();
    vi.restoreAllMocks();
});

describe('浏览器日志持久化', () => {
    it('召回日志只保留最新 30 条，重新加载服务后详情完整且顺序正确', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(1000);
        const store = makeStore<RecallLogEntry>('recall');
        const logger = new RecallLogServiceClass(store);
        for (let index = 0; index < 35; index++) {logger.log(recallData(`query-${index}`));}
        await settle();
        expect(logger.getLogs()).toHaveLength(30);
        expect(await db.table('recall').count()).toBe(30);
        const restored = new RecallLogServiceClass(makeStore<RecallLogEntry>('recall'));
        const listener = vi.fn();
        restored.subscribe(listener);
        await settle();
        expect(restored.getLogs()).toEqual(logger.getLogs());
        expect(restored.getLogs().map(entry => entry.query)).toEqual(
            Array.from({ length: 30 }, (_, index) => `query-${34 - index}`));
        expect(listener).toHaveBeenLastCalledWith(logger.getLogs());
    });

    it('模型保留最新 30 次调用，发送与接收不拆散，晚到的旧响应不重新占位', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(1000);
        const logger = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        const ids: string[] = [];
        for (let index = 0; index < 35; index++) {
            const id = logger.logSend({ type: 'query', userPrompt: `prompt-${index}` });
            ids.push(id);
            logger.logReceive(id, { response: `response-${index}`, status: 'success', duration: index });
        }
        logger.logReceive(ids[0], { status: 'success', response: '旧响应' });
        // 最老的保留调用后完成，不应变成最新调用。
        logger.logReceive(ids[5], { status: 'success', response: '更新响应', duration: 99 });
        await settle();
        const restored = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        await settle();
        expect(restored.getCount()).toBe(30);
        expect(restored.getAll()).toHaveLength(60);
        expect(await db.table('model').count()).toBe(30);
        expect(restored.getPaired()).toEqual(logger.getPaired());
        expect(restored.getPaired().map(pair => pair.sent.id)).toEqual(ids.slice(-30).reverse());
        expect(restored.getPaired().at(-1)?.received?.response).toBe('更新响应');
    });

    it('发送与接收原文完整保存，长提示词不受 localStorage 配额限制', async () => {
        const systemPrompt = 'x'.repeat(6 * 1024 * 1024);
        const logger = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        const id = logger.logSend({ type: 'query', systemPrompt, userPrompt: '用户原文', tokensSent: 160555 });
        logger.logReceive(id, { status: 'success', response: '<recall_decision>原始决策</recall_decision>' });
        await settle();
        const restored = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        await settle();
        expect(restored.getPaired()[0].sent.systemPrompt).toBe(systemPrompt);
        expect(restored.getPaired()[0].sent.tokensSent).toBe(160555);
        expect(restored.getPaired()[0].received?.response).toBe('<recall_decision>原始决策</recall_decision>');
    });

    it('刷新前没有结果的请求恢复为取消状态，保留发送内容，不伪造接收记录', async () => {
        const logger = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        const id = logger.logSend({ type: 'summarize', systemPrompt: '摘要指令' });
        await settle();
        const restored = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        await settle();
        const pair = restored.getPaired()[0];
        expect(pair.sent).toMatchObject({ id, status: 'cancelled', systemPrompt: '摘要指令' });
        expect(pair.sent.error).toContain('页面已刷新');
        expect(pair.received).toBeUndefined();
        expect((await db.table('model').where('id').equals(id).first()).value.sent.status).toBe('cancelled');
    });

    it.each(['recall', 'model'] as const)('清空 %s 只清这一类，重新加载后不会恢复', async name => {
        const recall = new RecallLogServiceClass(makeStore<RecallLogEntry>('recall'));
        const model = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        recall.log(recallData('保留的召回'));
        const id = model.logSend({ type: 'query' });
        model.logReceive(id, { status: 'success', response: '保留的模型响应' });
        await settle();
        (name === 'recall' ? recall : model).clear();
        await settle();
        const restoredRecall = new RecallLogServiceClass(makeStore<RecallLogEntry>('recall'));
        const restoredModel = new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        await settle();
        expect(restoredRecall.getLogs()).toHaveLength(name === 'recall' ? 0 : 1);
        expect(restoredModel.getPaired()).toHaveLength(name === 'model' ? 0 : 1);
    });

    it.each(['recall', 'model'] as const)('%s 恢复期间新增日志不会被旧记录覆盖', async name => {
        const store = makeStore<any>(name);
        const old = name === 'recall' ? savedRecall('old') : savedModel('old');
        await store.save(old);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        vi.spyOn(store, 'load').mockImplementation(async () => { await gate; return [old]; });
        const logger = name === 'recall' ? new RecallLogServiceClass(store) : new ModelLoggerClass(store);
        if (logger instanceof RecallLogServiceClass) {logger.log(recallData('new'));}
        else {
            const id = logger.logSend({ type: 'query', userPrompt: 'new' });
            logger.logReceive(id, { status: 'success', response: 'new-response' });
        }
        release();
        await settle();
        const ids = logger instanceof RecallLogServiceClass
            ? logger.getLogs().map(entry => entry.id)
            : logger.getPaired().map(pair => pair.sent.id);
        expect(ids).toHaveLength(2);
        expect(ids[1]).toBe('old');
        if (logger instanceof ModelLoggerClass) {
            expect(logger.getPaired()[0].received?.response).toBe('new-response');
            expect(logger.getPaired()[1].sent.status).toBe('cancelled');
        }
    });

    it.each(['recall', 'model'] as const)('%s 读取未完成时清空，旧日志不会复活，清空后新记录正常保留', async name => {
        const store = makeStore<any>(name);
        const old = name === 'recall' ? savedRecall('old') : savedModel('old');
        await store.save(old);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        vi.spyOn(store, 'load').mockImplementation(async () => { await gate; return [old]; });
        const logger = name === 'recall' ? new RecallLogServiceClass(store) : new ModelLoggerClass(store);
        logger.clear();
        if (logger instanceof RecallLogServiceClass) {logger.log(recallData('after-clear'));}
        else {logger.logSend({ type: 'query', userPrompt: 'after-clear' });}
        release();
        await settle();
        expect(await db.table(name).count()).toBe(1);
        const restored = name === 'recall'
            ? new RecallLogServiceClass(makeStore<RecallLogEntry>('recall'))
            : new ModelLoggerClass(makeStore<StoredModelLog>('model'));
        await settle();
        const ids = restored instanceof RecallLogServiceClass
            ? restored.getLogs().map(entry => entry.id)
            : restored.getPaired().map(pair => pair.sent.id);
        expect(ids).toHaveLength(1);
        expect(ids).not.toContain('old');
    });

    it('跳过无效记录，恢复历史模型类型，并在订阅时同步当前内容', async () => {
        const recallStore = makeStore<RecallLogEntry>('recall');
        const modelStore = makeStore<StoredModelLog>('model');
        const legacy = savedModel('legacy');
        legacy.sent.type = 'trimming' as any;
        await recallStore.save(savedRecall('valid'));
        await modelStore.save(legacy);
        await db.table('recall').put({ id: 'invalid', value: { id: 'invalid' } });
        await db.table('model').put({ id: 'invalid', value: { id: 'invalid', sent: null } });
        const recall = new RecallLogServiceClass(recallStore);
        const model = new ModelLoggerClass(modelStore);
        await settle();
        const recallListener = vi.fn();
        const modelListener = vi.fn();
        recall.subscribe(recallListener);
        model.subscribe(modelListener);
        expect(recall.getLogs().map(entry => entry.id)).toEqual(['valid']);
        expect(model.getPaired()[0].sent.type).toBe('trim');
        expect(model.getCount()).toBe(1);
        expect(recallListener).toHaveBeenCalledWith(recall.getLogs());
        expect(modelListener).toHaveBeenCalledOnce();
    });

    it('存储写入失败不打断模型流程，后续写入仍能恢复', async () => {
        const store = makeStore<StoredModelLog>('model');
        const logger = new ModelLoggerClass(store);
        await settle();
        const failure = vi.spyOn(Dexie.prototype, 'transaction')
            .mockRejectedValueOnce(new Error('QuotaExceededError'));
        const id = logger.logSend({ type: 'query', userPrompt: '原文' });
        await settle();
        expect(logger.getCount()).toBe(1);
        expect(await db.table('model').count()).toBe(0);
        expect(Logger.warn).toHaveBeenCalledWith('LogStorage', expect.any(String), expect.any(Error));
        failure.mockRestore();
        logger.logReceive(id, { status: 'success', response: '正常结果' });
        await settle();
        expect((await db.table('model').where('id').equals(id).first()).value.received.response).toBe('正常结果');
    });

    it('无法克隆的召回详情只留在内存，不阻塞后续正常记录', async () => {
        const logger = new RecallLogServiceClass(makeStore<RecallLogEntry>('recall'));
        logger.log({ ...recallData('bad'), recalledEntities: [{ callback() {} }] });
        logger.log(recallData('good'));
        await settle();
        expect(logger.getLogs()).toHaveLength(2);
        expect(await db.table('recall').count()).toBe(1);
        expect((await db.table('recall').toArray())[0].value.query).toBe('good');
    });

    it('连续写入、清空、再写入严格按调用顺序保存，且数据库不属于聊天库', async () => {
        const logger = new RecallLogServiceClass(makeStore<RecallLogEntry>('recall'));
        for (let index = 0; index < 40; index++) {logger.log(recallData(`old-${index}`));}
        logger.clear();
        logger.log(recallData('only-new'));
        await settle();
        expect((await db.table('recall').toArray()).map(row => row.value.query)).toEqual(['only-new']);
        expect(LOG_DATABASE_NAME.startsWith('Engram_')).toBe(false);
    });
});
