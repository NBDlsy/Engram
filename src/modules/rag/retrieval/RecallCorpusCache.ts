import Dexie, { RangeSet, type ObservabilitySet } from 'dexie';
import type { ChatDatabase } from '@/data/db';
import type { EntityNode, EventNode } from '@/data/types/graph';
import { getEventSource } from '@/data/EventIdentity';
import { EntityRelationRecall } from './EntityRelations';
import { KeywordScorer } from './KeywordScorer';
import { KeywordIndex, type KeywordIndexLookup, type KeywordSources } from './KeywordIndex';

export interface RecallCorpus {
    events: EventNode[];
    entities: EntityNode[];
    revision: string;
    contentSignature: string;
    generation: number;
    entityRecall: EntityRelationRecall;
    scorers: Map<string, KeywordScorer>;
    keywordIndex?: KeywordIndex;
}
interface CachedCorpus { db: ChatDatabase; corpus: RecallCorpus }
export interface CorpusUpdate { mode: 'cached' | 'incremental' | 'full'; changedEvents: number; changedEntities: number }
export interface KeywordIndexStats { mode: 'index' | 'scan'; totalEvents: number; candidateEvents: number; fallbackEvents: number; update: CorpusUpdate }
interface PendingChanges { full: boolean; events: Set<string>; entities: Set<string> }

/** 每聊天最多一个快照，保存 3 个聊天；写入、导入和其他标签页的修改使索引失效。 */
class RecallCorpusCache {
    private entries = new Map<string, CachedCorpus>();
    private generations = new Map<string, number>();
    private pending = new Map<string, PendingChanges>();
    private epoch = 0;

    constructor() {
        Dexie.on('storagemutated', parts => this.changed(parts));
    }

    private changed(parts: ObservabilitySet): void {
        if (parts.all) {for (const name of this.generations.keys()) {this.mark(name, { full: true, events: new Set(), entities: new Set() });} return;}
        for (const name of this.generations.keys()) {
            const change: PendingChanges = { full: false, events: new Set(), entities: new Set() };
            let affected = false;
            for (const table of ['events', 'entities'] as const) {
                const prefix = `idb://${name}/${table}/`;
                if (!Object.keys(parts).some(key => key.startsWith(prefix))) {continue;}
                affected = true;
                const trees = [parts[prefix], parts[prefix + ':dels']].filter(Boolean);
                if (!trees.length) {change.full = true;}
                for (const tree of trees) {
                    for (const range of RangeSet(tree)) {
                        if (typeof range.from !== 'string' || range.from !== range.to) {change.full = true; break;}
                        change[table].add(range.from);
                        if (change[table].size > 512) {change.full = true; break;}
                    }
                }
            }
            if (affected) {this.mark(name, change);}
        }
    }

    private mark(name: string, change: PendingChanges): void {
        const previous = this.pending.get(name);
        if (previous) {
            change.full ||= previous.full;
            previous.events.forEach(id => change.events.add(id)); previous.entities.forEach(id => change.entities.add(id));
        }
        if (change.events.size + change.entities.size > 512) {change.full = true; change.events.clear(); change.entities.clear();}
        this.pending.set(name, change); this.generations.set(name, (this.generations.get(name) || 0) + 1);
    }

    invalidate(name?: string): void {
        if (!name) {this.entries.clear(); this.generations.clear(); this.pending.clear(); this.epoch++; return;}
        this.mark(name, { full: true, events: new Set(), entities: new Set() });
    }

