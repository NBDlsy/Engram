/**
 * ModelLogger - 模型调用日志
 *
 * 记录所有 LLM 调用的发送和接收信息
 * 在当前浏览器保留最新 30 次调用，发送和接收作为一组持久化
 */

import { LOG_HISTORY_LIMIT, PersistentLogStore } from './PersistentLogStore';

/**
 * V1.5.2: 合法的调用类型。视图与存储共用同一份，避免再次出现「存了表外的 type」。
 */
export const MODEL_LOG_TYPES = [
    'summarize', 'trim', 'vectorize', 'query', 'entity_extraction', 'other'
] as const;

/**
 * 把任意 type 收敛为合法值。
 * 'trimming' 是既有 bug（EventTrimmer 一直传错），这里做同义映射而不是直接丢到 other，
 * 免得既有的精简日志在视图里全部显示成「其他」。
 */
export function normalizeLogType(type: unknown): ModelLogEntry['type'] {
    if (typeof type !== 'string') {return 'other';}
    if ((MODEL_LOG_TYPES as readonly string[]).includes(type)) {
        return type as ModelLogEntry['type'];
    }
    // 同义 / 历史遗留值
    const aliases: Record<string, ModelLogEntry['type']> = {
        generation: 'other',
        summarize: 'summarize',
        trimming: 'trim',
    };
    return aliases[type] ?? 'other';
}

/** 模型日志条目 */
export interface ModelLogEntry {
    /** 唯一 ID */
    id: string;
    /** 时间戳 */
    timestamp: number;
    /** 调用类型 */
    type: 'summarize' | 'trim' | 'vectorize' | 'query' | 'entity_extraction' | 'other';
    /** 方向：发送/接收 */
    direction: 'sent' | 'received';

    // 发送信息
    /** 系统提示词 */
    systemPrompt?: string;
    /** 用户提示词 */
    userPrompt?: string;
    /** 发送的 token 数（估算） */
    tokensSent?: number;

    // 接收信息
    /** 响应内容 */
    response?: string;
    /** 接收的 token 数（估算） */
    tokensReceived?: number;

    // 状态
    /** 状态 */
    status: 'pending' | 'success' | 'error' | 'cancelled';
    /** 错误信息 */
    error?: string;
    /** 耗时 (ms) */
    duration?: number;

    // 元数据
    /** 模型名称 */
    model?: string;
    /** 角色名称 */
    character?: string;
    /** 楼层范围（如适用） */
    floorRange?: [number, number];
}

export interface StoredModelLog {
    id: string;
    sent: ModelLogEntry;
    received?: ModelLogEntry;
}

/**
 * ModelLogger 类
 * 管理模型调用日志
 */
export class ModelLoggerClass {
    private entries: ModelLogEntry[] = [];
    private listeners = new Set<() => void>();
    private clearVersion = 0;

    constructor(private readonly storage = new PersistentLogStore<StoredModelLog>('model')) {
        const version = this.clearVersion;
        void this.storage.load(isStoredModelLog).then(saved => {
            if (version !== this.clearVersion) {return;}
            const current = this.getPaired();
            const currentIds = new Set(current.map(pair => pair.sent.id));
            const restored = saved.filter(pair => !currentIds.has(pair.id)).map(pair => {
                const sent = { ...pair.sent, type: normalizeLogType(pair.sent.type) };
                const received = pair.received
                    ? { ...pair.received, type: normalizeLogType(pair.received.type) }
                    : undefined;
                if (received) {
                    sent.status = received.status;
                    sent.duration = received.duration ?? sent.duration;
                } else if (sent.status === 'pending') {
                    // 刷新后的页面无法继续接收旧请求，不能一直显示等待响应。
                    sent.status = 'cancelled';
                    sent.error = '页面已刷新，未保存调用结果';
                }
                return { id: sent.id, sent, received };
            });
            const pairs = [...current, ...restored].slice(0, LOG_HISTORY_LIMIT);
            this.entries = pairs.flatMap(pair => pair.received ? [pair.received, pair.sent] : [pair.sent]);
            // 仅更新仍被保留的旧请求，避免把已淘汰记录重新写回。
            for (const pair of restored) {
                if (pairs.includes(pair) && pair.sent.status === 'cancelled'
                    && saved.find(item => item.id === pair.id)?.sent.status === 'pending') {
                    void this.storage.save(pair);
                }
            }
            this.notifyListeners();
        });
    }

    /**
     * 创建新的日志条目（发送阶段）
     *
     * V1.5.2: type 在此统一归一。此前调用方传了契约外的值
     * （EventTrimmer 传 'trimming'、LlmRequest 默认 'generation'），
     * 而 ModelLog 视图用 TYPE_LABELS[type].color 取样式，
     * 拿到 undefined 就抛 "Cannot read properties of undefined (reading 'color')"，
     * 表现为「打开模型日志 → 组件加载失败」。
     */
    logSend(data: {
        type: ModelLogEntry['type'];
        systemPrompt?: string;
        userPrompt?: string;
        tokensSent?: number;
        model?: string;
        character?: string;
        floorRange?: [number, number];
    }): string {
        const id = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

        const entry: ModelLogEntry = {
            character: data.character,
            direction: 'sent',
            floorRange: data.floorRange,
            id,
            model: data.model,
            status: 'pending',
            systemPrompt: data.systemPrompt,
            timestamp: Date.now(),
            tokensSent: data.tokensSent,
            type: normalizeLogType(data.type),
            userPrompt: data.userPrompt,
        };

        this.entries.unshift(entry);
        this.trimEntries();
        void this.storage.save({ id, sent: entry });
        this.notifyListeners();

        return id;
    }

