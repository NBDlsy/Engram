import Dexie, { type Table } from 'dexie';
import { Logger } from '@/core/logger';

export const LOG_HISTORY_LIMIT = 30;
// 不使用聊天库的 Engram_ 前缀，日志不参与记忆导入导出、同步或角色清理。
export const LOG_DATABASE_NAME = 'EngramLogs';

interface LogRow<T> {
    key?: number;
    id: string;
    value: T;
}

let database: Dexie | undefined;

function getDatabase(): Dexie {
    if (!database) {
        database = new Dexie(LOG_DATABASE_NAME);
        database.version(1).stores({
            recall: '++key, &id',
            model: '++key, &id',
        });
    }
    return database;
}

/** 两类日志各自串行保存；更新接收结果不改变调用的创建顺序。 */
export class PersistentLogStore<T extends { id: string }> {
    private queue: Promise<void> = Promise.resolve();
    private warningReported = false;

    constructor(private readonly name: 'recall' | 'model') {}

    load(validate: (value: unknown) => value is T): Promise<T[]> {
        return this.enqueue(async () => {
            const rows = await this.table().orderBy('key').reverse().limit(LOG_HISTORY_LIMIT).toArray();
            return rows.map(row => row.value).filter(validate);
        }, []);
    }

    save(value: T): Promise<void> {
        // 在排队时取快照，后续修改或清空不影响已排队的记录。
        let snapshot: T;
        try {
            snapshot = structuredClone(value);
        } catch (error) {
            this.reportError(error);
            return Promise.resolve();
        }
        return this.enqueue(async () => {
            const table = this.table();
            await getDatabase().transaction('rw', table, async () => {
                const existing = await table.where('id').equals(snapshot.id).first();
                await table.put({ key: existing?.key, id: snapshot.id, value: snapshot });
                const excess = await table.count() - LOG_HISTORY_LIMIT;
                if (excess > 0) {
                    await table.orderBy('key').limit(excess).delete();
                }
            });
        }, undefined);
    }

    clear(): Promise<void> {
        return this.enqueue(() => this.table().clear(), undefined);
    }

    /** 等待当前排队的存储操作完成。 */
    flush(): Promise<void> {
        return this.queue;
    }

    private table(): Table<LogRow<T>, number> {
        return getDatabase().table(this.name);
    }

    private enqueue<R>(action: () => Promise<R>, fallback: R): Promise<R> {
        const result = this.queue.then(async () => {
            try {
                const value = await action();
                this.warningReported = false;
                return value;
            } catch (error) {
                this.reportError(error);
                return fallback;
            }
        });
        this.queue = result.then(() => undefined);
        return result;
    }

    private reportError(error: unknown): void {
        if (this.warningReported) {return;}
        this.warningReported = true;
        Logger.warn('LogStorage', `${this.name === 'recall' ? '召回' : '模型'}日志存储失败，本页仍可查看日志`, error);
    }
}