    async read(db: ChatDatabase): Promise<{ corpus: RecallCorpus; cacheHit: boolean; update: CorpusUpdate }> {
        if (!this.generations.has(db.name)) {this.generations.set(db.name, 0);}
        const epoch = this.epoch, generation = this.generations.get(db.name) || 0;
        const revision = String((await db.meta.get('syncRevision'))?.value || '');
        const cached = this.entries.get(db.name), dirty = this.pending.get(db.name);
        const countsMatch = !revision && cached ? (await db.events.count()) === cached.corpus.events.length
            && (await db.entities.count()) === cached.corpus.entities.length : true;
        if (!dirty && cached?.db === db && cached.corpus.revision === revision && countsMatch) {
            this.entries.delete(db.name); this.entries.set(db.name, cached);
            return { corpus: cached.corpus, cacheHit: true, update: { mode: 'cached', changedEvents: 0, changedEntities: 0 } };
        }
        // 未收到通知但版本改变、范围删除或批量导入时，完整读取作为兜底。
        const committed = cached?.db === db && dirty && !dirty.full ? db.getCommittedChanges?.(cached.corpus.revision, revision) : undefined;
        let incremental = Boolean(committed && !committed.full && countsMatch);
        const eventIds = incremental ? [...new Set([...dirty!.events, ...committed!.eventIds])] : [],
            entityIds = incremental ? [...new Set([...dirty!.entities, ...committed!.entityIds])] : [];
        if (eventIds.length + entityIds.length > 512) {incremental = false;}
        let snapshot = await db.transaction('r', db.events, db.entities, db.meta, async () => ({
            events: incremental ? await db.events.bulkGet(eventIds) : await db.events.toArray(),
            entities: incremental ? await db.entities.bulkGet(entityIds) : await db.entities.toArray(),
            revision: String((await db.meta.get('syncRevision'))?.value || '')
        }));
        // 元数据读取与快照事务之间可能有新的提交；部分主键不足以覆盖新版本。
        if (incremental && snapshot.revision !== revision) {
            incremental = false;
            snapshot = await db.transaction('r', db.events, db.entities, db.meta, async () => ({
                events: await db.events.toArray(), entities: await db.entities.toArray(),
                revision: String((await db.meta.get('syncRevision'))?.value || ''),
            }));
        }
        const eventChanges = eventIds.map((id, index) => ({ id, value: snapshot.events[index] }));
        const entityChanges = entityIds.map((id, index) => ({ id, value: snapshot.entities[index] }));
        const merge = <T extends { id: string }>(old: T[], changes: { id: string; value?: T }[]): T[] => {
            if (!changes.length) {return old;}
            const map = new Map(old.map(value => [value.id, value]));
            changes.forEach(change => change.value ? map.set(change.id, change.value) : map.delete(change.id));
            return [...map.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        };
        const events = incremental ? merge(cached!.corpus.events, eventChanges) : snapshot.events.filter((event): event is EventNode => Boolean(event));
        const entities = incremental ? merge(cached!.corpus.entities, entityChanges) : snapshot.entities.filter((entity): entity is EntityNode => Boolean(entity));
        let keywordIndex: KeywordIndex | undefined;
        // 仅维护已启用的索引；状态刷新或纯向量模式不会主动构建关键词索引。
        try {keywordIndex = incremental && cached!.corpus.keywordIndex ? eventChanges.length ? cached!.corpus.keywordIndex.withChanges(eventChanges) : cached!.corpus.keywordIndex : undefined;}
        catch {keywordIndex = undefined;}
        const contentSignature = getEventSource('chat', [0, events.length], JSON.stringify([
            events.map(event => [event.id, event.summary, event.structured_kv, event.source, event.source_range, event.level, event.is_archived, event.is_locked]),
            entities.map(entity => [entity.id, entity.name, entity.type, entity.aliases, entity.profile])
        ])).fingerprint;
        const corpus: RecallCorpus = { events, entities, revision: snapshot.revision, contentSignature, generation, keywordIndex,
            entityRecall: incremental ? entityChanges.length ? cached!.corpus.entityRecall.withChanges(entityChanges, entities) : cached!.corpus.entityRecall : new EntityRelationRecall(entities),
            scorers: incremental && !eventChanges.length ? cached!.corpus.scorers : new Map() };
        if (this.epoch === epoch && (this.generations.get(db.name) || 0) === generation) {
            this.entries.delete(db.name); this.entries.set(db.name, { db, corpus }); this.pending.delete(db.name);
            if (this.entries.size > 3) {
                const oldest = this.entries.keys().next().value!;
                this.entries.delete(oldest); this.pending.delete(oldest); this.generations.delete(oldest);
            }
        }
        return { corpus, cacheHit: false, update: { mode: incremental ? 'incremental' : 'full', changedEvents: incremental ? eventIds.length : events.length,
            changedEntities: incremental ? entityIds.length : entities.length } };
    }

    /** 调用方只提交了派生状态元数据时，复用事件/实体索引；内容写入仍由观察器失效。 */
    metadataCommitted(db: ChatDatabase, previousRevision: string, committedRevision: string): void {
        const cached = this.entries.get(db.name);
        if (!cached || cached.db !== db || this.pending.has(db.name) || cached.corpus.revision !== previousRevision) {return;}
        const generation = cached.corpus.generation;
        if (this.entries.get(db.name) === cached && (this.generations.get(db.name) || 0) === generation) {
            cached.corpus.revision = committedRevision;
        }
    }

    lookup(corpus: RecallCorpus, sources: KeywordSources): KeywordIndexLookup & { mode: 'index' | 'scan' } {
        try {
            corpus.keywordIndex ||= new KeywordIndex(corpus.events);
            return { ...corpus.keywordIndex.lookup(sources), mode: 'index' };
        }
        catch { /* 索引异常时完整扫描，保持原召回路径。 */ }
        const events = corpus.events.filter(event => event.is_archived);
        return { events, total: events.length, fallbackCount: events.length, mode: 'scan' };
    }

    scorer(corpus: RecallCorpus, current: string, recent: string, background: string, enhanced: string, candidates?: EventNode[], totalDocuments?: number): KeywordScorer {
        const key = JSON.stringify([current, recent, background, enhanced]);
        const cached = corpus.scorers.get(key);
        if (cached) {return cached;}
        const scorer = new KeywordScorer(current, recent, background, enhanced);
        const lookup = candidates ? { events: candidates, total: totalDocuments ?? corpus.events.filter(event => event.is_archived).length }
            : this.lookup(corpus, { current, recent, background, enhanced });
        lookup.events.forEach(event => scorer.observe(event));
        scorer.setDocumentCount(lookup.total);
        corpus.scorers.set(key, scorer);
        if (corpus.scorers.size > 8) {corpus.scorers.delete(corpus.scorers.keys().next().value!);}
        return scorer;
    }
}
export const recallCorpusCache = new RecallCorpusCache();
