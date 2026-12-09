import type { EntityNode, EntityRelation } from '@/data/types/graph';
import { extractRecallTerms, getEntityAliases, matchKey } from '@/modules/memory/EntityScanner';
import { isGenericRecallTerm, type KeywordSource } from './KeywordScorer';

export interface KeywordEntityCandidate {
    id: string;
    score: number;
    source: KeywordSource | 'relation';
    reason: string;
    reliable: boolean;
}
export interface RelationTrace {
    seedId: string;
    seedName: string;
    targetId?: string;
    targetName: string;
    type: string;
    score?: number;
    status: 'expanded' | 'skipped';
    reason: string;
}

/** 只在读取时归一化，兼容对象、数组和旧的字符串关系，不改写实体存储。 */
export function normalizeEntityRelations(value: unknown): EntityRelation[] {
    if (!value || typeof value !== 'object') {return [];}
    const entries = Array.isArray(value) ? value.map(item => ['', item] as const) : Object.entries(value);
    const relations: EntityRelation[] = [];
    for (const [key, raw] of entries) {
        if (!raw || (typeof raw !== 'object' && typeof raw !== 'string')) {continue;}
        const data: Record<string, unknown> = typeof raw === 'object' ? raw as Record<string, unknown> : { type: raw };
        const target = typeof data.target === 'string' ? data.target.trim() : key.trim();
        if (!target) {continue;}
        relations.push({ target, type: typeof data.type === 'string' ? data.type.trim() : '',
            description: typeof data.description === 'string' ? data.description.trim() : undefined });
    }
    return relations;
}

function addName(index: Map<string, Set<string>>, name: string, id: string): void {
    const key = name.toLowerCase().trim();
    if (!key) {return;}
    if (!index.has(key)) {index.set(key, new Set());}
    index.get(key)!.add(id);
}
const SOURCE_SCORES: Record<KeywordSource, number> = { current: 0.9, recent: 0.78, background: 0.55, enhanced: 0.45 };
const SOURCE_LABELS: Record<KeywordSource, string> = { current: '本轮', recent: '最近背景', background: '历史背景', enhanced: '增强查询' };
const RELATION_WORDS: Record<string, string[]> = {
    friend: ['朋友', '同伴'], ally: ['盟友', '同伴'], enemy: ['敌人', '仇人'],
    master: ['师父', '师傅', '老师', '主人'], servant: ['仆人', '侍从'],
    father: ['父亲', '爸爸'], mother: ['母亲', '妈妈'], lover: ['恋人', '爱人'],
    belongs_to: ['所属', '组织', '势力'], affiliation: ['所属', '组织', '势力']
};

/** 名称优先于别名，歧义名称不任意覆盖；关联只从本轮或最近背景的可靠命中扩展。 */
export class EntityRelationRecall {
    private names = new Map<string, Set<string>>();
    private aliases = new Map<string, Set<string>>();
    private entityMap: Map<string, EntityNode>;

    constructor(private entities: EntityNode[]) {
        this.entityMap = new Map(entities.map(entity => [entity.id, entity]));
        for (const entity of entities) {
            addName(this.names, entity.name, entity.id);
            getEntityAliases(entity).forEach(alias => addName(this.aliases, alias, entity.id));
        }
    }

    withChanges(changes: { id: string; value?: EntityNode }[], entities: EntityNode[]): EntityRelationRecall {
        const next = new EntityRelationRecall([]);
        next.names = new Map([...this.names].map(([key, ids]) => [key, new Set(ids)]));
        next.aliases = new Map([...this.aliases].map(([key, ids]) => [key, new Set(ids)]));
        next.entityMap = new Map(this.entityMap); next.entities = entities;
        for (const change of changes) {
            const old = next.entityMap.get(change.id);
            if (old) {
                for (const [map, keys] of [[next.names, [old.name]], [next.aliases, getEntityAliases(old)]] as const) {
                    keys.forEach(key => {const normalized = key.toLowerCase().trim(), ids = map.get(normalized);
                        ids?.delete(change.id); if (!ids?.size) {map.delete(normalized);}});
                }
            }
            next.entityMap.delete(change.id);
            if (change.value) {
                next.entityMap.set(change.id, change.value); addName(next.names, change.value.name, change.id);
                getEntityAliases(change.value).forEach(alias => addName(next.aliases, alias, change.id));
            }
        }
        return next;
    }

    private resolve(name: string): { id?: string; ambiguous: boolean } {
        const key = name.toLowerCase().trim();
        const ids = this.names.get(key) || this.aliases.get(key);
        return { id: ids?.size === 1 ? [...ids][0] : undefined, ambiguous: Boolean(ids && ids.size > 1) };
    }

