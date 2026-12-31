import type { EventNode } from '@/data/types/graph';
import { extractRecallTerms, matchKey, isGenericRecallTerm } from '@/modules/memory/EntityScanner';
export { isGenericRecallTerm } from '@/modules/memory/EntityScanner';
import type { ScoredEvent } from './HybridScorer';

export type KeywordSource = 'current' | 'recent' | 'background' | 'enhanced';
export interface KeywordMatchEvidence {
    roles: string[];
    locations: string[];
    topics: string[];
    summaryTerms: string[];
    titleExact: boolean;
    timeAnchorMatch: boolean;
}
export interface KeywordEvidence {
    source: KeywordSource;
    current: KeywordMatchEvidence;
    recent: KeywordMatchEvidence;
    background: KeywordMatchEvidence;
    enhanced: KeywordMatchEvidence;
}

function strings(value: unknown): string[] {
    return Array.isArray(value) ? [...new Set(value.filter((item): item is string =>
        typeof item === 'string' && Boolean(item.trim())).map(item => item.trim()))] : [];
}
function matchCount(evidence: KeywordMatchEvidence): number {
    return evidence.roles.length + evidence.locations.length + evidence.topics.length + evidence.summaryTerms.length
        + Number(evidence.timeAnchorMatch);
}

/** 先统计匹配文档的查询词频，再沿用分层评分；完整库文档数可由倒排索引提供。 */
export class KeywordScorer {
    private sources: Record<KeywordSource, { text: string; terms: string[] }>;
    private frequencies = new Map<string, number>();
    private documentCount = 0;

    constructor(current: string, recent = '', background = '', enhanced = '') {
        this.sources = Object.fromEntries(Object.entries({ current, recent, background, enhanced })
            .map(([source, text]) => [source, { text, terms: extractRecallTerms(text) }])) as typeof this.sources;
    }

    private evidence(source: KeywordSource, event: EventNode): KeywordMatchEvidence {
        const { text, terms } = this.sources[source];
        const kv = event.structured_kv;
        const title = typeof kv?.event === 'string' ? kv.event.trim() : '';
        const topicText = [title, ...(strings(kv?.logic)), typeof kv?.causality === 'string' ? kv.causality : ''].join(' ');
        const roles = strings(kv?.role).filter(key => matchKey(text, key, true));
        const locations = strings(kv?.location).filter(key => matchKey(text, key, true));
        const metadata = new Set(terms.filter(term => [...roles, ...locations].some(key => matchKey(key, term, true))));
        const topics = terms.filter(term => !metadata.has(term) && matchKey(topicText, term, true));
        const summaryTerms = terms.filter(term => !metadata.has(term) && !topics.includes(term)
            && matchKey(event.summary || '', term, true));
        const anchor = typeof kv?.time_anchor === 'string' ? kv.time_anchor.trim() : '';
        return { roles, locations, topics, summaryTerms,
            titleExact: [...title].length >= 2 && matchKey(text, title, true),
            timeAnchorMatch: [...anchor].length >= 4 && matchKey(text, anchor, true) };
    }

    observe(event: EventNode): void {
        this.documentCount += 1;
        const keys = new Set<string>();
        for (const source of Object.keys(this.sources) as KeywordSource[]) {
            const evidence = this.evidence(source, event);
            [...evidence.roles, ...evidence.locations, ...evidence.topics, ...evidence.summaryTerms]
                .forEach(key => keys.add(key.toLowerCase()));
        }
        keys.forEach(key => this.frequencies.set(key, (this.frequencies.get(key) || 0) + 1));
    }

    /** 倒排候选之外的文档没有命中，但仍属于原始词频统计的完整分母。 */
    setDocumentCount(count: number): void {
        if (Number.isInteger(count) && count >= this.documentCount) {this.documentCount = count;}
    }

    private specificity(key: string): number {
        const df = this.frequencies.get(key.toLowerCase()) || 1;
        if (df === 1) {return isGenericRecallTerm(key) ? 0.32 : 0.8;}
        const rarity = 0.35 + 0.65 * Math.log((this.documentCount + 1) / (df + 1)) / Math.log(Math.max(2, this.documentCount + 1));
        return Math.max(0.15, Math.min(1, rarity)) * (isGenericRecallTerm(key) ? 0.4 : 1);
    }

