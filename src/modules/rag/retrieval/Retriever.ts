/**
 * Retriever Service
 *
 * V0.8.5: 扩展支持向量检索 + Rerank 混合召回
 *
 * 召回模式：
 * - full: 预处理 + Embedding + Rerank
 * - standard: Embedding + Rerank
 * - light: 仅 Embedding
 * - llm_only: LLM 直接召回
 * - keyword_only: 仅关键词扫描
 */

import { SettingsManager } from '@/config/settings';
import { LogModule, Logger } from '@/core/logger';
import { tryGetDbForChat } from '@/data/db';
import { getCurrentChatId } from '@/integrations/tavern';

import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import type { RecallConfig, RerankConfig, VectorConfig } from '@/config/types/rag';
import type { EventNode } from '@/data/types/graph';
import { ChatHistoryHelper } from '@/integrations/tavern/chat/chatHistory';
import type { AgenticRecall } from '@/modules/preprocessing/types';
import { WorkflowEngine } from '@/modules/workflow/core/WorkflowEngine';
import { createAgenticRetrievalWorkflow, createRetrievalWorkflow } from '@/modules/workflow/definitions/RetrievalWorkflow';
import type { ScoredEvent } from './HybridScorer';
import type { RelationTrace } from './EntityRelations';
import type { FilteredRecallItem, RecallSelectionStats } from '@/modules/workflow/steps/rag/SelectRecallStep';
import { storyContextService, type StoryReplayStats } from '@/modules/memory/StoryContextService';
import type { KeywordIndexStats } from './RecallCorpusCache';
import { storyRetrievalContext, type StoryState } from '@/modules/memory/StoryContext';


// ==================== 类型定义 ====================

export interface RetrievalResult {
    entries: string[]; // Formatted entries ready for injection
    nodes: EventNode[]; // Raw nodes
    candidates?: any[]; // V1.4: 曝露带分数的候选列表供前端装配
    recalledEntities?: any[]; // V1.4: 曝露通过类脑被召回的实体
    agenticDecisionAccepted?: boolean; // 自动流程还需确认实际召回事件后才应用。
    /** 本次检索已推进类脑状态，供同轮复查避免重复更新；不持久化。 */
    brainRoundApplied?: boolean;
    skippedReason?: string; // V1.4.4: 召回短路原因（如无可召回对象）
    /** 检索流程异常；与正常零命中区分，仅随本次结果传递。 */
    failureReason?: string;
    selectionStats?: RecallSelectionStats;
    filteredRecalls?: FilteredRecallItem[];
    relationTraces?: RelationTrace[];
    storyState?: StoryState;
    corpusCacheHit?: boolean;
    keywordIndexStats?: KeywordIndexStats;
    storyReplay?: StoryReplayStats;
}

// ==================== Retriever ====================

class Retriever {
    /**
     * 获取召回配置
     */
    private getRecallConfig(): RecallConfig {
        const apiSettings = SettingsManager.get('apiSettings');
        return apiSettings?.recallConfig || DEFAULT_RECALL_CONFIG;
    }

    // Fix P1: 缓存 hasVectorizedNodes 结果，避免每次都扫全表
    private _hasVectorizedNodesCache: boolean | null = null;

    /**
     * 检查是否存在已向量化的节点
     * 用于决定是否需要执行向量检索
     */
    async hasVectorizedNodes(): Promise<boolean> {
        const chatId = getCurrentChatId();
        if (!chatId) {return false;}

        const db = tryGetDbForChat(chatId);
        if (!db) {return false;}

        // 检查是否存在任何带有 embeddings 的事件
        // V1.5.0: 由于部分环境布尔索引兼容性问题 (DataError)，回退至 filter 模式
        const count = await db.events
            .filter(e => Boolean(e.is_embedded))
            .limit(1)
            .count();

        this._hasVectorizedNodesCache = count > 0;
        return this._hasVectorizedNodesCache;
    }

    /**
     * 清理矢量化节点缓存（暴露给外部在触发 embedding 构建后调用）
     */
    invalidateVectorCache(): void {
        this._hasVectorizedNodesCache = null;
    }

