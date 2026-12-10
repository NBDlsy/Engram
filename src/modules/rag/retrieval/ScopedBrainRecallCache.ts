import type { BrainRecallConfig } from '@/config/types/rag';
import type { EntityNode, EventNode } from '@/data/types/graph';
import { getEventSource } from '@/data/EventIdentity';
import { getCurrentChatId, getSTContext } from '@/integrations/tavern/core/context';
import { PersistentLogStore } from '@/core/logger/PersistentLogStore';
import { BrainRecallCache, type MemorySlot, type RecallCandidate } from './BrainRecallEngine';
import type { RecallCorpus } from './RecallCorpusCache';

export interface StoredBrainState {
    version: 1;
    id: string;
    round: number;
    slots: MemorySlot[];
    fingerprints: Record<string, string>;
    throughFloor: number;
    sourceSignature: string;
    savedAt: number;
}

interface CacheEntry {
    id: string;
    cache: BrainRecallCache;
    loaded: boolean;
    dirty: boolean;
    deleted: boolean;
    loading?: Promise<void>;
    forgotten: Set<string>;
    fingerprints: Map<string, string>;
    source?: Pick<StoredBrainState, 'throughFloor' | 'sourceSignature'>;
    nodes?: Map<string, EventNode | EntityNode>;
}

const keyOf = (category: string, id: string) => `${category}:${id}`;
const cancelled = () => Object.assign(new Error('UserCancelled'), { isCancellation: true });

function source(throughFloor = getSTContext()?.chat.length || 0) {
    const chat = getSTContext()?.chat || [];
    return { throughFloor, sourceSignature: getEventSource('chat', [0, throughFloor], JSON.stringify(
        chat.slice(0, throughFloor).map(message => [message.mes, message.is_user, Boolean(message.is_system), message.name, message.send_date ?? null])
    )).fingerprint };
}

function fingerprint(node: EventNode | EntityNode): string {
    const fields = 'summary' in node
        ? [node.summary, node.structured_kv, node.source, node.source_range, node.level, node.parent_id, node.timestamp,
            node.significance_score, node.is_archived, node.is_locked]
        : [node.name, node.type, node.aliases, node.description, node.profile, node.is_archived, node.is_locked];
    return getEventSource('chat', [0, 0], JSON.stringify(fields)).fingerprint;
}

/** 内存仅缓存 3 个聊天；独立本地库按聊天保存最近 100 份状态。 */
export class ScopedBrainRecallCache {
    private entries = new Map<string, CacheEntry>();
    private detached?: BrainRecallCache;

    constructor(private readonly storage = new PersistentLogStore<StoredBrainState>('brain', 100)) {}

    private entry(id: string): CacheEntry {
        let entry = this.entries.get(id);
        if (!entry) {
            entry = { id, cache: new BrainRecallCache(), loaded: false, dirty: false, deleted: false,
                forgotten: new Set(), fingerprints: new Map() };
        }
        this.entries.delete(id);
        this.entries.set(id, entry);
        while (this.entries.size > 3) {
            const oldest = this.entries.keys().next().value!;
            const previous = this.entries.get(oldest)!;
            void this.saveEntry(previous);
            this.entries.delete(oldest);
        }
        return entry;
    }

    private active(): { cache: BrainRecallCache; entry?: CacheEntry } {
        const chatId = getCurrentChatId();
        if (!chatId) {return { cache: this.detached ||= new BrainRecallCache() };}
        const entry = this.entry(chatId);
        return { cache: entry.cache, entry };
    }

    /** 恢复与校验不推进轮次；候选检索和宏注入均可先调用此方法。 */
    async prepare(chatId: string, corpus: Pick<RecallCorpus, 'events' | 'entities'>, canApply = () => true): Promise<void> {
        const initialSource = source();
        const entry = this.entry(chatId);
        const current = () => {
            const now = source();
            return !entry.deleted && this.entries.get(chatId) === entry
                && getCurrentChatId() === chatId && canApply()
                && now.sourceSignature === initialSource.sourceSignature && now.throughFloor === initialSource.throughFloor;
        };
        if (!current()) {throw cancelled();}
        if (!entry.loaded) {
            entry.loading ||= this.storage.get(chatId, isStoredBrainState).then(saved => {
                if (!entry.deleted && !entry.dirty && saved?.id === chatId) {
                    entry.cache.restoreState(saved);
                    entry.source = { throughFloor: saved.throughFloor, sourceSignature: saved.sourceSignature };
                    entry.fingerprints = new Map(Object.entries(saved.fingerprints));
                    entry.forgotten.forEach(id => entry.cache.forget(id));
                }
                entry.loaded = true;
            });
            await entry.loading;
        }
        if (!current()) {throw cancelled();}
        let changed = entry.forgotten.size > 0;
        if (entry.source && ((getSTContext()?.chat.length || 0) < entry.source.throughFloor
            || source(entry.source.throughFloor).sourceSignature !== entry.source.sourceSignature)) {
            entry.cache.hardReset();
            entry.fingerprints.clear();
            changed = true;
        }
        const nodes = new Map<string, EventNode | EntityNode>([
            ...corpus.events.map(node => [keyOf('event', node.id), node] as const),
            ...corpus.entities.map(node => [keyOf('entity', node.id), node] as const),
        ]);
        for (const slot of entry.cache.getShortTermSnapshot()) {
            const key = keyOf(slot.category, slot.id), node = nodes.get(key);
            const hash = node && fingerprint(node), previous = entry.fingerprints.get(key);
            if (!hash || (previous && previous !== hash)) {
                entry.cache.forget(slot.id);
                entry.fingerprints.delete(key);
                changed = true;
            } else {entry.fingerprints.set(key, hash);}
        }
        entry.forgotten.clear();
        entry.source = initialSource;
        entry.nodes = nodes;
        if (changed) {await this.saveEntry(entry);}
        if (!current()) {throw cancelled();}
    }