    score(event: EventNode): ScoredEvent | undefined {
        const evidence = Object.fromEntries((Object.keys(this.sources) as KeywordSource[])
            .map(source => [source, this.evidence(source, event)])) as Omit<KeywordEvidence, 'source'>;
        const source = (['current', 'recent', 'background', 'enhanced'] as KeywordSource[])
            .find(key => matchCount(evidence[key]) > 0 || evidence[key].titleExact);
        if (!source) {return undefined;}
        const hit = evidence[source];
        const metadata = [...hit.roles, ...hit.locations];
        const base: Record<KeywordSource, number> = { current: 0.4, recent: 0.26, background: 0.16, enhanced: 0.12 };
        const cap: Record<KeywordSource, number> = { current: 0.96, recent: 0.52, background: 0.39, enhanced: 0.34 };
        const specificEnhanced = (hit: KeywordMatchEvidence) => hit.titleExact || hit.timeAnchorMatch
            || [...hit.locations, ...hit.topics, ...hit.summaryTerms]
                .some(key => !isGenericRecallTerm(key) && this.specificity(key) >= 0.6);
        // 主来源和增强证据共用同一评分，不创建第二套检索或降低最终筛选阈值。
        const evidenceScore = (source: KeywordSource, hit: KeywordMatchEvidence) => {
            const metadata = [...hit.roles, ...hit.locations];
            const metadataStrength = metadata.reduce((sum, key) => sum + this.specificity(key), 0);
            const topicStrength = hit.topics.reduce((sum, key) => sum + this.specificity(key), 0);
            const summaryStrength = hit.summaryTerms.reduce((sum, key) => sum + this.specificity(key), 0);
            let strength = (metadata.length ? 0.12 : 0) + Math.min(0.18, metadataStrength * 0.1)
                + Math.min(0.25, topicStrength * 0.12) + Math.min(0.09, summaryStrength * 0.035)
                + (hit.titleExact ? 0.2 : 0) + (hit.timeAnchorMatch ? 0.08 : 0) + (hit.roles.length && hit.locations.length ? 0.08 : 0);
            // 常见摘要词不靠堆积数量跨过阈值，独有物品等具体词仍可形成有效候选。
            const summaryOnly = !metadata.length && !hit.topics.length && !hit.titleExact && !hit.timeAnchorMatch;
            if (summaryOnly) {
                const specificities = hit.summaryTerms.map(key => this.specificity(key));
                strength = Math.min(0.14, Math.max(0, ...specificities) * 0.1
                    + specificities.filter(value => value >= 0.6).length * 0.015);
            }
            // 只有具体增强证据采用近期基础权重；泛词和仅人物命中仍沿用原有低权重。
            const explicitEvidence = source === 'enhanced' && specificEnhanced(hit);
            const sourceBase = explicitEvidence ? base.recent : base[source];
            return Math.min(cap[source], (summaryOnly && !explicitEvidence ? sourceBase - 0.15 : sourceBase) + strength);
        };
        // 共同人物可能让多条事件的主来源同分，但不能因此丢掉增强查询/近期对话的具体剧情。
        // 只补充主来源尚未命中的地点、主题、摘要、标题及时间锚点；重复人物不重复加分。
        const primaryKeys = new Set([...metadata, ...hit.topics, ...hit.summaryTerms].map(key => key.toLowerCase()));
        const supplementalStrength = (support: KeywordMatchEvidence) => {
            const novelStrength = (keys: string[]) => keys.filter(key => !primaryKeys.has(key.toLowerCase()))
                .reduce((sum, key) => sum + this.specificity(key), 0);
            return Math.min(0.12, Math.min(0.09, novelStrength([...support.locations, ...support.topics]) * 0.06)
                + Math.min(0.035, novelStrength(support.summaryTerms) * 0.025)
                + (support.titleExact && !hit.titleExact ? 0.08 : 0)
                + (support.timeAnchorMatch && !hit.timeAnchorMatch ? 0.04 : 0));
        };
        // 模型增强词比普通近期背景更能定位具体事件；更早背景不参与补分，仍保留原来源优先级与上限。
        const recentBonus = source === 'current' ? supplementalStrength(evidence.recent) * 0.5 : 0;
        const enhancedBonus = source === 'current' || source === 'recent' ? supplementalStrength(evidence.enhanced) : 0;
        const primaryScore = Math.min(cap[source], evidenceScore(source, hit) + Math.max(recentBonus, enhancedBonus));
        // 同一具体词也出现在近期/历史背景时，来源优先级不能覆盖已确认的增强证据；
        // 取较高证据分而非叠加，增强证据仍受 0.34 上限限制，来源标签和本轮优先级保持不变。
        const enhancedScore = specificEnhanced(evidence.enhanced) ? evidenceScore('enhanced', evidence.enhanced) : primaryScore;
        const keywordScore = Math.max(primaryScore, enhancedScore);
        const describe = (label: string, hits: KeywordMatchEvidence) => {
            const parts = [hits.roles.length ? `人物 ${hits.roles.join('、')}` : '',
                hits.locations.length ? `地点 ${hits.locations.join('、')}` : '',
                hits.topics.length ? `主题 ${hits.topics.slice(0, 6).join('、')}` : '',
                hits.summaryTerms.length ? `摘要 ${hits.summaryTerms.slice(0, 4).join('、')}` : '',
                hits.titleExact ? '事件标题完整匹配' : '', hits.timeAnchorMatch ? '固定时间锚点匹配' : ''].filter(Boolean);
            return parts.length ? `${label}：${parts.join('；')}` : '';
        };
        return { id: event.id, summary: event.summary, node: event, keywordScore,
            keywordMatches: Object.values(evidence).reduce((sum, hits) => sum + matchCount(hits), 0),
            keywordCurrentMatches: matchCount(evidence.current), keywordRecentMatches: matchCount(evidence.recent),
            keywordEvidence: { source, ...evidence },
            reason: [describe('本轮', evidence.current), describe('最近背景', evidence.recent),
                source === 'background' ? describe('历史背景', evidence.background) : '',
                source === 'enhanced' || enhancedBonus > 0 || enhancedScore > primaryScore ? describe('增强查询', evidence.enhanced) : ''].filter(Boolean).join('；') };
    }
}
