/**
 * HybridScorer - 混合打分算法
 *
 * V0.8.5: 用于合并 Embedding 相似度分数和 Rerank 分数
 */

import { LogModule, Logger } from '@/core/logger';
import type { EventNode } from '@/data/types/graph';
import type { KeywordEvidence } from './KeywordScorer';


// ==================== 类型定义 ====================

/**
 * 带分数的事件
 */
export interface ScoredEvent {
    /** 事件 ID */
    id: string;
    /** 事件摘要 */
    summary: string;
    /** Embedding 余弦相似度分数 (0-1) */
    embeddingScore?: number;
    /** 关键词硬匹配分数 (0-1) */
    keywordScore?: number;
    /** 关键词命中数，仅作为同分排序依据。 */
    keywordMatches?: number;
    keywordCurrentMatches?: number;
    keywordRecentMatches?: number;
    keywordEvidence?: KeywordEvidence;
    contextAdjustment?: number;
    /** Agentic 裁决理由。 */
    reason?: string;
    /** Rerank 相关性分数 (0-1) */
    rerankScore?: number;
    /** 混合分数 */
    hybridScore?: number;
    /** 原始事件节点 */
    node?: EventNode;
}

/**
 * 召回结果
 */
export interface RecallResult {
    /** 最终召回的事件 ID 列表 */
    finalIds: string[];
    /** 带分数的候选事件 */
    scoredEvents: ScoredEvent[];
    /** 统计信息 */
    stats: {
        embeddingCandidateCount: number;
        rerankCandidateCount: number;
        finalCount: number;
        embeddingTime: number;
        rerankTime: number;
        totalTime: number;
    };
}

// ==================== 打分函数 ====================

/**
 * 计算混合分数
 *
 * @param embeddingScore Embedding 相似度分数 (0-1)
 * @param rerankScore Rerank 相关性分数 (0-1)
 * @param keywordScore 关键词硬匹配分数 (0-1)
 * @param alpha 混合权重 (0=纯基础分, 1=纯Rerank)
 * @returns 混合分数
 */
function calculateHybridScore(
    embeddingScore: number | null | undefined,
    rerankScore: number | null | undefined,
    keywordScore: number | null | undefined,
    alpha: number,
    rerankWeight?: number
): number {
    // 基础分：如果同时有 keyword 和 embedding，取最高者
    const baseScore = Math.max(embeddingScore ?? 0, keywordScore ?? 0);

    // 如果只有一个分数，直接返回
    if (baseScore === 0 && rerankScore == null) {return 0;}
    if (rerankScore == null) {return baseScore;}

    // 新工作流使用有界辅助权重；省略参数的旧公共调用继续保持原求和行为。
    if (rerankWeight !== undefined) {
        const weight = Number.isFinite(rerankWeight) ? Math.max(0, Math.min(0.3, rerankWeight)) : 0.15;
        return baseScore * (1 - weight) + Math.max(0, Math.min(1, rerankScore)) * weight;
    }
    if (baseScore === 0) {return rerankScore ?? 0;}
    // 混合分数 = 基础分 (Embedding/Keyword) + Rerank 分数
    // 这样做可以更直观地反映多路召回的累加贡献
    return baseScore + (rerankScore ?? 0);
}

/**
 * 归一化分数到 0-1 范围
 *
 * @param scores 分数数组
 * @returns 归一化后的分数数组
 */
function normalizeScores(scores: number[]): number[] {
    if (scores.length === 0) {return [];}

    const min = Math.min(...scores);
    const max = Math.max(...scores);

    // 如果所有分数相同，返回均匀分布
    if (max === min) {
        return scores.map(() => 0.5);
    }

    return scores.map(s => (s - min) / (max - min));
}

/** 同分时优先本轮关键词命中，再按信息匹配、相似度和稳定顺序选取。 */
export function compareScoredEvents(a: ScoredEvent, b: ScoredEvent): number {
    const score = (event: ScoredEvent) => event.hybridScore ?? calculateHybridScore(
        event.embeddingScore, event.rerankScore, event.keywordScore, 0
    ) + (event.contextAdjustment || 0);
    return score(b) - score(a)
        || (b.keywordCurrentMatches || 0) - (a.keywordCurrentMatches || 0)
        || (b.keywordRecentMatches || 0) - (a.keywordRecentMatches || 0)
        || (b.keywordMatches || 0) - (a.keywordMatches || 0)
        || (b.embeddingScore || 0) - (a.embeddingScore || 0)
        || (b.node?.timestamp || 0) - (a.node?.timestamp || 0)
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** 对候选事件进行混合打分并按稳定顺序排序。 */
export function scoreAndSort(
    candidates: ScoredEvent[],
    alpha: number,
    rerankWeight?: number
): ScoredEvent[] {
    // 计算每个事件的混合分数
    const scored = candidates.map(event => ({
        ...event,
        hybridScore: calculateHybridScore(
            event.embeddingScore,
            event.rerankScore,
            event.keywordScore,
            alpha,
            rerankWeight
        ) + Math.max(-0.08, Math.min(0.08, event.contextAdjustment || 0)),
    }));

    // 按混合分数降序排列
    scored.sort(compareScoredEvents);

    Logger.debug(LogModule.RAG_INJECT, '混合打分完成', {
        alpha,
        candidateCount: scored.length,
        topScore: scored[0]?.hybridScore,
    });

    return scored;
}

/**
 * 合并 Embedding 结果和 Rerank 结果
 *
 * @param embeddingResults Embedding 检索结果 (id -> score)
 * @param rerankResults Rerank 结果 (index -> score)
 * @param embeddingCandidates 原始候选列表 (用于索引映射)
 * @param alpha 混合权重
 * @returns 合并后的分数事件列表
 */
export function mergeResults(
    embeddingResults: Map<string, ScoredEvent>,
    rerankResults: { index: number; relevance_score: number }[],
    embeddingCandidates: ScoredEvent[],
    alpha: number,
    rerankWeight?: number
): ScoredEvent[] {
    // 将 Rerank 分数合并到 Embedding 结果中
    for (const rerankItem of rerankResults) {
        const candidate = embeddingCandidates[rerankItem.index];
        if (candidate && embeddingResults.has(candidate.id)) {
            const event = embeddingResults.get(candidate.id)!;
            event.rerankScore = rerankItem.relevance_score;
        }
    }

    // 转换为数组并计算混合分数
    const candidates = [...embeddingResults.values()];
    return scoreAndSort(candidates, alpha, rerankWeight);
}


