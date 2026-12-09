import { SettingsManager } from '@/config/settings';
import { tryGetDbForChat } from '@/data/db';
import { getEventSource } from '@/data/EventIdentity';
import { getCurrentChatId } from '@/integrations/tavern/core/context';
import { ChatHistoryHelper } from '@/integrations/tavern/chat/chatHistory';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';
import { regexProcessor } from '@/modules/workflow/steps/processing/RegexProcessor';
import { deriveStoryState, formatStoryContext, type StoryMessage, type StoryState, type StoryReplayCheckpoint } from './StoryContext';

const META_KEY = 'story_context';
function messages(throughFloor?: number): StoryMessage[] {
    const chat = window.SillyTavern?.getContext?.()?.chat || [];
    return chat.slice(0, throughFloor ?? chat.length).map((message: { mes?: unknown; content?: unknown; message?: unknown; name?: string; is_user?: boolean; is_system?: boolean }, index: number) => ({
        floor: index + 1, text: typeof (message.mes || message.content || message.message) === 'string' ? String(message.mes || message.content || message.message) : '',
        name: message.name, isUser: Boolean(message.is_user), isSystem: Boolean(message.is_system)
    }));
}
function commonPrefix(a: StoryMessage[], b: StoryMessage[]): number {
    let common = 0;
    while (common < Math.min(a.length, b.length)) {
        const x = a[common], y = b[common];
        if (x.text !== y.text || x.name !== y.name || x.isUser !== y.isUser || x.isSystem !== y.isSystem) {break;}
        common++;
    }
    return common;
}
function signature(source: StoryMessage[], previous?: { source: StoryMessage[]; hashes: string[] }) {
    const common = previous ? commonPrefix(source, previous.source) : 0;
    const hashes = previous ? previous.hashes.slice(0, common) : [];
    for (let index = common; index < source.length; index++) {
        hashes.push(getEventSource('chat', [0, index + 1], JSON.stringify([hashes.at(-1) || '', source[index]])).fingerprint);
    }
    return { hashes, value: hashes.at(-1) || 'empty-story' };
}
function hasFacts(state: StoryState): boolean {
    return Boolean(state.clock || state.scene.location || state.scene.actors.length || state.obligations.length);
}
function validState(value: unknown): value is StoryState {
    const state = value as StoryState | undefined;
    return state?.version === 1 && typeof state.chatId === 'string' && typeof state.signature === 'string'
        && Boolean(state.scene) && Array.isArray(state.scene.actors) && Array.isArray(state.obligations);
}

class StoryContextService {
    private states = new Map<string, { sourceSignature: string; revision: string; state: StoryState;
        source: StoryMessage[]; hashes: string[]; checkpoints: StoryReplayCheckpoint[]; trustedSignature: string;
        rangeHashes: Map<string, string>; formatKey: string; reader: typeof ChatHistoryHelper.getChatHistory }>();

    clear(): void {this.states.clear();}

