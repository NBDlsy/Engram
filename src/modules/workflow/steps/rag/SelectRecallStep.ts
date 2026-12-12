import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import type { RecallConfig } from '@/config/types/rag';
import type { EntityNode } from '@/data/types/graph';
import { WorldbookMetricsService } from '@/integrations/tavern/worldbook/metrics';
import { compareScoredEvents, type ScoredEvent } from '@/modules/rag/retrieval/HybridScorer';
import type { KeywordEntityCandidate, RelationTrace } from '@/modules/rag/retrieval/EntityRelations';
import type { JobContext } from '../../core/JobContext';
import { WorkflowEngine } from '../../core/WorkflowEngine';
import type { IStep } from '../../core/Step';

export interface FilteredRecallItem {
    category: 'event' | 'entity';
    id: string;
    label: string;
    score?: number;
    reason: string;
}
export interface RecallSelectionStats {
    candidateEvents: number;
    candidateEntities: number;
    selectedEvents: number;
    selectedEntities: number;
    tokens: number;
    maxTokens: number;
    protectedCount: number;
    filteredCounts: Record<string, number>;
}
export type RecalledEntity = EntityNode & {
    _recallSource?: KeywordEntityCandidate['source'];
    _recallReason?: string;
    _keywordScore?: number;
    _recallWeight?: number;
};

function bounded(value: number | undefined, fallback: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.floor(value!)) : fallback;
}
function normalized(text: string): string {
    return text.trim().replace(/\s+/g, ' ');
}
function relevance(event: ScoredEvent): number {
    // 类脑强化只影响排序，不能让弱候选越过阈值，或把有效向量候选降到阈值以下。
    return event.embeddingScore !== undefined || event.keywordScore !== undefined
        ? Math.max(event.embeddingScore ?? 0, event.keywordScore ?? 0) : event.hybridScore ?? 0;
}

/** Agentic 遵守最终事件数量；有效事件仍绕过类脑、相关性及 Token 淘汰。 */
export class SelectRecallStep implements IStep {
    name = 'SelectRecallStep';