    match(sources: Record<KeywordSource, string>): KeywordEntityCandidate[] {
        const candidates: KeywordEntityCandidate[] = [];
        for (const entity of this.entities) {
            let best: KeywordEntityCandidate | undefined;
            for (const source of ['current', 'recent', 'background', 'enhanced'] as KeywordSource[]) {
                const text = sources[source];
                if (!text) {continue;}
                const nameMatch = this.names.get(entity.name.toLowerCase().trim())?.size === 1
                    && matchKey(text, entity.name, true);
                const alias = nameMatch ? undefined : getEntityAliases(entity).sort((a, b) =>
                    Number(isGenericRecallTerm(a)) - Number(isGenericRecallTerm(b)) || b.length - a.length).find(key =>
                    this.resolve(key).id === entity.id && matchKey(text, key, true));
                if (!nameMatch && !alias) {continue;}
                const key = nameMatch ? entity.name : alias!;
                const reliable = Boolean(nameMatch || (!isGenericRecallTerm(key) && [...key].length >= 2
                    && !/^\/.*\/[gimsuy]*$/.test(key)));
                const candidate: KeywordEntityCandidate = { id: entity.id, score: SOURCE_SCORES[source] - (nameMatch ? 0 : reliable ? 0.04 : 0.25),
                    source, reliable, reason: `${SOURCE_LABELS[source]}${nameMatch ? '名称' : '别名'}命中：${key}` };
                if (!best || candidate.score > best.score) {best = candidate;}
            }
            if (best) {candidates.push(best);}
        }
        return candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    }

    expand(seeds: KeywordEntityCandidate[], query: string, perEntityLimit: number, totalLimit: number): {
        candidates: KeywordEntityCandidate[]; traces: RelationTrace[];
    } {
        const directIds = new Set(seeds.map(seed => seed.id));
        const candidates = new Map<string, KeywordEntityCandidate>();
        const traces: RelationTrace[] = [];
        const terms = extractRecallTerms(query);
        const trace = (item: RelationTrace) => { if (traces.length < 100) {traces.push(item);} };
        for (const seed of seeds) {
            if (!seed.reliable || (seed.source !== 'current' && seed.source !== 'recent')) {continue;}
            const entity = this.entityMap.get(seed.id)!;
            const choices: { candidate: KeywordEntityCandidate; trace: RelationTrace }[] = [];
            const seen = new Set<string>();
            for (const relation of normalizeEntityRelations(entity.profile?.relations)) {
                const resolved = this.resolve(relation.target);
                const detail: RelationTrace = { seedId: seed.id, seedName: entity.name, targetId: resolved.id,
                    targetName: relation.target, type: relation.type, status: 'skipped', reason: '' };
                if (!resolved.id) {
                    trace({ ...detail, reason: resolved.ambiguous ? '目标名称或别名存在歧义' : '目标实体不存在' });
                    continue;
                }
                if (resolved.id === seed.id || directIds.has(resolved.id) || seen.has(resolved.id)) {continue;}
                seen.add(resolved.id);
                const target = this.entityMap.get(resolved.id)!;
                const relationText = [relation.type, relation.description || '', ...(RELATION_WORDS[relation.type.toLowerCase()] || [])].join(' ');
                const related = terms.some(term => matchKey(relationText, term, true));
                const score = Math.min(0.74, seed.score * (related ? 0.82 : 0.72));
                choices.push({ candidate: { id: target.id, score, source: 'relation', reliable: false,
                    reason: `${entity.name} → ${relation.type || '关联'} → ${target.name}${related ? '（符合本轮关系需求）' : ''}` },
                    trace: { ...detail, targetName: target.name, score } });
            }
            choices.sort((a, b) => b.candidate.score - a.candidate.score || a.candidate.id.localeCompare(b.candidate.id));
            for (const [index, choice] of choices.entries()) {
                if (index >= perEntityLimit) {
                    trace({ ...choice.trace, reason: '超过单个实体的关联限额' });
                    continue;
                }
                const old = candidates.get(choice.candidate.id);
                if (!old || choice.candidate.score > old.score) {candidates.set(choice.candidate.id, choice.candidate);}
                trace({ ...choice.trace, status: 'expanded', reason: choice.candidate.reason });
            }
        }
        const selected = [...candidates.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, totalLimit);
        const selectedIds = new Set(selected.map(candidate => candidate.id));
        for (const item of traces) {
            if (item.status === 'expanded' && !selectedIds.has(item.targetId!)) {
                item.status = 'skipped'; item.reason = '超过关联实体总限额';
            }
        }
        return { candidates: selected, traces };
    }
}
