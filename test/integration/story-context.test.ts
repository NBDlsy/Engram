import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import { getDbForChat, importChatData } from '@/data/db';
import { getEventSource } from '@/data/EventIdentity';
import type { EntityNode, EventNode } from '@/data/types/graph';
import { MacroService, WorldInfoService } from '@/integrations/tavern';
import { ChatHistoryHelper } from '@/integrations/tavern/chat/chatHistory';
import { EjsProcessor } from '@/integrations/tavern/prompt/ejsProcessor';
import { deriveStoryState, formatStoryClock, formatStoryContext, storyRetrievalContext, type StoryMessage } from '@/modules/memory/StoryContext';
import { relevantObligations } from '@/modules/memory/StoryContext';
import { storyContextService } from '@/modules/memory/StoryContextService';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';
import { buildAgenticDirectory } from '@/modules/rag/retrieval/AgenticDirectory';
import { retriever } from '@/modules/rag/retrieval/Retriever';
import { embeddingService } from '@/modules/rag/embedding/EmbeddingService';
import { rerankService } from '@/modules/rag/retrieval/Reranker';
import { useMemoryStore } from '@/state/memoryStore';
import { preprocessor } from '@/modules/preprocessing';
import { WorkflowEngine } from '@/modules/workflow/core/WorkflowEngine';
import { PrepareDirectoryLookup } from '@/modules/workflow/steps/context/PrepareDirectoryLookup';
import { FetchContext } from '@/modules/workflow/steps/context/FetchContext';
import { BuildPrompt } from '@/modules/workflow/steps/context/BuildPrompt';
import { getBuiltInPromptTemplates } from '@/config/types/defaults';
import type { JobContext } from '@/modules/workflow/core/JobContext';
import { notificationService } from '@/ui/services/NotificationService';
import { syncService } from '@/data/sync/SyncService';

const chatId = 'test_story_context';
let tavern: any;
function entity(id: string, name: string, type = 'char'): EntityNode {
    return { id, name, type: type as any, aliases: [], description: name + '的完整设定', profile: {}, is_archived: true, last_updated_at: 1 };
}
const entities = [entity('alice', '艾莉丝'), entity('leon', '莱昂'), entity('tower', '旧钟楼', 'loc'), entity('castle', '城堡', 'loc')];
function messages(...text: string[]): StoryMessage[] {return text.map((text, index) => ({ floor: index + 1, text, name: '艾莉丝' }));}
function event(id: string, title = '怀表归还约定'): EventNode {
    return { id, summary: title, timestamp: 1, level: 0, is_archived: true, is_embedded: false, significance_score: 0.5,
        source_range: { start_index: 1, end_index: 1 },
        structured_kv: { event: title, role: ['艾莉丝'], location: ['旧钟楼'], time_anchor: '', logic: [], causality: '' } };
}
function setChat(...text: string[]): void {tavern.chat = text.map(mes => ({ mes, name: '艾莉丝', is_user: false }));}

beforeEach(async () => {
    vi.restoreAllMocks(); storyContextService.clear(); recallCorpusCache.invalidate(); MacroService.clearCache();
    tavern = { chatId, chat: [], characters: [], extensionSettings: { engram: { apiSettings: {
        recallConfig: { ...DEFAULT_RECALL_CONFIG, useEmbedding: false, useRerank: false, usePreprocessing: false }
    } } } };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(tavern);
    await useMemoryStore.getState().initChat();
    await getDbForChat(chatId).events.clear(); await getDbForChat(chatId).entities.clear(); await getDbForChat(chatId).meta.delete('story_context');
    vi.spyOn(WorldInfoService, 'getActivatedWorldInfo').mockResolvedValue('');
    vi.spyOn(EjsProcessor, 'processEJSMacros').mockImplementation(async items => items);
    vi.spyOn(embeddingService, 'embed').mockResolvedValue([1, 0]);
    vi.spyOn(rerankService, 'rerank').mockResolvedValue([]);
});
afterEach(() => {storyContextService.clear(); recallCorpusCache.invalidate(); MacroService.clearCache(); vi.restoreAllMocks();});

