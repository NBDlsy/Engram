import { SettingsManager } from '@/config/settings';
import { DEFAULT_BRAIN_RECALL_CONFIG, DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import type { BrainRecallConfig, RecallConfig } from '@/config/types/rag';
import { LogModule, Logger } from '@/core/logger';
import { tryGetDbForChat } from '@/data/db';
import { getCurrentChatId } from '@/integrations/tavern';
import { type RecallCandidate, brainRecallCache } from '@/modules/rag/retrieval/BrainRecallCache';
import type { ScoredEvent } from '@/modules/rag/retrieval/HybridScorer';
import type { KeywordEntityCandidate } from '@/modules/rag/retrieval/EntityRelations';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';
import type { JobContext } from '../../core/JobContext';
import { WorkflowEngine } from '../../core/WorkflowEngine';
import type { IStep } from '../../core/Step';

export class BrainRecallStep implements IStep {
    name = 'BrainRecallStep';

    async execute(context: JobContext): Promise<void> {
        context.data = context.data || {};
        const candidates: ScoredEvent[] = context.data.candidates || [];
        const config: RecallConfig = context.data.recallConfig || SettingsManager.get('apiSettings')?.recallConfig || DEFAULT_RECALL_CONFIG;
        const brainConfig: BrainRecallConfig = config.brainRecall || DEFAULT_BRAIN_RECALL_CONFIG;
        const keywordEntityIds: KeywordEntityCandidate[] = context.data.keywordEntityIds || [];

        // V1.4.1 Fix: 即使没有事件候选，只要有实体召回，也必须继续
        if (candidates.length === 0 && keywordEntityIds.length === 0) {
            Logger.info(LogModule.RAG_INJECT, '没有检索到任何事件或实体，跳过 BrainRecallStep');
            return;
        }

        const chatId = getCurrentChatId();
        const db = tryGetDbForChat(chatId || '');
        const corpus = db ? (await recallCorpusCache.read(db)).corpus : undefined;
        const allEntities = corpus?.entities || [];
        WorkflowEngine.assertActive(context);
        const entityMap = new Map(allEntities.map(e => [e.id, e]));
        const agentic = context.data.agenticDecisionAccepted === true || context.input?.mode === 'agentic';
        const protectedEvents = candidates.filter(candidate => agentic || candidate.node?.is_locked);
        const protectedEventIds = new Set(protectedEvents.map(candidate => candidate.id));
        const protectedEntityIds = new Set(keywordEntityIds.filter(candidate => entityMap.get(candidate.id)?.is_locked).map(candidate => candidate.id));

        if (brainConfig.enabled && !context.input?.isManualTest && !context.input?.skipBrainUpdate && chatId && corpus) {
            await brainRecallCache.prepare(chatId, corpus, () => {WorkflowEngine.assertActive(context); return true;});
            WorkflowEngine.assertActive(context);
            brainRecallCache.setConfig(brainConfig);
            brainRecallCache.nextRound();
            // 已入选的保护记录直通，释放其旧缓存槽位，类脑只竞争普通候选。
            [...protectedEventIds, ...protectedEntityIds].forEach(id => brainRecallCache.forget(id, false));

            // 1. 转换实体候选并投入类脑系统更新强度
            const entityCandidates: RecallCandidate[] = keywordEntityIds
                .filter(ke => entityMap.has(ke.id) && !protectedEntityIds.has(ke.id))
                .map(ke => {
                    const entity = entityMap.get(ke.id)!;
                    return {
                        category: 'entity',
                        embeddingScore: ke.score,
                        id: entity.id,
                        label: entity.name,
                        rerankScore: ke.score,
                    };
                });

            // 2. 转换普通事件候选
            const mappedCandidates: RecallCandidate[] = candidates.filter(candidate => !protectedEventIds.has(candidate.id)).map(c => {
                let {rerankScore} = c;
                if (rerankScore === undefined && config.useRerank) {
                    const baseScore = Math.max(c.embeddingScore || 0, c.keywordScore || 0);
                    rerankScore = Math.min(0.8, baseScore);
                }

                return {
                    embeddingScore: Math.max(c.embeddingScore || 0, c.keywordScore || 0),
                    embeddingVector: c.node?.embedding,
                    id: c.id,
                    label: c.node?.structured_kv?.event || (c.summary ? c.summary.slice(0, 10) : 'event'),
                    rerankScore: rerankScore,
                };
            });

            const allMappedCandidates = [...mappedCandidates, ...entityCandidates];
            Logger.debug(LogModule.RAG_INJECT, `类脑引擎输入: 事件=${mappedCandidates.length}, 实体=${entityCandidates.length}`);

            const brainResults = brainRecallCache.process(allMappedCandidates);
            context.data.brainStats = {
                round: brainRecallCache.getCurrentRound(),
                snapshot: brainRecallCache.getShortTermSnapshot()
            };

            // 3. 更新事件候选分数 (V1.4.5: 改为增量加成模式，不再直接覆盖)
            const candidateMap = new Map(candidates.map(c => [c.id, c]));
            context.data.candidates = [...protectedEvents, ...brainResults
                .filter(slot => candidateMap.has(slot.id))
                .map(slot => {
                    const original = candidateMap.get(slot.id)!;
                    
                    // 类脑加成逻辑：finalScore (0-1) 作为权重系数
                    // 基础保留 80% 的原始分，类脑强度贡献最高 40% 的额外增益 (总计 1.2x)
                    // 这样即使类脑分是 0.5 (中性)，最终得分也接近原始分 (0.8 + 0.4*0.5 = 1.0)
                    const originalScore = typeof original.hybridScore === 'number' && Number.isFinite(original.hybridScore)
                        ? original.hybridScore : Math.max(0, ...[original.embeddingScore, original.keywordScore]
                            .filter((score): score is number => typeof score === 'number' && Number.isFinite(score)));
                    const brainBoost = 0.8 + (0.4 * slot.finalScore);
                    
                    return {
                        ...original,
                        _brainIntensity: slot.finalScore,
                        // 排序分不是概率，保留乘系数结果，避免不同高分被截成同分。
                        hybridScore: originalScore * brainBoost
                    };
                })];

            // 4. P3 Fix: 关键词命中实体不再“永远保送”
            // 目标：保留关键词唤醒能力，但避免永久霸榜，仍然受类脑强度/衰减影响。
            // 策略：
            // - 若类脑选入（brainSlot 存在），权重使用 finalScore（随衰减变化）
            // - 若未选入，则仅给一个有限保底（floor），并按 ke.score 上限夹紧
            //   这样实体能被召回用于状态/注入，但不会碾压事件与其它实体
            const recalledEntities = keywordEntityIds
                .filter(ke => entityMap.has(ke.id))
                .map(ke => {
                    const entity = entityMap.get(ke.id)!;
                    const brainSlot = brainResults.find(s => s.id === entity.id);
                    const floor = 0.35;
                    const raw = ke.score || 1;
                    const clamped = Math.max(floor, Math.min(0.9, raw));

                    return {
                        ...entity,
                        _recallSource: ke.source,
                        _recallReason: ke.reason,
                        _keywordScore: ke.score,
                        _recallWeight: protectedEntityIds.has(entity.id) ? ke.score : brainSlot ? brainSlot.finalScore : clamped,
                    };
                });

            context.data.recalledEntities = recalledEntities;
            await brainRecallCache.persist(chatId, () => {WorkflowEngine.assertActive(context); return true;});
            WorkflowEngine.assertActive(context);

            Logger.debug(LogModule.RAG_INJECT, '类脑召回已应用', {
                entityOutput: recalledEntities.length,
                eventOutput: context.data.candidates.length,
                isWorkingMemory: brainResults.length
            });
        } else {
            // 未启用类脑或本轮已经更新时，保留事件与实体候选供最终筛选。
            context.data.recalledEntities = keywordEntityIds
                .filter(ke => entityMap.has(ke.id))
                .map(ke => ({
                    ...entityMap.get(ke.id)!,
                    _recallSource: ke.source,
                    _recallReason: ke.reason,
                    _keywordScore: ke.score,
                    _recallWeight: ke.score || 1
                }));

            Logger.debug(LogModule.RAG_INJECT, context.input?.skipBrainUpdate
                ? '本轮类脑已更新，复查保留事件与关键词实体候选'
                : '类脑引擎未开启，执行关键词实体直通', {
                entityCount: context.data.recalledEntities?.length || 0
            });
        }
    }
}
