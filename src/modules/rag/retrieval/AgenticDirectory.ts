import type { RecallConfig } from '@/config/types/rag';
import type { EventNode } from '@/data/types/graph';
import { WorldbookMetricsService } from '@/integrations/tavern/worldbook/metrics';
import { relevantObligations, storyRetrievalContext, type StoryState } from '@/modules/memory/StoryContext';
import { KeywordScorer } from './KeywordScorer';
import { compareScoredEvents } from './HybridScorer';

export interface AgenticDirectoryOptions {
    query?: string;
    state?: StoryState;
    config?: RecallConfig['agenticIndex'];
    /** 仅供不可变记忆快照复用目录；普通数组调用不缓存。 */
    cacheKey?: string;
}
export interface AgenticDirectoryResult { text: string; truncated: boolean; total: number; shown: number; tokens: number }
const xml = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const clip = (value: unknown, limit: number) => typeof value === 'string' ? [...value].slice(0, limit).join('') : '';
const list = (value: unknown, limit = 10) => Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, limit).join(', ') : '';

/** 有界目录只选择已有 ID，保留相关、近期和分散的较早记录；完整模式保持旧行为。 */
async function createDirectory(events: EventNode[], options: AgenticDirectoryOptions): Promise<AgenticDirectoryResult> {
    const all = events.filter(event => typeof event.id === 'string' && event.id
        && (event.is_archived || event.level === 0) && (event.is_locked || !options.state?.staleEventIds?.includes(event.id)));
    if (!all.length) {return { text: '', truncated: false, total: 0, shown: 0, tokens: 0 };}
    const config = options.config || {};
    const full = config.mode === 'full';
    const maxRecords = full ? 0 : Number.isFinite(config.maxRecords) ? Math.max(0, Math.floor(config.maxRecords!)) : 200;
    const maxTokens = full ? 0 : Number.isFinite(config.maxTokens) ? Math.max(0, Math.floor(config.maxTokens!)) : 6000;
    const limit = maxRecords || all.length;
    let candidates = all;
    if (!full && (all.length > limit || (maxTokens > 0 && Boolean(options.query)))) {
        const scorer = new KeywordScorer(options.query || '', options.state ? storyRetrievalContext(options.state, options.query || '') : '');
        all.forEach(event => scorer.observe(event));
        const related = options.state ? new Set(relevantObligations(options.state, options.query || '').flatMap(item => item.eventIds)) : new Set<string>();
        const ranked = all.map(event => scorer.score(event) || { id: event.id, summary: event.summary, node: event, keywordScore: related.has(event.id) ? 0.6 : 0 });
        ranked.sort(compareScoredEvents);
        const chosen = new Map<string, EventNode>();
        const relatedLimit = Math.max(1, Math.floor(limit * 0.7));
        ranked.filter(item => (item.keywordScore || 0) > 0).slice(0, relatedLimit).forEach(item => chosen.set(item.id, item.node!));
        const chronological = [...all].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
        const recentLimit = Math.max(1, Math.floor(limit * 0.2));
        chronological.slice(-recentLimit).reverse().forEach(event => {if (chosen.size < limit) {chosen.set(event.id, event);}});
        const remaining = limit - chosen.size;
        for (let i = 0; i < remaining; i++) {
            const event = chronological[Math.floor(i * chronological.length / Math.max(1, remaining))];
            chosen.set(event.id, event);
        }
        for (const item of ranked) {if (chosen.size >= limit) {break;} chosen.set(item.id, item.node!);}
        candidates = [...chosen.values()];
    }
    const record = (event: EventNode) => {
        const kv = event.structured_kv;
        const roles = list(kv?.role, full ? Infinity : 10), locations = list(kv?.location, full ? Infinity : 10);
        const attrs = [`id="${xml(event.id)}"`, `event="${xml(full ? kv?.event : clip(kv?.event, 160))}"`,
            roles ? `role="${xml(roles)}"` : '', locations ? `location="${xml(locations)}"` : '',
            typeof kv?.time_anchor === 'string' && kv.time_anchor.trim() ? `time_anchor="${xml(full ? kv.time_anchor : clip(kv.time_anchor, 100))}"` : '',
            kv?.causality ? `causality="${xml(full ? kv.causality : clip(kv.causality, 200))}"` : '',
            !event.is_archived ? `score_status="${(Number.isFinite(event.significance_score) ? event.significance_score : 0.5).toFixed(2)}"` : ''].filter(Boolean);
        if (options.state?.staleEventIds?.includes(event.id)) {attrs.push('source_status="changed"');}
        return `    <record ${attrs.join(' ')}/>`;
    };
    const records = candidates.map(record);
    const costs = maxTokens ? records.map(text => WorldbookMetricsService.estimateTokens(text)) : records.map(() => 0);
    const selected: EventNode[] = [];
    let tokens = maxTokens ? WorldbookMetricsService.estimateTokens('<agentic_index><directory_status/><active_memory></active_memory><archived_summary></archived_summary></agentic_index>') : 0;
    for (const [index, event] of candidates.entries()) {
        if (selected.length >= limit) {break;}
        if (maxTokens && tokens + costs[index] > maxTokens) {continue;}
        selected.push(event); tokens += costs[index];
    }
    const render = () => {
        const chronological = [...selected].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
        const truncated = selected.length < all.length;
        const lines = ['<agentic_index>', `  <directory_status truncated="${truncated}" lookup_allowed="${truncated && config.allowLookup !== false}" total="${all.length}" shown="${selected.length}"/>`];
        for (const [tag, archive] of [['active_memory', false], ['archived_summary', true]] as const) {
            const items = chronological.filter(event => Boolean(event.is_archived) === archive);
            if (items.length) {lines.push(`  <${tag}>`, ...items.map(record), `  </${tag}>`);}
        }
        lines.push('</agentic_index>'); return lines.join('\n');
    };
    let text = render();
    // 对整个目录计数，最多校正三次，避免逐条记录请求宿主 tokenizer。
    for (let attempt = 0; maxTokens && attempt < 3; attempt++) {
        const measured = await WorldbookMetricsService.countTokens(text);
        tokens = Number.isFinite(measured) && measured >= 0 ? measured : WorldbookMetricsService.estimateTokens(text);
        if (tokens <= maxTokens) {break;}
        if (!selected.length || attempt === 2) {text = ''; selected.length = 0; tokens = 0; break;}
        selected.length = Math.max(0, selected.length - Math.max(1, Math.ceil(selected.length * (1 - maxTokens / tokens))));
        text = render();
    }
    return { text, truncated: selected.length < all.length, total: all.length, shown: selected.length, tokens };
}

let directories = new WeakMap<EventNode[], Map<string, { tokenizer: unknown; result: Promise<AgenticDirectoryResult> }>>();
export function clearAgenticDirectoryCache(): void {directories = new WeakMap();}
export function buildAgenticDirectory(events: EventNode[], options: AgenticDirectoryOptions = {}): Promise<AgenticDirectoryResult> {
    if (!options.cacheKey) {return createDirectory(events, options);}
    const key = JSON.stringify([options.cacheKey, options.query, options.config, options.state?.staleEventIds,
        options.state ? storyRetrievalContext(options.state, options.query || '') : '',
        options.state ? relevantObligations(options.state, options.query || '').flatMap(item => item.eventIds) : []]);
    const tokenizer = (window.SillyTavern?.getContext?.() as any)?.getTokenCountAsync;
    let cache = directories.get(events);
    if (!cache) {cache = new Map(); directories.set(events, cache);}
    const old = cache.get(key); if (old && old.tokenizer === tokenizer) {return old.result;}
    const result = createDirectory(events, options);
    cache.set(key, { tokenizer, result });
    if (cache.size > 4) {cache.delete(cache.keys().next().value!);}
    result.catch(() => {if (cache!.get(key)?.result === result) {cache!.delete(key);}});
    return result;
}