describe('连续对话时间、场景与事项回放', () => {
    it('固定参照推进到第2天；再次回放同一输入不重复跨日', () => {
        const source = messages('时间：旧钟楼约定后第1天。艾莉丝来到旧钟楼。', '第二天，艾莉丝来到城堡。');
        const first = deriveStoryState(chatId, source, entities);
        expect(formatStoryClock(first.clock)).toBe('旧钟楼约定后第2天');
        expect(first.scene.location).toBe('城堡');
        expect(formatStoryClock(deriveStoryState(chatId, source, entities).clock)).toBe('旧钟楼约定后第2天');
    });
    it('未来计划不推进日期，兑现后计划时间仍保持原参照', () => {
        const state = deriveStoryState(chatId, messages('时间：旧钟楼约定当日。艾莉丝说：我答应明天归还怀表。',
            '明天我会去城堡。', '第二天，艾莉丝来到旧钟楼。', '艾莉丝说：我已经归还了怀表。'), entities);
        expect(formatStoryClock(state.clock)).toBe('旧钟楼约定后第1天');
        expect(state.obligations).toHaveLength(1);
        expect(state.obligations[0]).toMatchObject({ status: 'fulfilled', due: '旧钟楼约定后第1天' });
        expect(formatStoryContext(state)).toContain('已完成');
        expect(formatStoryContext(state)).not.toContain('事项：明天');
    });
    it('日期跨月和闰年按明确日历换算，不使用现实时间', () => {
        const state = deriveStoryState(chatId, messages('时间：2028年2月28日。', '次日，我们出发。', '又过了一天，我们到达。'), entities);
        expect(formatStoryClock(state.clock)).toBe('2028-03-01');
    });
    it('倒叙、假设、梦境、问题和不确定描述不改变当前时间场景', () => {
        const state = deriveStoryState(chatId, messages('时间：旧钟楼约定后第1天。艾莉丝来到旧钟楼。',
            '回忆当时的第二天，我来到城堡。', '如果次日来到城堡会怎么样？', '梦见第二天走进城堡。', '可能次日到达城堡。'), entities);
        expect(formatStoryClock(state.clock)).toBe('旧钟楼约定后第1天');
        expect(state.scene.location).toBe('旧钟楼');
    });
    it('第二天上午和第二天的下午属于同一天；明确又过一天才再次推进', () => {
        const state = deriveStoryState(chatId, messages('时间：约定当日。', '第二天上午，我们出发。', '第二天的下午，我们休息。', '又过了一天，我们回来。'), entities);
        expect(formatStoryClock(state.clock)).toBe('约定后第2天');
    });
    it('无日历时使用固定消息参照，并保留未知日期', () => {
        const unknown = deriveStoryState(chatId, messages('艾莉丝说：我们在这里聊天。'), entities);
        expect(formatStoryClock(unknown.clock)).toBe('未知');
        const next = deriveStoryState(chatId, messages('艾莉丝来到旧钟楼。', '次日，我们再次见面。'), entities);
        expect(formatStoryClock(next.clock)).toBe('第1楼场景后第1天');
    });
    it('自定义历法保留明确日期，以固定参照推进，不擅自套用公历', () => {
        const state = deriveStoryState(chatId, messages('时间：星辉历302年10月5日。', '第二天，我们出发。'), entities);
        expect(formatStoryClock(state.clock)).toBe('星辉历302年10月5日后第1天');
        expect(state.clock?.calendar).toBeUndefined();
    });
    it('明确第二天的叙述后再写准备行动，日期推进而计划地点不当成已到达', () => {
        const state = deriveStoryState(chatId, messages('时间：约定当日。艾莉丝来到旧钟楼。', '第二天，我们准备来到城堡。'), entities);
        expect(formatStoryClock(state.clock)).toBe('约定后第1天');
        expect(state.scene.location).toBe('旧钟楼');
    });
    it('明确转场清除旧人物；老地方的明确映射保持，多个在场人物不猜指代', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝来到旧钟楼。老地方就是旧钟楼。艾莉丝说：你好。',
            '莱昂来到城堡。莱昂说：欢迎。'), entities);
        expect(state.scene.actors).toEqual(['莱昂']);
        expect(storyRetrievalContext(state, '他在老地方吗')).toContain('莱昂');
        expect(storyRetrievalContext(state, '他在老地方吗')).toContain('旧钟楼');
        const two = deriveStoryState(chatId, messages('艾莉丝说：你好。莱昂说：你好。'), entities);
        expect(storyRetrievalContext(two, '他是谁')).toBe('');
    });
    it('否定、猜测和另一个人物的归还不会错误兑现承诺', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我答应归还怀表。', '艾莉丝还没有归还怀表。', '莱昂已经归还了怀表。', '艾莉丝可能归还了怀表。'), entities);
        expect(state.obligations[0].status).toBe('uncertain');
        expect(state.obligations[0].status).not.toBe('fulfilled');
    });
    it('取消和明确事实更正能够更新状态，猜测不会覆盖已确认完成', () => {
        const cancelled = deriveStoryState(chatId, messages('艾莉丝说：我答应归还怀表。', '艾莉丝取消了归还怀表的约定。'), entities);
        expect(cancelled.obligations[0].status).toBe('cancelled');
        const source = ['艾莉丝说：我答应归还怀表。', '艾莉丝已经归还了怀表。', '艾莉丝可能还没归还怀表。'];
        expect(deriveStoryState(chatId, messages(...source), entities).obligations[0].status).toBe('fulfilled');
        expect(deriveStoryState(chatId, messages(...source, '更正：艾莉丝实际上并未归还怀表。'), entities).obligations[0].status).toBe('pending');
    });
    it('不同物品的约定各自维护，完成一项不会连带完成另一项', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我答应归还怀表。', '艾莉丝说：我答应归还戒指。', '艾莉丝已经归还了怀表。'), entities);
        expect(state.obligations.map(item => item.status)).toEqual(['fulfilled', 'pending']);
    });
    it('1000 个实体与 200 条消息的回放仍保持时间、人物和事项正确', () => {
        const many = [...entities, ...Array.from({ length: 1000 }, (_, i) => entity('npc-' + i, '路人甲' + i))];
        const source = messages('时间：约定当日。艾莉丝来到旧钟楼。艾莉丝说：我答应归还怀表。',
            ...Array.from({ length: 198 }, () => '艾莉丝说：我们继续聊天。'), '次日，艾莉丝已经归还了怀表。');
        const state = deriveStoryState(chatId, source, many);
        expect(formatStoryClock(state.clock)).toBe('约定后第1天');
        expect(state.scene.actors).toEqual(['艾莉丝']); expect(state.obligations[0].status).toBe('fulfilled');
    });
    it('泛化头衔和同名实体不被用来猜测唯一在场人物', () => {
        const named = entity('a', '艾莉丝'); named.aliases = ['顾问'];
        const other = entity('b', '艾莉丝');
        expect(deriveStoryState(chatId, messages('顾问说：你好。'), [named]).scene.actors).toEqual([]);
        expect(deriveStoryState(chatId, messages('艾莉丝说：你好。'), [named, other]).scene.actors).toEqual([]);
    });
    it('泛化待办问题优先返回待完成事项，含糊的那件事仍保留歧义', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我答应归还怀表。', '艾莉丝说：我答应归还戒指。', '艾莉丝已经归还了怀表。'), entities);
        expect(relevantObligations(state, '接下来还要做什么').map(item => item.subject)).toEqual(['归还戒指']);
        expect(relevantObligations(state, '那件事完成了吗')).toEqual([]);
    });
    it('同一物品再次承诺形成新的事项，取消新事项不抹掉上一次的完成记录', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我答应归还怀表。', '艾莉丝已经归还了怀表。',
            '艾莉丝说：我再次答应归还怀表。', '艾莉丝取消了归还怀表的约定。'), entities);
        expect(state.obligations.map(item => item.status)).toEqual(['fulfilled', 'cancelled']);
    });
    it('明确改期更新固定计划时间，不把重新约定当成实际跨日', () => {
        const state = deriveStoryState(chatId, messages('时间：约定当日。艾莉丝说：我答应明天归还怀表。',
            '第二天，艾莉丝说：我重新约定明天归还怀表。'), entities);
        expect(formatStoryClock(state.clock)).toBe('约定后第1天');
        expect(state.obligations).toHaveLength(1); expect(state.obligations[0].due).toBe('约定后第2天');
    });
    it('复合物品名称独立匹配，归还银戒指不会兑现红宝石戒指的承诺', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我答应归还银戒指。', '艾莉丝说：我答应归还红宝石戒指。',
            '艾莉丝已经归还了银戒指。'), entities);
        expect(state.obligations.map(item => item.status)).toEqual(['fulfilled', 'pending']);
    });
    it('约定的目标人物和地点保留为事项内容，完成见面可以更新状态', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我答应在旧钟楼见面。', '艾莉丝已经在旧钟楼见面。'), entities);
        expect(state.obligations).toHaveLength(1); expect(state.obligations[0].status).toBe('fulfilled');
    });
    it('讨论第二天或物品上的日期不被当成当前时间，谈及归还不算完成', () => {
        const state = deriveStoryState(chatId, messages('时间：约定当日。艾莉丝说：我答应归还怀表。',
            '艾莉丝讨论第二天归还怀表的承诺。', '怀表上写着2028年2月29日。', '铭文写着旧钟楼约定后第3天。',
            '艾莉丝已经谈及归还怀表的承诺。'), entities);
        expect(formatStoryClock(state.clock)).toBe('约定当日');
        expect(state.obligations[0].status).toBe('pending');
    });
    it('否认承诺不创建待办，承诺将取消某事不当成已经取消', () => {
        const none = deriveStoryState(chatId, messages('艾莉丝不答应归还怀表。', '艾莉丝没有承诺归还戒指。'), entities);
        expect(none.obligations).toEqual([]);
        const pending = deriveStoryState(chatId, messages('艾莉丝说：我答应归还怀表。', '艾莉丝说：我答应取消归还怀表的约定。'), entities);
        expect(pending.obligations[0].status).toBe('pending');
    });
    it('说话内容涉及未来计划仍识别当前说话人，未来到场计划不增加人物', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝说：我明天会归还怀表。', '明天莱昂说：欢迎。'), entities);
        expect(state.scene.actors).toEqual(['艾莉丝']); expect(formatStoryClock(state.clock)).toBe('未知');
    });
    it('想要进入地点和进入抽象状态不算已转场', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝来到旧钟楼。', '我想进入城堡。', '我要走进城堡。', '我已经进入工作状态。'), entities);
        expect(state.scene.location).toBe('旧钟楼');
    });
    it('来到了和进入了正确识别地名，时间来到晚上不会把时段当地点', () => {
        const state = deriveStoryState(chatId, messages('时间：约定当日。艾莉丝来到了旧钟楼。', '艾莉丝进入了城堡。', '时间来到了晚上。'), entities);
        expect(state.scene.location).toBe('城堡'); expect(state.clock?.part).toBe('晚上');
    });
    it('明确提问的人物属于当前说话人，回忆中的提问不当成当前人物', () => {
        const state = deriveStoryState(chatId, messages('艾莉丝问：去哪里？', '回忆当时莱昂问：去哪里？'), entities);
        expect(state.scene.actors).toEqual(['艾莉丝']); expect(state.clock).toBeUndefined();
    });
    it('明确日序保持原日序，复述之前的明天承诺不创建新的未来事项', () => {
        const state = deriveStoryState(chatId, messages('时间：第4天。艾莉丝说：我答应明天归还怀表。',
            '次日，艾莉丝说：之前我答应明天归还怀表。'), entities);
        expect(formatStoryClock(state.clock)).toBe('第5天'); expect(state.obligations).toHaveLength(1);
        expect(state.obligations[0].due).toBe('第5天');
    });
    it('无关的新话题不注入旧事项，历史待确认事项不套用当前日期', () => {
        const old = event('imported'); old.source = { kind: 'import', fingerprint: 'book' }; old.summary = '艾莉丝答应明天归还怀表';
        const state = deriveStoryState(chatId, messages('时间：2028年3月1日。艾莉丝来到旧钟楼。'), entities, [old]);
        expect(state.obligations[0].due).toBeUndefined(); expect(state.obligations[0].created.kind).toBe('memory');
        expect(formatStoryContext(state, '艾莉丝想吃什么午饭')).not.toContain('事项：');
        expect(formatStoryContext(state, '归还怀表的约定')).toContain('历史档案 imported');
    });
});

