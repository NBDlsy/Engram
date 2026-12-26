import { SettingsManager } from '@/config/settings';
import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import type { RecallConfig } from '@/config/types/rag';
import { LogModule, Logger } from '@/core/logger';
import { tryGetDbForChat } from '@/data/db';
import { getCurrentChatId } from '@/integrations/tavern';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';
import { relevantObligations, type StoryState } from '@/modules/memory/StoryContext';
import {
    compareScoredEvents,
    type ScoredEvent
} from '@/modules/rag/retrieval/HybridScorer';
import { buildRecallQuery, isUnrelatedBackgroundRecall, resolveRecallFocus } from '@/modules/rag/retrieval/QueryBuilder';
import type { JobContext } from '../../core/JobContext';
import type { IStep } from '../../core/Step';

export class KeywordRetrieveStep implements IStep {
    name = 'KeywordRetrieveStep';

    constructor(private options: { entityOnly?: boolean } = {}) {}

    async execute(context: JobContext): Promise<void> {
        context.data = context.data || {};
        context.data.keywordCandidates = [];
        context.data.keywordEntityIds = [];

        const apiSettings = SettingsManager.get('apiSettings');
        const recallConfig: RecallConfig =
            context.data.recallConfig ||
            apiSettings?.recallConfig ||
            DEFAULT_RECALL_CONFIG;
        context.data.recallConfig = recallConfig;
        if (recallConfig.useKeywordRecall === false) {
            Logger.debug(LogModule.RAG_INJECT, '关键词召回已关闭');
            return;
        }

        const currentInput = (context.input?.query ||
            context.input?.text ||
            '') as string;
        const unifiedQueries = context.input?.unifiedQueries as
            | string[]
            | undefined;
        const history = context.input?.chatHistory as string | undefined;
        const background =
            context.input?.scanContext ??
            context.input?.scanQuery ??
            history?.split('\n\n').slice(-5).join('\n\n');
        const sources = {
            current: currentInput,
            recent: buildRecallQuery('', undefined, context.input?.intentContext, 600, false),
            background: buildRecallQuery('', undefined, background, 1200, false),
            enhanced: buildRecallQuery('', unifiedQueries?.filter(query => query !== currentInput), undefined, 500, false)
        };
        if (!Object.values(sources).some(Boolean)) {
            return;
        }

        const chatId = getCurrentChatId();
        const db = chatId ? tryGetDbForChat(chatId) : null;
        if (!db) {
            return;
        }

        const startTime = Date.now();
        const eventTopK = Math.max(
            0,
            Math.floor(
                recallConfig.keywordTopK?.events ??
                    recallConfig.embedding?.topK ??
                    50
            )
        );
        const entityTopK = Math.max(
            0,
            Math.floor(recallConfig.keywordTopK?.entities ?? 30)
        );
        const { corpus, cacheHit, update } = await recallCorpusCache.read(db);
        const allEntities = corpus.entities;
        const relationRecall = corpus.entityRecall;
        context.data.corpusCacheHit = cacheHit;
        const focus = this.options.entityOnly ? undefined : resolveRecallFocus(sources.current, sources.recent, corpus.events, allEntities);
        const focusReason = '仅命中非本轮人物的背景，缺少本轮剧情联系';
        const filtered = context.data.filteredRecalls ||= [];
        const matches = recallConfig.enableEntityKeyword !== false && entityTopK > 0
            ? relationRecall.match(sources) : [];
        const currentEntityIds = new Set(matches.filter(match => match.source === 'current').map(match => match.id));
        const recentEntityIds = new Set(matches.filter(match => match.source === 'recent').map(match => match.id));
        const compareEntityIds = (a: string, b: string) =>
            Number(currentEntityIds.has(b)) - Number(currentEntityIds.has(a)) ||
            Number(recentEntityIds.has(b)) - Number(recentEntityIds.has(a)) ||
            (entityMap.get(b)?.last_updated_at || 0) -
                (entityMap.get(a)?.last_updated_at || 0) ||
            (a < b ? -1 : a > b ? 1 : 0);
        const entityMap = new Map(
            allEntities.map((entity) => [entity.id, entity])
        );

        const keywordCandidates: ScoredEvent[] = [];
        if (
            !this.options.entityOnly &&
            recallConfig.enableEventKeyword !== false &&
            eventTopK > 0
        ) {
            // IndexedDB 不支持布尔索引键；沿用 Retriever 的 filter 检查方式。
            const lookup = recallCorpusCache.lookup(corpus, sources);
            context.data.keywordIndexStats = { mode: lookup.mode, totalEvents: lookup.total, candidateEvents: lookup.events.length,
                fallbackEvents: lookup.fallbackCount, update };
            if (lookup.total) {
                const scorer = recallCorpusCache.scorer(corpus, sources.current, sources.recent, sources.background, sources.enhanced, lookup.events, lookup.total);
                const state = context.data.storyState as StoryState | undefined;
                const obligations = state ? relevantObligations(state, currentInput) : [];
                const relatedIds = new Set(obligations.flatMap(item => item.eventIds));
                let matchedEvents = 0;
                const relatedEvents = relatedIds.size ? corpus.events.filter(event => event.is_archived && relatedIds.has(event.id)) : [];
                const events = new Map([...lookup.events, ...relatedEvents].map(event => [event.id, event]));
                for (const event of events.values()) {
                    if (!event.is_archived || (!event.is_locked && state?.staleEventIds?.includes(event.id))) {
                        continue;
                    }
                    const candidate = scorer.score(event) || (relatedIds.has(event.id) ? {
                        id: event.id, summary: event.summary, node: event, keywordScore: 0.6,
                        reason: '本轮事项与其原始约定或状态更新事件有关'
                    } : undefined);
                    if (!candidate) {
                        continue;
                    }
                    matchedEvents += 1;
                    if (!relatedIds.has(event.id) && isUnrelatedBackgroundRecall(candidate, focus)) {
                        if (filtered.length < 30) {filtered.push({ category: 'event', id: event.id,
                            label: event.structured_kv?.event || event.id, score: candidate.keywordScore, reason: focusReason });}
                        continue;
                    }
                    keywordCandidates.push(candidate);
                    keywordCandidates.sort(compareScoredEvents);
                    if (keywordCandidates.length > eventTopK) {
                        keywordCandidates.pop();
                    }
                }
                Logger.debug(LogModule.RAG_INJECT, '事件关键词扫描完成', {
                    matchedEvents,
                    kept: keywordCandidates.length,
                    eventTopK
                });
                context.data.keywordMatchedEvents = matchedEvents;
            }
        }

        const relatedRoles = new Set(keywordCandidates.flatMap(candidate => candidate.node?.structured_kv?.role || [])
            .filter((role): role is string => typeof role === 'string').map(role => role.toLowerCase().trim()));
        const directEntities = matches.filter(match => {
            const entity = entityMap.get(match.id)!;
            if (!focus || match.source === 'current' || entity.type !== 'char' || entity.is_locked || entity.is_archived === false
                || focus.names.includes(entity.name.toLowerCase().trim()) || relatedRoles.has(entity.name.toLowerCase().trim())) {return true;}
            if (filtered.length < 30) {filtered.push({ category: 'entity', id: entity.id, label: entity.name, score: match.score, reason: focusReason });}
            return false;
        }).sort((a, b) => b.score - a.score || compareEntityIds(a.id, b.id)).slice(0, entityTopK);

        const relationConfig = { ...DEFAULT_RECALL_CONFIG.relationRecall, ...recallConfig.relationRecall };
        const boundedLimit = (value: number | undefined, fallback: number) =>
            Number.isFinite(value) ? Math.max(0, Math.floor(value!)) : fallback;
        const expanded = relationConfig.enabled === false ? { candidates: [], traces: [] } : relationRecall.expand(
            directEntities, currentInput, boundedLimit(relationConfig.perEntityLimit, 2), boundedLimit(relationConfig.totalLimit, 5));
        const keywordEntityIds = [...directEntities, ...expanded.candidates]
            .sort((a, b) => Number(a.source === 'relation') - Number(b.source === 'relation')
                || b.score - a.score || compareEntityIds(a.id, b.id))
            .slice(0, entityTopK);
        const entityIds = new Set(keywordEntityIds.map(entity => entity.id));
        for (const trace of expanded.traces) {
            if (trace.status === 'expanded' && !entityIds.has(trace.targetId!)) {
                trace.status = 'skipped'; trace.reason = '超过实体候选 TopK，优先保留直接命中';
            }
        }

        context.data.keywordCandidates = keywordCandidates;
        context.data.keywordEntityIds = keywordEntityIds;
        context.data.relationTraces = expanded.traces;
        context.data.keywordRetrieveTime = Date.now() - startTime;
        Logger.debug(LogModule.RAG_INJECT, '关键词检索完成', {
            events: keywordCandidates.length,
            entities: keywordEntityIds.length,
            entityOnly: Boolean(this.options.entityOnly),
            focus,
            latencyMs: context.data.keywordRetrieveTime
        });
    }
}