    /**
     * 更新日志条目（接收阶段）
     */
    logReceive(id: string, data: {
        response?: string;
        tokensReceived?: number;
        status: 'success' | 'error' | 'cancelled';
        error?: string;
        duration?: number;
    }): void {
        const entry = this.entries.find(e => e.id === id);
        if (!entry) {return;}

        // 添加接收条目
        const receiveEntry: ModelLogEntry = {
            character: entry.character,
            direction: 'received',
            duration: data.duration,
            error: data.error,
            floorRange: entry.floorRange,
            id: `${id}_recv`,
            model: entry.model,
            response: data.response,
            status: data.status,
            timestamp: Date.now(),
            tokensReceived: data.tokensReceived,
            type: entry.type,
        };

        // 同一调用更新接收结果，避免重复接收记录；不改变发送顺序。
        const sent = { ...entry, status: data.status, duration: data.duration, error: data.error };
        this.entries = this.entries.filter(e => e.id !== receiveEntry.id)
            .map(e => e.id === id ? sent : e);
        const index = this.entries.findIndex(e => e.id === id);
        this.entries.splice(index, 0, receiveEntry);

        this.trimEntries();
        void this.storage.save({ id, sent, received: receiveEntry });
        this.notifyListeners();
    }

    /**
     * 快捷方法：记录完整的调用过程
     */
    async logCall<T>(
        data: {
            type: ModelLogEntry['type'];
            systemPrompt?: string;
            userPrompt?: string;
            tokensSent?: number;
            model?: string;
            character?: string;
            floorRange?: [number, number];
        },
        action: () => Promise<T>
    ): Promise<T> {
        const id = this.logSend(data);
        const startTime = Date.now();

        try {
            const result = await action();
            this.logReceive(id, {
                duration: Date.now() - startTime,
                response: typeof result === 'string' ? result : JSON.stringify(result),
                status: 'success',
            });
            return result;
        } catch (error) {
            this.logReceive(id, {
                status: 'error',
                error: error instanceof Error ? error.message : String(error),
                duration: Date.now() - startTime,
            });
            throw error;
        }
    }

    /**
     * 获取所有日志
     */
    getAll(): ModelLogEntry[] {
        return [...this.entries];
    }

    /**
     * 获取配对的日志（发送+接收）
     */
    getPaired(): { sent: ModelLogEntry; received?: ModelLogEntry }[] {
        const result: { sent: ModelLogEntry; received?: ModelLogEntry }[] = [];
        const sentEntries = this.entries.filter(e => e.direction === 'sent');

        for (const sent of sentEntries) {
            const received = this.entries.find(
                e => e.id === `${sent.id}_recv` && e.direction === 'received'
            );
            result.push({ received, sent });
        }

        return result;
    }

    /**
     * 清除所有日志
     */
    clear(): void {
        this.clearVersion++;
        this.entries = [];
        void this.storage.clear();
        this.notifyListeners();
    }

    /**
     * 订阅日志变化
     */
    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        listener();
        return () => this.listeners.delete(listener);
    }

    /**
     * 获取日志数量
     */
    getCount(): number {
        return this.entries.filter(e => e.direction === 'sent').length;
    }

    /**
     * 裁剪条目
     */
    private trimEntries(): void {
        const retained = new Set(this.entries.filter(entry => entry.direction === 'sent')
            .slice(0, LOG_HISTORY_LIMIT).flatMap(entry => [entry.id, `${entry.id}_recv`]));
        this.entries = this.entries.filter(entry => retained.has(entry.id));
    }

    /**
     * 通知监听器
     */
    private notifyListeners(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

function isStoredModelLog(value: unknown): value is StoredModelLog {
    if (!value || typeof value !== 'object') {return false;}
    const pair = value as StoredModelLog;
    const validEntry = (entry: ModelLogEntry | undefined, direction: ModelLogEntry['direction']) =>
        !!entry && typeof entry.id === 'string' && Number.isFinite(entry.timestamp)
        && entry.direction === direction
        && ['pending', 'success', 'error', 'cancelled'].includes(entry.status)
        && [entry.systemPrompt, entry.userPrompt, entry.response, entry.error]
            .every(text => text === undefined || typeof text === 'string');
    return typeof pair.id === 'string' && validEntry(pair.sent, 'sent') && pair.sent.id === pair.id
        && (pair.received === undefined || (validEntry(pair.received, 'received')
            && pair.received.id === `${pair.id}_recv`));
}

/** 单例实例 */
export const ModelLogger = new ModelLoggerClass();