    private saveEntry(entry: CacheEntry): Promise<void> {
        if (entry.deleted || !entry.loaded || !entry.source || !entry.nodes) {return Promise.resolve();}
        const state = entry.cache.exportState();
        const fingerprints: Record<string, string> = {};
        state.slots = state.slots.filter(slot => {
            const key = keyOf(slot.category, slot.id), node = entry.nodes!.get(key);
            if (!node) {return false;}
            fingerprints[key] = fingerprint(node);
            return true;
        });
        entry.fingerprints = new Map(Object.entries(fingerprints));
        return this.storage.save({ version: 1, id: entry.id, ...state, fingerprints, ...entry.source, savedAt: Date.now() }, true);
    }

    async persist(chatId: string, canApply = () => true): Promise<void> {
        if (chatId !== getCurrentChatId() || !canApply()) {throw cancelled();}
        const entry = this.entries.get(chatId);
        if (entry) {await this.saveEntry(entry); entry.forgotten.clear();}
    }

    async removeChat(chatId: string): Promise<void> {
        const entry = this.entries.get(chatId);
        if (entry) {entry.deleted = true; entry.cache.hardReset();}
        this.entries.delete(chatId);
        await this.storage.remove(chatId);
    }

    setConfig(config: BrainRecallConfig): void {this.active().cache.setConfig(config);}
    getConfig(): BrainRecallConfig {return this.active().cache.getConfig();}
    getCurrentRound(): number {return this.active().cache.getCurrentRound();}
    getShortTermSnapshot(): MemorySlot[] {return this.active().cache.getShortTermSnapshot();}
    nextRound(): void {
        const { cache, entry } = this.active();
        if (entry) {entry.dirty = true;}
        cache.nextRound();
    }
    process(candidates: RecallCandidate[]): MemorySlot[] {
        const { cache, entry } = this.active();
        if (entry) {entry.dirty = true;}
        return cache.process(candidates);
    }
    decayBomb(): void {
        const { cache, entry } = this.active();
        if (entry) {entry.dirty = true;}
        cache.decayBomb();
        if (entry) {void this.saveEntry(entry);}
    }
    forget(id: string, persist = true): void {
        const { cache, entry } = this.active();
        cache.forget(id);
        if (entry) {entry.forgotten.add(id); if (persist) {void this.saveEntry(entry);}}
    }
    hardReset(): void {
        const { cache, entry } = this.active();
        cache.hardReset();
        if (entry) {
            entry.dirty = true;
            entry.loaded = true;
            entry.fingerprints.clear();
            void this.storage.remove(entry.id);
        }
    }
}

function isStoredBrainState(value: unknown): value is StoredBrainState {
    if (!value || typeof value !== 'object') {return false;}
    const state = value as StoredBrainState;
    return state.version === 1 && typeof state.id === 'string' && state.id.length > 0
        && Number.isSafeInteger(state.round) && state.round >= 0 && state.round <= 1_000_000_000
        && Number.isSafeInteger(state.throughFloor) && state.throughFloor >= 0
        && typeof state.sourceSignature === 'string' && /^[a-f0-9]{64}$/.test(state.sourceSignature)
        && Number.isFinite(state.savedAt) && !!state.fingerprints && typeof state.fingerprints === 'object'
        && Array.isArray(state.slots) && state.slots.length <= 512 && state.slots.every(slot => slot
            && typeof slot.id === 'string' && typeof slot.label === 'string'
            && ['event', 'entity'].includes(slot.category) && ['working', 'shortTerm'].includes(slot.tier)
            && [slot.embeddingStrength, slot.rerankStrength, slot.finalScore].every(number => Number.isFinite(number))
            && [slot.firstRound, slot.lastRound, slot.recallCount, slot.consecutiveWorkingCount]
                .every(number => Number.isSafeInteger(number) && number >= 0 && number <= state.round + 1)
            && slot.firstRound <= slot.lastRound && slot.lastRound <= state.round
            && typeof state.fingerprints[keyOf(slot.category, slot.id)] === 'string');
}
