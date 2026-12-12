

export interface VectorConfig {
    /** 向量源 */
    source: VectorSource;
    /** API 端点（部分源需要） */
    apiUrl?: string;
    /** API Key（部分源需要） */
    apiKey?: string;
    /** 模型名称 */
    model?: string;
    /** 向量维度 */
    dimensions?: number;
    /** 自动添加 URL 后缀 (默认 true) */
    autoSuffix?: boolean;
    /** API 调用重试配置 */
    retryConfig?: {
        maxAttempts: number;
        retryDelay: number;
    };
}

export type VectorSource =
    | 'transformers'  // 本地 transformers
    | 'openai'        // OpenAI Embeddings API
    | 'ollama'        // Ollama
    | 'vllm'          // VLLM
    | 'cohere'        // Cohere
    | 'jina'          // Jina AI
    | 'voyage'        // Voyage AI
    | 'custom';       // 自定义 (OpenAI 兼容)

export interface RerankConfig {
    /** 是否启用 */
    enabled: boolean;
    /** API 端点 */
    url: string;
    /** API Key */
    apiKey: string;
    /** 模型名称 */
    model: string;
    /** 返回的结果数量 */
    topN: number;
    /** 混合评分权重 (0-1, 0=纯向量, 1=纯Rerank) */
    hybridAlpha: number;
    /** 自动添加 URL 后缀 (默认 true) */
    autoSuffix?: boolean;
    /** API 调用重试配置 */
    retryConfig?: {
        maxAttempts: number;
        retryDelay: number;
    };
}

export interface BrainRecallConfig {
    /** 是否启用 */
    enabled: boolean;

    // 容量配置
    /** 工作记忆容量 (当前轮使用的) */
    workingLimit: number;
    /** 短期记忆容量 (近几轮召回过的) */
    shortTermLimit: number;

    /**
     * P2 Fix: 工作记忆分配额（实体/事件分池）
     * - 避免实体候选把事件全部挤出 WorkingMemory
     * - 若不填写，则回退到 workingLimit（保持旧行为）
     */
    eventWorkingLimit?: number;
    entityWorkingLimit?: number;

    // 强化/衰减参数
    /** 再次召回的强化系数 */
    reinforceFactor: number;
    /** 每轮衰减速率 */
    decayRate: number;
    /** 淘汰阈值 (低于此值移出短期记忆) */
    evictionThreshold: number;

    // 上下文感知
    /** 上下文切换阈值 (当前分/首次分 < 此值触发 softReset) */
    contextSwitchThreshold: number;

    // V1.2 新算法参数
    /** Rerank 强化门控阈值 (Rerank分数 < 此值不强化) */
    gateThreshold: number;
    /** 强化阻尼 (单次强化最大增量) */
    maxDamping: number;
    /** Sigmoid 温度系数 (越小S曲线越陡) */
    sigmoidTemperature: number;

    // V1.3 进阶参数
    /** 厌倦惩罚与动态衰减 (V1.3) */
    boredomThreshold: number; // 连续进入工作记忆 N 次触发厌倦
    boredomPenalty: number;   // 厌倦时的额外衰减

    /** 多样性与冷启动 (V1.3) */
    mmrThreshold: number;     // MMR 相似度阈值 (>此值为了多样性会降权)
    newcomerBoost: number;    // 新人红利 (给新条目的其始 boost)
}

export interface RecallConfig {
    /** 是否启用 RAG 召回系统 (总开关) */
    enabled: boolean;

    /** 策略 1: 是否使用 Embedding 语义检索 */
    useEmbedding: boolean;

    /** 策略 2: 是否使用 Rerank 重排序 */
    useRerank: boolean;

    /** 策略 3: 是否使用 LLM 预处理 (Query 增强/剧情编排) */
    usePreprocessing: boolean;

    /** 策略 4: 是否使用 Agentic RAG (LLM 裁判式召回) */
    useAgenticRAG: boolean;

    /** 是否在聊天中显示召回回执；旧配置缺省开启，只控制展示。 */
    showRecallReceipt?: boolean;

    /** 聊天回执的首选宽度（px）；超出消息区域时自动收窄，旧配置沿用 520px。 */
    recallReceiptWidth?: number;

    /** 策略 5: 是否使用关键词召回 (0 消耗模式) */
    useKeywordRecall?: boolean;

    /** 关键词召回细分：是否检索实体 (默认 true) */
    enableEntityKeyword?: boolean;

    /** 关键词召回细分：是否检索事件 (默认 true) */
    enableEventKeyword?: boolean;

    /**
     * P1 Fix: 关键词召回硬上限 (Hard TopK)
     * - 防止 [`KeywordRetrieveStep.execute()`](src/modules/workflow/steps/rag/KeywordRetrieveStep.ts:15) 候选爆炸
     */
    keywordTopK?: {
        /** 关键词命中的事件上限 */
        events: number;
        /** 关键词命中的实体上限 */
        entities: number;
    };

    /** 一层关系联想；旧配置缺省时使用内置限额。 */
    relationRecall?: {
        enabled?: boolean;
        perEntityLimit?: number;
        totalLimit?: number;
    };
    /** 最终召回预算，与候选 TopK 独立；0 数量/Token 预算表示不限制。 */
    selection?: {
        /** 缺省为 true；关闭后透传类脑结果，不追加最终筛选。 */
        enabled?: boolean;
        /** 最终事件数量，Agentic 同样遵守；0 表示不限制。 */
        eventLimit?: number;
        entityLimit?: number;
        maxTokens?: number;
        minScore?: number;
    };
    /** 重排仅作辅助修正，范围 0–0.3，缺省 0.15。 */
    rerankWeight?: number;
    /** 按实际消息维护剧情时间、场景和事项状态，不增加独立模型调用。 */
    storyContext?: { enabled?: boolean; maxItems?: number };
    /** Agentic 目录预算；仅手动 full 提供完整目录，adaptive 的补查还需模板支持。 */
    agenticIndex?: { mode?: 'adaptive' | 'full'; maxRecords?: number; maxTokens?: number; allowLookup?: boolean };

    /** Embedding 详细配置 */
    embedding?: {
        topK: number;
        minScoreThreshold: number;
    };



    /** 类脑召回配置 (V0.9.5 实验性) */
    brainRecall?: BrainRecallConfig;
}

export type EmbeddingTriggerType = 'with_trim' | 'standalone' | 'manual';

export const DEFAULT_RECALL_RECEIPT_WIDTH = 520;
export const MIN_RECALL_RECEIPT_WIDTH = 200;
export const MAX_RECALL_RECEIPT_WIDTH = 2400;

export function normalizeRecallReceiptWidth(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.max(MIN_RECALL_RECEIPT_WIDTH, Math.min(MAX_RECALL_RECEIPT_WIDTH, Math.round(value)))
        : DEFAULT_RECALL_RECEIPT_WIDTH;
}

export interface EmbeddingConfig {
    /** 是否启用嵌入 */
    enabled: boolean;
    /** 触发器类型 */
    trigger: EmbeddingTriggerType;
    /** 并发数 (1-20) */
    concurrency: number;
    /** 保留最近 N 条不嵌入 (与 Trim.keepRecentCount 共享) */
    keepRecentCount?: number;
}