describe('状态持久化、来源校验和索引缓存', () => {
    it('状态写入现有 meta，重试和重新读取不重复写入或推进日期', async () => {
        await getDbForChat(chatId).entities.bulkPut(entities);
        setChat('时间：钟楼约定后第1天。', '第二天，艾莉丝来到旧钟楼。');
        const writes = vi.spyOn(getDbForChat(chatId).meta, 'put');
        const first = await storyContextService.refresh();
        expect(formatStoryClock(first.state.clock)).toBe('钟楼约定后第2天');
        expect((await getDbForChat(chatId).meta.get('story_context'))?.value).toMatchObject({ version: 1, chatId });
        const count = writes.mock.calls.length;
        await storyContextService.refresh(); storyContextService.clear(); await storyContextService.refresh();
        expect(writes).toHaveBeenCalledTimes(count);
        expect(first.state.scene.location).toBe('旧钟楼');
    });
    it('编辑、删除和换回复后按实际消息重放；预览不改持久化状态', async () => {
        await getDbForChat(chatId).entities.bulkPut(entities);
        setChat('时间：约定当日。艾莉丝说：我答应归还怀表。', '第二天，艾莉丝已经归还了怀表。');
        await storyContextService.refresh();
        const saved = (await getDbForChat(chatId).meta.get('story_context'))?.value;
        tavern.chat[1].mes = '明天我准备归还怀表。';
        const preview = await storyContextService.refresh({ persist: false });
        expect(formatStoryClock(preview.state.clock)).toBe('约定当日');
        expect(preview.state.obligations[0].status).toBe('pending');
        expect((await getDbForChat(chatId).meta.get('story_context'))?.value).toEqual(saved);
        await storyContextService.refresh();
        expect((await getDbForChat(chatId).meta.get('story_context'))?.value).toMatchObject({ obligations: [expect.objectContaining({ status: 'pending' })] });
        tavern.chat.pop();
        const shortened = await storyContextService.refresh();
        expect(shortened.state.throughFloor).toBe(1);
        expect(shortened.state.obligations[0].status).toBe('pending');
    });
    it('修改来源消息后，旧摘要暂不进入召回或目录，但数据库原文保留', async () => {
        await getDbForChat(chatId).entities.bulkPut(entities);
        setChat('艾莉丝说：我答应归还怀表。');
        const old = event('old'); old.summary = '艾莉丝答应归还怀表';
        old.source = getEventSource('chat', [1, 1], ChatHistoryHelper.getChatHistory([1, 1]));
        await getDbForChat(chatId).events.put(old);
        tavern.chat[0].mes = '艾莉丝说：今天只讨论戒指。';
        const result = await retriever.search('怀表约定', undefined, { skipContext: true });
        expect(result.nodes).toEqual([]);
        expect(result.storyState?.staleEventIds).toEqual(['old']);
        expect(await getDbForChat(chatId).events.get('old')).toEqual(old);
        await MacroService.refreshCacheWithNodes([], []);
        expect(MacroService.getSummaries()).not.toContain('艾莉丝答应归还怀表');
    });
    it('无向量和重排也能通过事项关联找回原始约定，并注入当前完成状态', async () => {
        await getDbForChat(chatId).entities.bulkPut(entities);
        setChat('时间：约定当日。艾莉丝说：我答应归还怀表。', '艾莉丝已经归还了怀表。');
        const old = event('promise'); old.summary = '艾莉丝答应归还怀表';
        old.source = getEventSource('chat', [1, 1], ChatHistoryHelper.getChatHistory([1, 1]));
        await getDbForChat(chatId).events.put(old);
        const result = await retriever.search('那件事已经完成了吗', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['promise']);
        await MacroService.refreshCacheWithNodes(result.nodes, []);
        expect(MacroService.getCurrentContext()).toContain('已完成');
        expect(embeddingService.embed).not.toHaveBeenCalled(); expect(rerankService.rerank).not.toHaveBeenCalled();
    });
    it('复用快照、实体索引和关键词统计；修改、删除、归档及导入后失效', async () => {
        const db = getDbForChat(chatId);
        await db.entities.bulkPut(entities); await db.events.put(event('one'));
        const read = vi.spyOn(db.events, 'toArray');
        const first = (await recallCorpusCache.read(db)).corpus;
        const second = await recallCorpusCache.read(db);
        expect(second.cacheHit).toBe(true); expect(second.corpus.entityRecall).toBe(first.entityRecall);
        expect(read).toHaveBeenCalledTimes(1);
        expect(recallCorpusCache.scorer(first, '怀表', '', '', '')).toBe(recallCorpusCache.scorer(first, '怀表', '', '', ''));
        await db.events.update('one', { summary: '修改过的摘要', is_archived: false });
        expect((await recallCorpusCache.read(db)).corpus.events[0].summary).toBe('修改过的摘要');
        await db.events.delete('one'); expect((await recallCorpusCache.read(db)).corpus.events).toEqual([]);
        vi.spyOn(syncService, 'isImportingChat').mockReturnValue(true);
        const sameRevision = (await db.meta.get('syncRevision'))?.value;
        await importChatData(db, { events: [event('imported')], entities: [], meta: { syncRevision: sameRevision } });
        expect((await recallCorpusCache.read(db)).corpus.events.map(event => event.id)).toEqual(['imported']);
    });
    it('状态写入只影响元数据，不重建未改变的事件和实体索引', async () => {
        const db = getDbForChat(chatId); await db.entities.bulkPut(entities); await db.events.put(event('one'));
        const first = (await recallCorpusCache.read(db)).corpus;
        setChat('时间：约定当日。艾莉丝来到旧钟楼。');
        await storyContextService.refresh();
        const second = await recallCorpusCache.read(db);
        expect(second.cacheHit).toBe(true); expect(second.corpus.entityRecall).toBe(first.entityRecall);
    });
    it('导入格式错误的派生元数据时从实际消息重建，后续状态不污染历史摘要范围', async () => {
        setChat('时间：约定当日。', '次日，艾莉丝来到城堡。');
        await getDbForChat(chatId).meta.put({ key: 'story_context', value: { version: 1, scene: null } });
        await storyContextService.refresh();
        const scoped = await storyContextService.refresh({ throughFloor: 1, persist: false });
        expect(formatStoryClock(scoped.state.clock)).toBe('约定当日');
        await MacroService.refreshEngramCache();
        expect(MacroService.getCurrentContext()).toContain('约定后第1天');
        expect(MacroService.getMemorySummaries()).not.toContain('current_story_context');
    });
    it('锁定记忆与显式选择继续保留，来源改变只影响自动候选', async () => {
        await getDbForChat(chatId).entities.bulkPut(entities); setChat('艾莉丝答应归还怀表。');
        const old = event('old'); old.summary = '艾莉丝答应归还怀表';
        old.source = getEventSource('chat', [1, 1], ChatHistoryHelper.getChatHistory([1, 1]));
        await getDbForChat(chatId).events.put(old); tavern.chat[0].mes = '今天只讨论戒指。';
        await MacroService.refreshCacheWithNodes([old], []);
        expect(MacroService.getSummaries()).toContain(old.summary);
        await getDbForChat(chatId).events.update('old', { is_locked: true });
        const result = await retriever.search('归还怀表', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['old']);
        const index = await buildAgenticDirectory([old], { state: result.storyState });
        expect(index.text).not.toContain('id="old"');
        const locked = await getDbForChat(chatId).events.get('old');
        expect((await buildAgenticDirectory([locked!], { state: result.storyState })).text).toContain('source_status="changed"');
    });
    it('不同聊天状态与索引隔离，切换期间不提交旧结果', async () => {
        await getDbForChat(chatId).entities.bulkPut(entities); setChat('时间：约定后第1天。');
        await storyContextService.refresh();
        const saved = (await getDbForChat(chatId).meta.get('story_context'))?.value;
        vi.spyOn(getDbForChat(chatId).meta, 'get').mockImplementationOnce(async () => {tavern.chatId = 'other_story'; return undefined;});
        await expect(storyContextService.refresh()).rejects.toThrow('UserCancelled');
        expect((await getDbForChat(chatId).meta.get('story_context'))?.value).toEqual(saved);
    });
    it('关闭剧情状态功能时不写元数据，旧的未知记录不会宣布已完成', async () => {
        tavern.extensionSettings.engram.apiSettings.recallConfig.storyContext = { enabled: false };
        setChat('时间：约定后第1天。'); await storyContextService.refresh();
        expect(await getDbForChat(chatId).meta.get('story_context')).toBeUndefined();
        const old = event('old'); old.summary = '艾莉丝答应归还怀表'; old.source_range = { start_index: 1, end_index: 1 };
        const state = deriveStoryState(chatId, messages('我们谈论旧事。'), entities, [old]);
        expect(state.obligations[0].status).toBe('uncertain');
    });
    it('关闭状态开关后立即停止注入缓存状态，已有记忆摘要继续可用', async () => {
        setChat('时间：约定后第1天。');
        const saved = event('saved'); saved.is_archived = false;
        await getDbForChat(chatId).events.put(saved);
        await MacroService.refreshEngramCache();
        expect(MacroService.getCurrentContext()).toContain('约定后第1天');
        tavern.extensionSettings.engram.apiSettings.recallConfig.storyContext = { enabled: false };
        expect(MacroService.getCurrentContext()).toBe('');
        expect(MacroService.getSummaries()).not.toContain('current_story_context');
        expect(MacroService.getSummaries()).toContain(saved.summary);
    });
});

