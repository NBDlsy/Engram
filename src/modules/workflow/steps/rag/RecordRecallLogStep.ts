import { LogModule, Logger } from '@/core/logger';
import { RecallLogService } from '@/core/logger/RecallLogger';
import { WorldbookScannerService } from '@/integrations/tavern/worldbook/scanner';
import type { ScoredEvent } from '@/modules/rag/retrieval/HybridScorer';
import type { JobContext } from '../../core/JobContext';
import { WorkflowEngine } from '../../core/WorkflowEngine';
import type { IStep } from '../../core/Step';

export class RecordRecallLogStep implements IStep {
    name = 'RecordRecallLogStep';

    async execute(context: JobContext): Promise<void> {
        context.data = context.data || {};
        const candidates: ScoredEvent[] = context.data.candidates || [];
        const query = (context.input?.query as string) || '';
        const unifiedQueries = context.input?.unifiedQueries as string[] | undefined;
        const mode = (context.input?.mode as string) || 'hybrid';
        const logMode = mode === 'agentic' ? 'agentic' : context.data.recallConfig?.useEmbedding
            ? 'hybrid' : 'keyword';
        const recalledEntities = context.data.recalledEntities || [];

        // 整理输出结构匹配原 Retriever 的 RetrievalResult
        const nodes = candidates
            .filter(c => c.node)
            .map(c => c.node!);

        const entries = candidates.map(c => c.summary);
        context.output = { candidates, entries, nodes, recalledEntities,
            selectionStats: context.data.selectionStats,
            filteredRecalls: context.data.filteredRecalls,
            relationTraces: context.data.relationTraces,
            storyState: context.data.storyState, corpusCacheHit: context.data.corpusCacheHit,
            keywordIndexStats: context.data.keywordIndexStats, storyReplay: context.data.storyReplay };
        if (context.input?.isManualTest) {return;}

        // 获取并行激活的世界书条目 (用于汇总日志展示)
        let worldbookEntriesCount = 0;
        try {
            // 这只是为了展示在日志里，不需要等待它注入，ST 会自己处理注入
            const worldInfoText = await WorldbookScannerService.getActivatedWorldInfo();
            worldbookEntriesCount = worldInfoText ? worldInfoText.split('\n\n').length : 0;
        } catch {
            Logger.debug(LogModule.RAG_INJECT, '获取世界书条目统计失败');
        }

        WorkflowEngine.assertActive(context);
        RecallLogService.log({
            brainStats: context.data.brainStats,
            mode: logMode,
            preprocessedQuery: mode === 'agentic' ? undefined : unifiedQueries?.[0],
            query,
            recalledEntities,
            selectionStats: context.data.selectionStats,
            filteredRecalls: context.data.filteredRecalls,
            relationTraces: context.data.relationTraces,
            storyState: context.data.storyState,
            corpusCacheHit: context.data.corpusCacheHit,
            keywordIndexStats: context.data.keywordIndexStats,
            storyReplay: context.data.storyReplay,
            results: candidates.map(c => ({
                eventId: c.id,
                summary: c.summary,
                category: c.node?.structured_kv?.event || 'unknown',
                embeddingScore: c.embeddingScore || 0,
                keywordScore: c.keywordScore,
                keywordEvidence: c.keywordEvidence,
                rerankScore: c.rerankScore,
                hybridScore: c.hybridScore,
                isTopK: true,
                isReranked: mode !== 'agentic' && !context.data?.agenticDecisionAccepted && c.rerankScore != null,
                sourceFloor: c.node?.source_range?.start_index,
                reason: c.reason,
            })),
            stats: {
                latencyMs: (context.data.vectorRetrieveTime || 0) + (context.data.keywordRetrieveTime || 0) + (context.data.rerankTime || 0) + (context.data.recallSelectionTime || 0),
                rerankCount: context.data.rerankCount || 0,
                topKCount: candidates.length,
                totalCandidates: context.data.originalCandidateCount ?? context.data.selectionStats?.candidateEvents ?? candidates.length,
                keywordMatchedEvents: context.data.keywordMatchedEvents,
            },
        });

        const totalTime = (context.data.vectorRetrieveTime || 0) + (context.data.keywordRetrieveTime || 0) + (context.data.rerankTime || 0);

        Logger.info(LogModule.RAG_INJECT, '召回汇总报告', {
            entities: recalledEntities.length,
            events: nodes.length,
            isEmbedding: !!context.data.recallConfig?.useEmbedding,
            isRerank: !!context.data.recallConfig?.useRerank,
            totalTime: `${totalTime}ms`,
            worldbook: worldbookEntriesCount,
        });

    }
}
