/**
 * RecallLogService - 召回日志服务
 *
 * 集中管理召回日志，供 DevLog 组件使用
 */

import type { RecallLogEntry } from '@/ui/views/dev-log/types';
import { Logger } from '@/core/logger';
import { LOG_HISTORY_LIMIT, PersistentLogStore } from './PersistentLogStore';

type RecallLogSubscriber = (logs: RecallLogEntry[]) => void;

export class RecallLogServiceClass {
    private logs: RecallLogEntry[] = [];
    private subscribers = new Set<RecallLogSubscriber>();
    private clearVersion = 0;

    constructor(private readonly storage = new PersistentLogStore<RecallLogEntry>('recall')) {
        const version = this.clearVersion;
        void this.storage.load(isRecallLogEntry).then(saved => {
            if (version !== this.clearVersion) {return;}
            // 恢复期间可能已触发新召回；本页记录优先，不能被旧日志覆盖。
            const currentIds = new Set(this.logs.map(entry => entry.id));
            this.logs = [...this.logs, ...saved.filter(entry => !currentIds.has(entry.id))]
                .slice(0, LOG_HISTORY_LIMIT);
            this.notifySubscribers();
        });
    }

    /**
     * 记录一次召回
     */
    log(entry: Omit<RecallLogEntry, 'id' | 'timestamp'>): void {
        const newEntry: RecallLogEntry = {
            id: `recall-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            timestamp: Date.now(),
            ...entry,
        };

        this.logs.unshift(newEntry);

        // 限制日志数量
        if (this.logs.length > LOG_HISTORY_LIMIT) {
            this.logs = this.logs.slice(0, LOG_HISTORY_LIMIT);
        }
        void this.storage.save(newEntry);

        Logger.debug('RecallLogService', '记录召回日志', {
            query: entry.query.slice(0, 50),
            resultCount: entry.results.length,
        });

        this.notifySubscribers();
    }

    /**
     * 获取所有日志
     */
    getLogs(): RecallLogEntry[] {
        return [...this.logs];
    }

    /**
     * 清空日志
     */
    clear(): void {
        this.clearVersion++;
        this.logs = [];
        void this.storage.clear();
        this.notifySubscribers();
    }

    /**
     * 订阅日志变更
     */
    subscribe(callback: RecallLogSubscriber): () => void {
        this.subscribers.add(callback);
        callback(this.getLogs());
        return () => this.subscribers.delete(callback);
    }

    /**
     * 通知订阅者
     */
    private notifySubscribers(): void {
        const logs = this.getLogs();
        this.subscribers.forEach(cb => cb(logs));
    }

    /**
     * 导出日志为 JSON 文件
     */
    exportLogs(): void {
        const { VERSION } = require('@/constants');
        const exportData = {
            exportedAt: Date.now(),
            logs: this.getLogs(),
            version: VERSION,
        };

        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `engram_debug_log_${new Date().toISOString().replaceAll(/[:.]/g, '-')}.json`;
        document.body.append(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
}

function isRecallLogEntry(value: unknown): value is RecallLogEntry {
    if (!value || typeof value !== 'object') {return false;}
    const entry = value as RecallLogEntry;
    return typeof entry.id === 'string' && Number.isFinite(entry.timestamp)
        && typeof entry.query === 'string'
        && ['embedding', 'hybrid', 'agentic', 'keyword'].includes(entry.mode)
        && Array.isArray(entry.results)
        && entry.results.every(result => result && typeof result.eventId === 'string'
            && typeof result.summary === 'string' && typeof result.category === 'string'
            && Number.isFinite(result.embeddingScore))
        && !!entry.stats && ['totalCandidates', 'topKCount', 'rerankCount', 'latencyMs']
            .every(field => Number.isFinite(entry.stats[field as keyof typeof entry.stats]));
}

export const RecallLogService = new RecallLogServiceClass();