    /**
     * 获取全局向量配置
     */
    private getVectorConfig(): VectorConfig | undefined {
        const apiSettings = SettingsManager.get('apiSettings');
        return apiSettings?.vectorConfig;
    }

    /**
     * 获取 Rerank 配置
     */
    private getRerankConfig(): RerankConfig | null {
        const apiSettings = SettingsManager.get('apiSettings');
        return apiSettings?.rerankConfig || null;
    }

    /**
     * 获取指定深度的最近聊天上下文
     * @param count 消息条数
     */
    private getRecentContext(count: number): string | null {
        try {
            const currentCount = ChatHistoryHelper.getCurrentMessageCount();
            if (currentCount <= 0) {return null;}

            const chat = window.SillyTavern?.getContext?.()?.chat;
            const endFloor = currentCount - (chat?.at(-1)?.is_user ? 1 : 0);
            if (endFloor <= 0) {return null;}
            return ChatHistoryHelper.getChatHistory([
                Math.max(1, endFloor - count + 1), endFloor
            ]);
        } catch {
            return null;
        }
    }

    /**
     * 执行检索流程
     * @param userInput 用户原始输入
     * @param unifiedQueries 预处理生成的查询词（可选）
     * @param options 额外配置 (skipContext, mode 等)
     */
    async search(
        userInput: string,
        unifiedQueries?: string[],
        options?: { skipContext?: boolean; mode?: string; isManualTest?: boolean; keywordFallback?: boolean; skipBrainUpdate?: boolean }
    ): Promise<RetrievalResult> {
        Logger.debug(LogModule.RAG_INJECT, '>>> Retriever.search 被调用 <<<', {
            input: userInput.substring(0, 20),
            skipContext: options?.skipContext,
            unifiedCount: unifiedQueries?.length || 0
        });

        const apiSettings = SettingsManager.get('apiSettings');
        const configuredRecall = apiSettings?.recallConfig || DEFAULT_RECALL_CONFIG;
        // Agentic 空决策的兜底仅作用于本次请求，复用既有关键词、类脑和预算流程。
        const recallConfig = options?.keywordFallback ? {
            ...configuredRecall, useKeywordRecall: true, enableEventKeyword: true,
            useEmbedding: false, useRerank: false, useAgenticRAG: false
        } : configuredRecall;

        // 本轮输入保持独立；背景交给各检索步骤按独立预算处理。
        const scanContext = !options?.skipContext && recallConfig.useKeywordRecall
            ? this.getRecentContext(5) || undefined : undefined;
        let intentContext = !options?.skipContext
            ? this.getRecentContext(2) || undefined : undefined;
        const story = await storyContextService.refresh({ persist: !options?.isManualTest, query: userInput });
        const resolvedContext = !options?.skipContext ? storyRetrievalContext(story.state, userInput) : '';
        if (resolvedContext) {intentContext = [intentContext, resolvedContext].filter(Boolean).join('\n');}

        // 未启用召回，使用滚动窗口策略
        if (!recallConfig.enabled && !recallConfig.useKeywordRecall) {
            Logger.debug(LogModule.RAG_INJECT, '召回与关键词模式均未启用，使用滚动窗口策略');
            const limit = recallConfig.embedding?.topK || 20;
            return this.rollingSearch(limit);
        }

        // V1.4.4: 冷启动保护 —— 没有可召回对象时，不进入召回工作流
        // 可召回对象定义：存在已向量化事件，或存在已归档条目（事件/实体）
        const chatId = getCurrentChatId();
        const db = chatId ? tryGetDbForChat(chatId) : null;
        if (db && !options?.keywordFallback) {
            try {
                // 更稳健的计数检查，优先尝试 count()，回退到 toArray().length
                const getCount = async (coll: any) => {
                    if (typeof coll.count === 'function') {return await coll.limit(1).count();}
                    const arr = await coll.toArray();
                    return arr.length;
                };

                const [embeddedEventCount, archivedEventCount, archivedEntityCount] = await Promise.all([
                    db.events.filter(e => Boolean(e.is_embedded)).limit(1).count(),
                    db.events.filter(e => Boolean(e.is_archived)).limit(1).count(),
                    db.entities.filter(e => Boolean(e.is_archived)).limit(1).count(),
                ]);

                const canRecall = embeddedEventCount > 0 || archivedEventCount > 0 || archivedEntityCount > 0;
                if (!canRecall) {
                    Logger.info(LogModule.RAG_INJECT, '冷启动保护：无可召回对象，跳过召回流程');
                    const limit = recallConfig.embedding?.topK || 20;
                    const fallback = await this.rollingSearch(limit);
                    return {
                        ...fallback,
                        skippedReason: '当前没有向量化或归档条目，已跳过召回流程',
                    };
                }
            } catch (error) {
                Logger.warn(LogModule.RAG_INJECT, '冷启动检查失败，跳过保护逻辑', { error: error });
            }
        }

        // 向量检索或关键词检索 (均走 RetrievalWorkflow)
        if (recallConfig.enabled || recallConfig.useKeywordRecall) {
            return this.hybridSearch(userInput, unifiedQueries, recallConfig, {
                scanContext, intentContext, chatId, mode: options?.keywordFallback ? 'keyword' : options?.mode,
                isManualTest: options?.isManualTest, skipBrainUpdate: options?.skipBrainUpdate,
                storyState: story.state, storyReplay: story.stats
            });
        }

        // 默认回退
        return this.rollingSearch(recallConfig.embedding?.topK || 20);
    }