    async execute(context: JobContext): Promise<void> {
        context.data = context.data || {};
        const start = Date.now();
        const config: RecallConfig = context.data.recallConfig || DEFAULT_RECALL_CONFIG;
        const selection = { ...DEFAULT_RECALL_CONFIG.selection, ...config.selection };
        if (selection.enabled === false) {
            context.data.selectionStats = undefined;
            context.data.recallSelectionTime = 0;
            return;
        }
        const eventLimit = bounded(selection.eventLimit, 12);
        const entityLimit = bounded(selection.entityLimit, 8);
        const maxTokens = bounded(selection.maxTokens, 4000);
        const minScore = Number.isFinite(selection.minScore) ? Math.max(0, Math.min(1, selection.minScore!)) : 0.3;
        const events: ScoredEvent[] = [...(context.data.candidates || [])].sort(compareScoredEvents);
        const entities: RecalledEntity[] = [...(context.data.recalledEntities || [])].sort((a, b) =>
            Number(a._recallSource === 'relation') - Number(b._recallSource === 'relation')
            || (b._keywordScore ?? b._recallWeight ?? 0) - (a._keywordScore ?? a._recallWeight ?? 0)
            || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const filtered: FilteredRecallItem[] = [...(context.data.filteredRecalls || [])];
        const filteredCounts: Record<string, number> = {};
        filtered.forEach(item => filteredCounts[item.reason] = (filteredCounts[item.reason] || 0) + 1);
        const reject = (item: FilteredRecallItem) => {
            filteredCounts[item.reason] = (filteredCounts[item.reason] || 0) + 1;
            if (filtered.length < 60) {filtered.push(item);}
        };
        const eventTexts = events.map(event => event.summary + '\n---\n');
        const entityTexts = entities.map(entity => entity.description || `# ${entity.name}\n(无详细信息)`);
        const costs = await WorldbookMetricsService.countTokensBatch([...eventTexts, ...entityTexts]);
        WorkflowEngine.assertActive(context);
        const eventCosts = new Map(events.map((event, i) => [event.id, costs[i]]));
        const entityCosts = new Map(entities.map((entity, i) => [entity.id, costs[events.length + i]]));
        const selectedEvents: ScoredEvent[] = [];
        const selectedEntities: RecalledEntity[] = [];
        let tokens = 0;
        let protectedCount = 0;
        let ordinaryEvents = 0;
        let ordinaryEntities = 0;
        const eventIds = new Set<string>();
        const entityIds = new Set<string>();
        const summaries = new Set<string>();
        const ordinaryEventCandidates: ScoredEvent[] = [];
        const ordinaryEntityCandidates: RecalledEntity[] = [];
        const agentic = context.data.agenticDecisionAccepted === true || context.input?.mode === 'agentic';
        for (const event of events) {
            const score = relevance(event);
            const item: FilteredRecallItem = { category: 'event', id: event.id,
                label: event.node?.structured_kv?.event || event.id, score, reason: '' };
            if (eventIds.has(event.id)) {reject({ ...item, reason: '重复事件 ID' }); continue;}
            eventIds.add(event.id);
            if (agentic && eventLimit > 0 && selectedEvents.length >= eventLimit) {
                reject({ ...item, reason: '超过最终事件数量' });
                continue;
            }
            if (agentic || event.node?.is_locked || event.node?.is_archived === false) {
                selectedEvents.push(event); tokens += eventCosts.get(event.id) || 0; protectedCount += 1;
                continue;
            }
            const key = JSON.stringify([normalized(event.summary), event.node?.structured_kv?.time_anchor || '',
                event.node?.structured_kv?.event || '', event.node?.structured_kv?.causality || '',
                [...(event.node?.structured_kv?.role || [])].sort(), [...(event.node?.structured_kv?.location || [])].sort()]);
            if (event.summary.trim() && summaries.has(key)) {reject({ ...item, reason: '重复事件内容' }); continue;}
            if (event.summary.trim()) {summaries.add(key);}
            if (score < minScore) {reject({ ...item, reason: '相关性低于最终阈值' }); continue;}
            ordinaryEventCandidates.push(event);
        }
        for (const entity of entities) {
            if (entityIds.has(entity.id)) {continue;}
            entityIds.add(entity.id);
            if (entity.is_locked || entity.is_archived === false) {
                selectedEntities.push(entity); tokens += entityCosts.get(entity.id) || 0; protectedCount += 1;
            } else {ordinaryEntityCandidates.push(entity);}
        }

        // 事件与直接实体交替获取预算，关联实体最后处理，避免某一路独占上下文。
        const direct = ordinaryEntityCandidates.filter(entity => entity._recallSource !== 'relation');
        const related = ordinaryEntityCandidates.filter(entity => entity._recallSource === 'relation');
        const queue: ({ category: 'event'; value: ScoredEvent } | { category: 'entity'; value: RecalledEntity })[] = [];
        for (let i = 0; i < Math.max(ordinaryEventCandidates.length, direct.length); i++) {
            if (ordinaryEventCandidates[i]) {queue.push({ category: 'event', value: ordinaryEventCandidates[i] });}
            if (direct[i]) {queue.push({ category: 'entity', value: direct[i] });}
        }
        related.forEach(entity => queue.push({ category: 'entity', value: entity }));
        for (const entry of queue) {
            const isEvent = entry.category === 'event';
            const value = entry.value;
            const cost = (isEvent ? eventCosts : entityCosts).get(value.id) || 0;
            const score = isEvent ? relevance(value as ScoredEvent)
                : (value as RecalledEntity)._keywordScore ?? (value as RecalledEntity)._recallWeight ?? 0;
            const item: FilteredRecallItem = { category: entry.category, id: value.id,
                label: isEvent ? (value as ScoredEvent).node?.structured_kv?.event || value.id : (value as RecalledEntity).name,
                score, reason: '' };
            const limit = isEvent ? eventLimit : entityLimit;
            const count = isEvent ? ordinaryEvents : ordinaryEntities;
            if (score < minScore) {reject({ ...item, reason: '相关性低于最终阈值' }); continue;}
            if (limit > 0 && count >= limit) {reject({ ...item, reason: isEvent ? '超过最终事件数量' : '超过最终实体数量' }); continue;}
            if (maxTokens > 0 && tokens + cost > maxTokens) {reject({ ...item, reason: '超过召回 Token 预算' }); continue;}
            tokens += cost;
            if (entry.category === 'event') {selectedEvents.push(entry.value); ordinaryEvents += 1;}
            else {selectedEntities.push(entry.value); ordinaryEntities += 1;}
        }
        const finalEntityIds = new Set(selectedEntities.map(entity => entity.id));
        const traces: RelationTrace[] = context.data.relationTraces || [];
        for (const trace of traces) {
            if (trace.status === 'expanded' && !finalEntityIds.has(trace.targetId!)) {
                trace.status = 'skipped';
                trace.reason = filtered.find(item => item.category === 'entity' && item.id === trace.targetId)?.reason || '未通过最终实体筛选';
            }
        }
        context.data.candidates = selectedEvents.sort(compareScoredEvents);
        context.data.recalledEntities = selectedEntities;
        context.data.filteredRecalls = filtered;
        context.data.selectionStats = { candidateEvents: events.length, candidateEntities: entities.length,
            selectedEvents: selectedEvents.length, selectedEntities: selectedEntities.length,
            tokens, maxTokens, protectedCount, filteredCounts } satisfies RecallSelectionStats;
        context.data.recallSelectionTime = Date.now() - start;
    }
}