    async refresh(options: { chatId?: string; throughFloor?: number; persist?: boolean; query?: string } = {}): Promise<{
        state: StoryState; text: string; cacheHit: boolean; stats: StoryReplayStats;
    }> {
        const chatId = options.chatId || getCurrentChatId() || '';
        const config = SettingsManager.get('apiSettings')?.recallConfig?.storyContext;
        const maxItems = Number.isFinite(config?.maxItems) ? Math.max(0, Math.min(30, Math.floor(config!.maxItems!))) : 8;
        const empty = deriveStoryState(chatId, [], []);
        if (!chatId || config?.enabled === false) {return { state: empty, text: '', cacheHit: false, stats: { mode: 'full', resumedFromFloor: 0, replayedMessages: 0 } };}
        const source = messages(options.throughFloor), sourceHash = signature(source, this.states.get(chatId));
        const sourceSignature = sourceHash.value;
        const isCurrent = () => {
            const current = messages(options.throughFloor);
            return chatId === (getCurrentChatId() || '') && source.length === current.length && commonPrefix(source, current) === source.length;
        };
        const formatter = window.TavernHelper?.formatAsTavernRegexedString;
        const externalFormatter = typeof formatter === 'function';
        const formatKey = getEventSource('chat', [0, 0], JSON.stringify([regexProcessor.getRules(), externalFormatter ? String(formatter) : null])).fingerprint;
        const reader = ChatHistoryHelper.getChatHistory;
        const db = tryGetDbForChat(chatId);
        const loaded = db ? await recallCorpusCache.read(db) : undefined;
        if (!isCurrent()) {throw new Error('UserCancelled');}
        const revision = loaded?.corpus.revision || '';
        const contentRevision = loaded?.corpus.contentSignature || '';
        const cached = this.states.get(chatId);
        const storedValue = db ? (await db.meta.get(META_KEY))?.value : undefined;
        const stored = validState(storedValue) ? storedValue : undefined;
        if (!isCurrent()) {throw new Error('UserCancelled');}
        let state: StoryState;
        let cacheHit = false;
        let checkpoints: StoryReplayCheckpoint[] = [];
        let rangeHashes = new Map<string, string>();
        let trustedSignature = cached?.trustedSignature || '';
        let stats: StoryReplayStats = { mode: 'full', resumedFromFloor: 0, replayedMessages: source.length };
        if (!externalFormatter && cached?.sourceSignature === sourceSignature && cached.revision === contentRevision
            && cached.formatKey === formatKey && cached.reader === reader) {
            state = cached.state; cacheHit = true; checkpoints = cached.checkpoints;
            rangeHashes = cached.rangeHashes;
            stats = { mode: 'cached', resumedFromFloor: source.length, replayedMessages: 0 };
        } else {
            const stateSignature = 'story-rules-2:' + sourceSignature + ':' + contentRevision + ':' + formatKey;
            if (!externalFormatter && (!cached || cached.reader === reader) && stored?.version === 1 && stored.chatId === chatId && stored.signature === stateSignature) {
                state = stored; cacheHit = true;
                stats = { mode: 'cached', resumedFromFloor: source.length, replayedMessages: 0 };
            } else {
                const events = (loaded?.corpus.events || []).filter(event => event.source?.kind === 'import'
                    || !event.source_range || event.source_range.end_index <= source.length);
                const trusted = new Set<string>();
                const common = cached ? commonPrefix(source, cached.source) : 0;
                for (const event of events) {
                    const range = event.source_range;
                    if (event.source?.kind !== 'chat' || !range || range.start_index < 1 || range.end_index > source.length) {continue;}
                    const key = JSON.stringify(range);
                    if (!rangeHashes.has(key)) {
                        const reusable = !externalFormatter && cached?.formatKey === formatKey && cached.reader === reader && range.end_index <= common
                            ? cached.rangeHashes.get(key) : undefined;
                        rangeHashes.set(key, reusable ?? getEventSource('chat', [range.start_index, range.end_index],
                            ChatHistoryHelper.getChatHistory([range.start_index, range.end_index])).fingerprint);
                    }
                    if (rangeHashes.get(key) === event.source.fingerprint) {trusted.add(event.id);}
                }
                trustedSignature = JSON.stringify([...trusted].sort());
                if (cached?.revision === contentRevision && cached.trustedSignature === trustedSignature) {
                    checkpoints = cached.checkpoints.filter(item => item.state.throughFloor <= common);
                }
                const resume = checkpoints.at(-1);
                const resumedFromFloor = resume?.state.throughFloor || 0;
                stats = { mode: resumedFromFloor ? 'incremental' : 'full', resumedFromFloor,
                    replayedMessages: source.length - resumedFromFloor };
                state = deriveStoryState(chatId, source, loaded?.corpus.entities || [], events, trusted, {
                    resume, onCheckpoint: checkpoint => {
                        // 保留周期检查点和当前末尾；不让逐轮末尾快照挤掉较早的恢复点。
                        checkpoints = checkpoints.filter(item => item.state.throughFloor < checkpoint.state.throughFloor
                            && item.state.throughFloor % 32 === 0 && item.state.obligations.length <= 256);
                        checkpoints.push(checkpoint);
                        if (checkpoints.length > 8) {checkpoints.shift();}
                    }
                });
                state.staleEventIds = source.length ? (loaded?.corpus.events || []).filter(event => event.source?.kind === 'chat'
                    && !trusted.has(event.id)).map(event => event.id) : [];
                state.signature = stateSignature + (externalFormatter ? ':' + trustedSignature : '');
            }
            if (!isCurrent()) {throw new Error('UserCancelled');}
        }
        if (db && options.persist !== false && options.throughFloor === undefined && stored?.signature !== state.signature
            && (hasFacts(state) || hasFacts(stored || empty))) {
            let committedRevision = revision;
            let conflicted = false;
            await db.transaction('rw', db.meta, async () => {
                if (!isCurrent()) {throw new Error('UserCancelled');}
                if (String((await db.meta.get('syncRevision'))?.value || '') !== revision) {conflicted = true; return;}
                await db.meta.put({ key: META_KEY, value: state });
                committedRevision = String((await db.meta.get('syncRevision'))?.value || '');
                if (!isCurrent()) {throw new Error('UserCancelled');}
            });
            // 记忆恰好更新时重读一次，不把同步版本变化当作聊天取消，也不覆盖较新的状态。
            if (conflicted) {return this.refresh({ ...options, persist: false });}
            recallCorpusCache.metadataCommitted(db, revision, committedRevision);
        }
        // 范围预览不能覆盖完整聊天的检查点或状态缓存。
        if (options.throughFloor === undefined) {
            this.states.delete(chatId); this.states.set(chatId, { sourceSignature, revision: contentRevision, state, source,
                hashes: sourceHash.hashes, checkpoints, trustedSignature, rangeHashes, formatKey, reader });
        }
        if (this.states.size > 3) {this.states.delete(this.states.keys().next().value!);}
        if (!isCurrent()) {throw new Error('UserCancelled');}
        return { state, text: formatStoryContext(state, options.query, maxItems), cacheHit, stats };
    }
}
export const storyContextService = new StoryContextService();

export interface StoryReplayStats { mode: 'cached' | 'incremental' | 'full'; resumedFromFloor: number; replayedMessages: number }