    private async hybridSearch(
        userInput: string,
        unifiedQueries: string[] | undefined,
        config: RecallConfig,
        queryContext?: {
            scanContext?: string; intentContext?: string; chatId?: string | null; mode?: string; isManualTest?: boolean; skipBrainUpdate?: boolean
            storyState?: StoryState;
            storyReplay?: StoryReplayStats;
        }
    ): Promise<RetrievalResult> {
        const startTime = Date.now();
        Logger.debug(LogModule.RAG_INJECT, '--- 进入 Hybrid Search 工作流 ---', {
            scanQueryLen: queryContext?.scanContext?.length
        });

        try {
            const context = await WorkflowEngine.run(createRetrievalWorkflow(), {
                chatId: queryContext?.chatId,
                data: {
                    recallConfig: config,
                    storyState: queryContext?.storyState,
                    storyReplay: queryContext?.storyReplay,
                    vectorRetrieveStartTime: startTime
                },
                input: {
                    query: userInput,
                    scanContext: queryContext?.scanContext,
                    intentContext: queryContext?.intentContext,
                    unifiedQueries,
                    mode: queryContext?.mode || 'hybrid',
                    isManualTest: queryContext?.isManualTest,
                    skipBrainUpdate: queryContext?.skipBrainUpdate
                }
            });

            Logger.info(LogModule.RAG_INJECT, 'Hybrid Search 工作流执行完毕', {
                candidateCount: context.data?.candidates?.length || 0,
                entityCount: context.data?.recalledEntities?.length || 0,
                steps: context.metadata.stepsExecuted
            });

            return { ...(context.output as RetrievalResult || { entries: [], nodes: [] }),
                brainRoundApplied: Boolean(context.data?.brainStats) };
        } catch (error: unknown) {
            const failureReason = (error instanceof Error ? error.message : String(error)) || '未知检索错误';
            Logger.error(LogModule.RAG_INJECT, 'Hybrid Search 工作流遭遇毁灭性失败', {
                error: failureReason,
                stack: error instanceof Error ? error.stack : undefined
            });
            return { entries: [], nodes: [], failureReason };
        }
    }