describe('有界 Agentic 目录和显式补查', () => {
    it('大目录优先保留具体相关旧事，同时覆盖近期和较早记录', async () => {
        const all = Array.from({ length: 40 }, (_, i) => ({ ...event('evt-' + i, '普通交谈'), timestamp: i }));
        all[1].structured_kv.event = '取回怀表';
        const index = await buildAgenticDirectory(all, { query: '取回怀表', config: { maxRecords: 5, maxTokens: 0 } });
        expect(index.shown).toBe(5); expect(index.truncated).toBe(true);
        expect(index.text).toContain('id="evt-1"'); expect(index.text).toContain('id="evt-39"');
        expect(index.text).toContain('lookup_allowed="true"');
    });
    it('完整模式保持所有 ID 和字段，不受有界目录参数影响', async () => {
        const all = Array.from({ length: 5 }, (_, i) => event('evt-' + i));
        all[0].structured_kv.role = Array.from({ length: 15 }, (_, i) => '角色' + i);
        const index = await buildAgenticDirectory(all, { config: { mode: 'full', maxRecords: 1, maxTokens: 1 } });
        expect(index.shown).toBe(5); expect(index.truncated).toBe(false); expect(index.text).toContain('角色14');
    });
    it('Token 预算限制目录，保留完整 ID 和 XML 转义，异常字段不破坏目录', async () => {
        tavern.getTokenCountAsync = vi.fn(async (text: string) => ((text.match(/<record /g) || []).length + 1) * 30);
        const all = Array.from({ length: 5 }, (_, i) => event('evt-' + i));
        all[0].structured_kv.event = '怀表 & <约定>'; all[0].structured_kv.time_anchor = 123 as any;
        const index = await buildAgenticDirectory(all, { config: { maxTokens: 100 } });
        expect(index.shown).toBe(2); expect(index.tokens).toBe(90);
        expect(index.text).toContain('怀表 &amp; &lt;约定&gt;'); expect(index.text).not.toContain('time_anchor="123"');
    });
    it('目录只整体计数，重复快照复用结果，配置变化后重新计算', async () => {
        tavern.getTokenCountAsync = vi.fn(async (text: string) => ((text.match(/<record /g) || []).length + 1) * 30);
        const all = Array.from({ length: 100 }, (_, i) => event('evt-' + i));
        const options = { cacheKey: 'snapshot', query: '怀表', config: { maxRecords: 20, maxTokens: 200 } };
        const first = await buildAgenticDirectory(all, options);
        const count = tavern.getTokenCountAsync.mock.calls.length;
        expect(count).toBeLessThanOrEqual(3); expect(first.tokens).toBeLessThanOrEqual(200);
        expect(await buildAgenticDirectory(all, options)).toBe(first); expect(tavern.getTokenCountAsync).toHaveBeenCalledTimes(count);
        await buildAgenticDirectory(all, { ...options, config: { maxRecords: 20, maxTokens: 300 } });
        expect(tavern.getTokenCountAsync.mock.calls.length).toBeGreaterThan(count);
    });
    it('关闭 Agentic 的普通宏刷新仍遵守目录预算', async () => {
        tavern.getTokenCountAsync = vi.fn(async () => 30);
        await getDbForChat(chatId).events.bulkPut(Array.from({ length: 250 }, (_, i) => event('evt-' + i)));
        const read = useMemoryStore.getState().getAgenticIndex;
        let index = '';
        vi.spyOn(useMemoryStore.getState(), 'getAgenticIndex').mockImplementation(async options => {
            index = await read(options); return index;
        });
        await MacroService.refreshEngramCache();
        expect(tavern.getTokenCountAsync).toHaveBeenCalled();
        expect((index.match(/<record /g) || []).length).toBeLessThanOrEqual(200);
        expect(index).toContain('truncated="true"');
    });
    it('普通宏只有显式完整模式才保留全部目录', async () => {
        tavern.getTokenCountAsync = vi.fn(async () => 30);
        tavern.extensionSettings.engram.apiSettings.recallConfig.agenticIndex = { mode: 'full', maxRecords: 1, maxTokens: 1 };
        await getDbForChat(chatId).events.bulkPut(Array.from({ length: 6 }, (_, i) => event('evt-' + i)));
        const read = useMemoryStore.getState().getAgenticIndex;
        let index = '';
        vi.spyOn(useMemoryStore.getState(), 'getAgenticIndex').mockImplementation(async options => {
            index = await read(options); return index;
        });
        await MacroService.refreshEngramCache();
        expect(tavern.getTokenCountAsync).not.toHaveBeenCalled();
        expect((index.match(/<record /g) || []).length).toBe(6);
    });
    it('来源已改变的事件不进入目录，有效空决定没有补查请求', async () => {
        const state = deriveStoryState(chatId, [], []); state.staleEventIds = ['bad'];
        const index = await buildAgenticDirectory([event('bad'), event('good')], { state });
        expect(index.text).not.toContain('id="bad"'); expect(index.text).toContain('id="good"');
        const context: JobContext = { id: 'lookup', trigger: 'manual', config: { previewEnabled: true }, input: { agenticDirectoryTruncated: true },
            extractedTags: { recall_decision: '{"recalls":[]}' }, metadata: { startTime: 0, stepsExecuted: [] } };
        await new PrepareDirectoryLookup().execute(context);
        expect(context.metadata.directoryLookup).toBeUndefined(); expect(context.config.previewEnabled).toBe(true);
    });
    it('只有有界目录上的合法显式补查才跳过中间审阅', async () => {
        const context: JobContext = { id: 'lookup', trigger: 'manual', config: { previewEnabled: true }, input: { agenticDirectoryTruncated: true },
            extractedTags: { recall_decision: '{"recalls":[],"lookup":"归还怀表"}' }, metadata: { startTime: 0, stepsExecuted: [], directoryLookupSupported: true } };
        await new PrepareDirectoryLookup().execute(context);
        expect(context.metadata.directoryLookup).toBe('归还怀表'); expect(context.config.previewEnabled).toBe(false);
        const full = { ...context, metadata: { startTime: 0, stepsExecuted: [] }, input: { agenticDirectoryTruncated: false } };
        await new PrepareDirectoryLookup().execute(full); expect(full.metadata).not.toHaveProperty('directoryLookup');
    });
    it('Agentic 纯空决策在完整目录和禁用显式补查时也跳过中间审阅', async () => {
        tavern.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = true;
        tavern.extensionSettings.engram.apiSettings.recallConfig.agenticIndex = { allowLookup: false };
        const task: JobContext = { id: 'empty-retry', trigger: 'auto', config: { previewEnabled: true },
            input: { agenticDirectoryTruncated: false }, extractedTags: { recall_decision: '{"recalls":[]}' },
            metadata: { startTime: 0, stepsExecuted: [] } };
        await new PrepareDirectoryLookup().execute(task);
        expect(task.config.previewEnabled).toBe(false);
        expect(task.metadata.directoryLookup).toBeUndefined();
    });

    it('Agentic 空列表与正文并存时保留正文审阅', async () => {
        tavern.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = true;
        const task: JobContext = { id: 'mixed-empty', trigger: 'auto', config: { previewEnabled: true },
            input: {}, extractedTags: { recall_decision: '{"recalls":[]}', output: '待审阅正文' },
            metadata: { startTime: 0, stepsExecuted: [] } };
        await new PrepareDirectoryLookup().execute(task);
        expect(task.config.previewEnabled).toBe(true);
    });
    it('不支持协议的模板不能触发补查，即使模型输出了 lookup', async () => {
        const context: JobContext = { id: 'legacy-lookup', trigger: 'manual', config: { previewEnabled: true },
            input: { agenticDirectoryTruncated: true }, extractedTags: { recall_decision: '{"recalls":[],"lookup":"归还怀表"}' },
            metadata: { startTime: 0, stepsExecuted: [], directoryLookupSupported: false } };
        await new PrepareDirectoryLookup().execute(context);
        expect(context.metadata.directoryLookup).toBeUndefined();
        expect(context.config.previewEnabled).toBe(true);
    });
    it('显式补查与空决策复查共用一次追加调用预算', async () => {
        tavern.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = true;
        vi.spyOn(preprocessor, 'getConfig').mockReturnValue({ enabled: true, autoTrigger: true, preview: false, templateId: 'builtin_agentic_recall' });
        vi.spyOn(notificationService, 'running').mockReturnValue(undefined as any); vi.spyOn(notificationService, 'remove').mockImplementation(() => {});
        const result = (lookup = false) => ({ input: {}, metadata: lookup ? { directoryLookup: '怀表' } : {},
            extractedTags: { recall_decision: lookup ? '{"recalls":[],"lookup":"怀表"}' : '{"recalls":[]}' }, llmResponse: { content: '<recall_decision>{"recalls":[]}</recall_decision>' } });
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValueOnce(result(true) as any).mockResolvedValueOnce(result() as any);
        expect((await preprocessor.process('归还怀表的约定')).agenticRecalls).toEqual([]);
        expect(run).toHaveBeenCalledTimes(2); expect(run.mock.calls[1][1]?.input).toMatchObject({ directoryQuery: '怀表' });
        run.mockClear(); run.mockResolvedValue(result(true) as any);
        expect((await preprocessor.process('归还怀表的约定')).success).toBe(false); expect(run).toHaveBeenCalledTimes(2);
        run.mockClear(); run.mockResolvedValue(result() as any);
        expect((await preprocessor.process('你好')).agenticRecalls).toEqual([]); expect(run).toHaveBeenCalledTimes(2);
    });
});