    /**
     * Agentic RAG 直通检索
     * 跳过 Embedding/Rerank，直接按 LLM 裁判给出的 ID 从数据库捣取事件
     *
     * @param recalls LLM 输出的召回决策列表
     * @param options 额外配置 (mode, isManualTest 等)
     * @returns 检索结果
     */
    async agenticSearch(
        recalls: AgenticRecall[],
        options?: { mode?: string; isManualTest?: boolean; scanQuery?: string; query?: string; skipBrainUpdate?: boolean }
    ): Promise<RetrievalResult> {
        const startTime = Date.now();
        const emptyResult = (accepted: boolean): RetrievalResult => ({
            entries: [], nodes: [], candidates: [], recalledEntities: [], agenticDecisionAccepted: accepted
        });
        const chatId = getCurrentChatId();
        if (!chatId) {return emptyResult(false);}
        const db = tryGetDbForChat(chatId);
        if (!db) {return emptyResult(recalls.length === 0);}
        const story = await storyContextService.refresh({ chatId, persist: !options?.isManualTest, query: options?.query });

        const recallMap = new Map<string, AgenticRecall>();
        for (const recall of recalls) {
            if (!recall || typeof recall.id !== 'string' || !recall.id.trim()
                || typeof recall.score !== 'number' || !Number.isFinite(recall.score)) {continue;}
            const normalized = {
                ...recall, score: Math.max(0, Math.min(1, recall.score)),
                reason: typeof recall.reason === 'string' ? recall.reason : ''
            };
            if (!recallMap.has(recall.id) || normalized.score > recallMap.get(recall.id)!.score) {
                recallMap.set(recall.id, normalized);
            }
        }
        const requested = [...recallMap.values()].sort((a, b) =>
            b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        );
        const events = requested.length ? await db.events.bulkGet(requested.map(recall => recall.id)) : [];
        const eventMap = new Map(events.filter((event): event is EventNode => event != null).map(event => [event.id, event]));
        if (recalls.length > 0 && eventMap.size === 0) {
            Logger.warn(LogModule.RAG_RETRIEVE, 'Agentic 事件 ID 无效，允许传统检索兜底');
            return emptyResult(false);
        }

        const candidates: ScoredEvent[] = requested.filter(recall => eventMap.has(recall.id)).map(recall => ({
            id: recall.id,
            summary: eventMap.get(recall.id)!.summary,
            node: eventMap.get(recall.id),
            embeddingScore: recall.score,
            rerankScore: recall.score,
            hybridScore: recall.score,
            reason: recall.reason
        }));
        const context = await WorkflowEngine.run(createAgenticRetrievalWorkflow(), {
            chatId,
            data: {
                recallConfig: this.getRecallConfig(),
                storyState: story.state,
                storyReplay: story.stats,
                agenticDecisionAccepted: true,
                candidates,
                originalCandidateCount: recalls.length,
                vectorRetrieveStartTime: startTime
            },
            input: {
                query: options?.query || '',
                scanContext: options?.scanQuery || this.getRecentContext(5) || undefined,
                intentContext: [this.getRecentContext(2), storyRetrievalContext(story.state, options?.query || '')].filter(Boolean).join('\n') || undefined,
                unifiedQueries: requested.filter(recall => eventMap.has(recall.id)).map(recall => recall.reason).filter(Boolean),
                mode: options?.mode || 'agentic',
                isManualTest: options?.isManualTest,
                skipBrainUpdate: options?.skipBrainUpdate
            }
        });
        return { ...context.output as RetrievalResult, agenticDecisionAccepted: true,
            brainRoundApplied: Boolean(context.data?.brainStats) };
    }

    /**
     * 滚动窗口策略 (基础模式)
     * 返回最近的事件，不使用向量检索
     */
    private async rollingSearch(limit: number): Promise<RetrievalResult> {
        const chatId = getCurrentChatId();
        if (!chatId) {
            return { entries: [], nodes: [] };
        }

        const db = tryGetDbForChat(chatId);
        if (!db) {
            return { entries: [], nodes: [] };
        }

        // 1. Get recent Level 0 (Details)
        const recentEvents = await db.events
            .filter(node => node.level === 0)
            .reverse()
            .limit(limit)
            .toArray();

        // 2. Get latest Level 1 (Macro Context)
        const latestMacro = await db.events
            .filter(node => node.level === 1)
            .reverse()
            .first();

        const nodes: EventNode[] = [...recentEvents];
        if (latestMacro) {
            nodes.unshift(latestMacro);
        }

        // 3. Format entries
        const entries = nodes.map(node => node.summary);

        return { entries, nodes };
    }

    /**
     * @deprecated 使用 search() 替代
     */
    async vectorSearch(query: string, limit: number): Promise<RetrievalResult> {
        return this.search(query);
    }
}

export const retriever = new Retriever();