describe('新安装和模板能力不覆盖目录开关', () => {
    const context = (templateId?: string): JobContext => ({ id: 'directory-config', chatId, trigger: 'manual',
        config: templateId ? { templateId } : {}, input: { text: '归还怀表' }, metadata: { startTime: 0, stepsExecuted: [] } });
    beforeEach(async () => {
        setChat('艾莉丝回到旧钟楼。');
        tavern.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = true;
        tavern.extensionSettings.engram.apiSettings.recallConfig.agenticIndex = { mode: 'adaptive', maxRecords: 3, maxTokens: 0, allowLookup: true };
        vi.spyOn(WorldInfoService, 'getScopes').mockReturnValue({ global: [], chat: [] } as any);
        await getDbForChat(chatId).events.bulkPut(Array.from({ length: 40 }, (_, i) => ({ ...event('evt-' + i), timestamp: i })));
    });

    it.each(['builtin_agentic_recall', 'builtin_query_enhance', 'query_enhance', undefined])('新安装使用 %s 时都遵守目录数量，按实际模板决定补查', async templateId => {
        const task = context(templateId);
        await new FetchContext().execute(task);
        expect((task.input.engramIndex.match(/<record /g) || []).length).toBe(3);
        expect(task.input.engramIndex).toContain('lookup_allowed="false"');
        await new BuildPrompt({ category: 'preprocessing' }).execute(task);
        const supported = templateId === 'builtin_agentic_recall';
        expect(task.metadata.directoryLookupSupported).toBe(supported);
        expect(task.input.engramIndex).toContain(`lookup_allowed="${supported}"`);
        expect(task.prompt?.templateId).toBe(supported ? 'builtin_agentic_recall' : 'builtin_query_enhance');
        expect((task.input.engramIndex.match(/<record /g) || []).length).toBe(3);
    });

    it('没有补查标记的模板也遵守 Token 预算', async () => {
        tavern.getTokenCountAsync = vi.fn(async (text: string) => ((text.match(/<record /g) || []).length + 1) * 30);
        tavern.extensionSettings.engram.apiSettings.recallConfig.agenticIndex = { mode: 'adaptive', maxRecords: 0, maxTokens: 100 };
        const task = context('builtin_query_enhance');
        await new FetchContext().execute(task);
        expect(await tavern.getTokenCountAsync(task.input.engramIndex)).toBeLessThanOrEqual(100);
        expect(task.input.agenticDirectoryTruncated).toBe(true);
        await new BuildPrompt({ category: 'preprocessing' }).execute(task);
        expect(task.metadata.directoryLookupSupported).toBe(false);
    });

    it.each([false, true])('自定义模板无目录宏时自动补入，有目录宏时不重复（hasMacro=%s）', async hasMacro => {
        tavern.extensionSettings.engram.apiSettings.promptTemplates = [{ id: 'custom-directory', name: '自定义召回',
            category: 'preprocessing', enabled: true, systemPrompt: '按目录选择事件。',
            userPromptTemplate: hasMacro ? '{{userInput}}\n{{engramIndex}}' : '{{userInput}}' }];
        const task = context('custom-directory');
        await new FetchContext().execute(task);
        await new BuildPrompt({ category: 'preprocessing' }).execute(task);
        expect((task.prompt?.user.match(/<record /g) || []).length).toBe(3);
        expect(task.prompt?.user).toContain('lookup_allowed="false"');
        expect(task.metadata.directoryLookupSupported).toBe(false);
    });

    it('未开启 Agentic 时不向自定义正文模板补入目录', async () => {
        tavern.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = false;
        tavern.extensionSettings.engram.apiSettings.promptTemplates = [{ id: 'plain', name: '正文', category: 'preprocessing',
            enabled: true, systemPrompt: '', userPromptTemplate: '{{userInput}}' }];
        const task = context('plain'); task.input.engramIndex = '<record id="irrelevant" />';
        await new BuildPrompt({ category: 'preprocessing' }).execute(task);
        expect(task.prompt?.user).toBe('归还怀表');
    });

    it('只有手动完整模式才忽略数量和 Token 限额', async () => {
        tavern.extensionSettings.engram.apiSettings.recallConfig.agenticIndex = { mode: 'full', maxRecords: 1, maxTokens: 1 };
        const task = context('builtin_query_enhance');
        await new FetchContext().execute(task);
        expect((task.input.engramIndex.match(/<record /g) || []).length).toBe(40);
        expect(task.input.agenticDirectoryTruncated).toBe(false);
    });

    it('自动选择时不再从已关闭模板中取默认模板', async () => {
        tavern.extensionSettings.engram.apiSettings.promptTemplates = getBuiltInPromptTemplates().map(template => ({ ...template, enabled: false }));
        await expect(new BuildPrompt({ category: 'preprocessing' }).execute(context())).rejects.toThrow('未找到可用模板');
    });
});
