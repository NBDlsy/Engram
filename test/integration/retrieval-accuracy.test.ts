import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_BRAIN_RECALL_CONFIG,
    DEFAULT_RECALL_CONFIG
} from '@/config/types/defaults';
import type { RecallConfig } from '@/config/types/rag';
import { RecallLogService } from '@/core/logger/RecallLogger';
import { getDbForChat } from '@/data/db';
import type { EntityNode, EventNode } from '@/data/types/graph';
import { MacroService, WorldInfoService } from '@/integrations/tavern';
import { EjsProcessor } from '@/integrations/tavern/prompt/ejsProcessor';
import { WorldbookScannerService } from '@/integrations/tavern/worldbook/scanner';
import { embeddingService } from '@/modules/rag/embedding/EmbeddingService';
import { brainRecallCache } from '@/modules/rag/retrieval/BrainRecallCache';
import { rerankService } from '@/modules/rag/retrieval/Reranker';
import { retriever } from '@/modules/rag/retrieval/Retriever';
import { KeywordScorer } from '@/modules/rag/retrieval/KeywordScorer';
import type { JobContext } from '@/modules/workflow/core/JobContext';
import { WorkflowEngine } from '@/modules/workflow/core/WorkflowEngine';
import { KeywordRetrieveStep } from '@/modules/workflow/steps/rag/KeywordRetrieveStep';
import { RerankMergeStep } from '@/modules/workflow/steps/rag/RerankMergeStep';
import { VectorRetrieveStep } from '@/modules/workflow/steps/rag/VectorRetrieveStep';
import { SelectRecallStep } from '@/modules/workflow/steps/rag/SelectRecallStep';
import { BrainRecallStep } from '@/modules/workflow/steps/rag/BrainRecallStep';
import { WorldbookMetricsService } from '@/integrations/tavern/worldbook/metrics';
import { EntityRelationRecall, normalizeEntityRelations } from '@/modules/rag/retrieval/EntityRelations';
import { scoreAndSort } from '@/modules/rag/retrieval/HybridScorer';
import { extractRecallTerms, matchKey } from '@/modules/memory/EntityScanner';
import { useMemoryStore } from '@/state/memoryStore';

const chatId = 'test_retrieval_accuracy';
let config: RecallConfig;
let tavern: any;

function eventNode(id: string, role = 'Alice', timestamp = 1): EventNode {
    return {
        id,
        summary: '事件-' + id,
        timestamp,
        level: 0,
        is_embedded: false,
        is_archived: true,
        significance_score: 0.6,
        source_range: { start_index: 1, end_index: 2 },
        structured_kv: {
            event: id,
            role: [role],
            location: [],
            time_anchor: '',
            logic: [],
            causality: ''
        }
    };
}
function entityNode(id: string, name: string, timestamp = 1): EntityNode {
    return {
        id,
        name,
        type: 'char',
        aliases: [],
        is_archived: true,
        last_updated_at: timestamp,
        description: '完整设定-' + id,
        profile: { identity: '角色', description: '简略介绍' }
    };
}
function job(
    input: JobContext['input'],
    data: Record<string, any> = {}
): JobContext {
    return {
        id: 'accuracy',
        trigger: 'manual',
        config: {},
        input,
        data,
        metadata: { startTime: Date.now(), stepsExecuted: [] }
    };
}

beforeEach(async () => {
    vi.restoreAllMocks();
    config = {
        ...DEFAULT_RECALL_CONFIG,
        useEmbedding: false,
        useRerank: false,
        usePreprocessing: false,
        brainRecall: { ...DEFAULT_BRAIN_RECALL_CONFIG },
        keywordTopK: { events: 3, entities: 3 }
    };
    tavern = {
        chatId,
        chat: [],
        characters: [],
        extensionSettings: {
            engram: {
                apiSettings: {
                    recallConfig: config,
                    vectorConfig: { source: 'openai', model: 'mock' }
                }
            }
        }
    };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(tavern);
    await useMemoryStore.getState().initChat();
    const db = getDbForChat(chatId);
    await db.events.clear();
    await db.entities.clear();
    brainRecallCache.hardReset();
    brainRecallCache.setConfig({ ...DEFAULT_BRAIN_RECALL_CONFIG });
    MacroService.clearCache();
    vi.spyOn(WorldInfoService, 'getActivatedWorldInfo').mockResolvedValue('');
    vi.spyOn(
        WorldbookScannerService,
        'getActivatedWorldInfo'
    ).mockResolvedValue('');
    vi.spyOn(EjsProcessor, 'processEJSMacros').mockImplementation(
        async (items) => items
    );
    vi.spyOn(embeddingService, 'setConfig').mockImplementation(() => {});
    vi.spyOn(embeddingService, 'embed').mockResolvedValue([1, 0]);
    vi.spyOn(rerankService, 'rerank').mockResolvedValue([]);
    vi.spyOn(RecallLogService, 'log').mockImplementation(() => {});
});
afterEach(() => {
    MacroService.clearCache();
    vi.restoreAllMocks();
});

describe('Agentic 关键词兜底', () => {
    it.each([new Error('关键词工作流失败'), '关键词工作流失败'])('检索异常不伪装为正常零命中（%s）', async error => {
        vi.spyOn(WorkflowEngine, 'run').mockRejectedValueOnce(error);
        const result = await retriever.search('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
        expect(result).toMatchObject({ nodes: [], entries: [], failureReason: '关键词工作流失败' });
    });

    it('没有归档候选时仍执行关键词步骤，并如实返回空结果', async () => {
        config.useKeywordRecall = false;
        const scan = vi.spyOn(KeywordRetrieveStep.prototype, 'execute');
        const result = await retriever.search('不存在的记忆', undefined, { keywordFallback: true });
        expect(scan).toHaveBeenCalledTimes(1);
        expect(result.nodes).toEqual([]);
        expect(result.skippedReason).toBeUndefined();
        expect(result.failureReason).toBeUndefined();
    });

    it('关闭关键词和开启远程检索时，兜底仍用本地关键词且不改保存配置', async () => {
        config.useAgenticRAG = true;
        config.useKeywordRecall = false;
        config.enableEventKeyword = false;
        config.useEmbedding = true;
        config.useRerank = true;
        await getDbForChat(chatId).events.put(eventNode('fallback-event'));
        const saved = JSON.parse(JSON.stringify(config));
        const result = await retriever.search('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
        expect(result.nodes.map(event => event.id)).toEqual(['fallback-event']);
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
        expect(config).toEqual(saved);
    });

    it.each([false, true])('增强查询中的具体事件不会被本轮共同人物遮掉（类脑=%s）', async brainEnabled => {
        config.useAgenticRAG = true;
        config.useKeywordRecall = false;
        config.useEmbedding = true;
        config.useRerank = true;
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: brainEnabled };
        config.keywordTopK = { events: 1, entities: 3 };
        const promise = eventNode('promise', '艾莉丝', 1);
        promise.structured_kv.event = '旧钟楼约定';
        promise.summary = '艾莉丝答应在旧钟楼归还怀表。';
        const unrelated = ['午餐', '散步', '购物', '修剪花园', '整理账本'].map((title, index) => {
            const event = eventNode('unrelated-' + index, '艾莉丝', 100 + index);
            event.structured_kv.event = title;
            event.summary = '艾莉丝' + title + '。';
            return event;
        });
        await getDbForChat(chatId).events.bulkPut([promise, ...unrelated]);
        const saved = JSON.parse(JSON.stringify(config));
        const input = '艾莉丝，你还记得吗？';
        tavern.chat = [
            { name: 'Alice', is_user: false, mes: '艾莉丝今天吃了午餐，之后散步、购物和整理账本。' },
            { name: 'User', is_user: true, mes: input },
        ];
        const result = await retriever.search(input, ['旧钟楼约定'], { keywordFallback: true });
        expect(result.nodes.map(event => event.id)).toEqual(['promise']);
        expect(result.candidates?.[0].keywordEvidence.source).toBe('current');
        expect(result.candidates?.[0].reason).toContain('增强查询');
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
        expect(config).toEqual(saved);
    });

    it.each(['recent', 'enhanced'])('%s 的具体剧情证据能区分共同人物同分事件，但不重复奖励人物', source => {
        const promise = eventNode('promise', '艾莉丝', 1);
        promise.structured_kv.event = '旧钟楼约定';
        const meal = eventNode('meal', '艾莉丝', 999);
        meal.structured_kv.event = '午餐';
        const scorer = new KeywordScorer('艾莉丝', source === 'recent' ? '艾莉丝的旧钟楼约定' : '',
            '', source === 'enhanced' ? '艾莉丝的旧钟楼约定' : '');
        [promise, meal].forEach(event => scorer.observe(event));
        const relevant = scorer.score(promise)!;
        const personOnly = scorer.score(meal)!;
        expect(relevant.keywordScore).toBeGreaterThan(personOnly.keywordScore!);
        expect(relevant.reason).toContain(source === 'recent' ? '最近背景' : '增强查询');
        const baseline = new KeywordScorer('艾莉丝');
        [promise, meal].forEach(event => baseline.observe(event));
        expect(personOnly.keywordScore).toBe(baseline.score(meal)!.keywordScore);
    });

    it('重复原文的增强词和更早背景不额外抬高本轮关键词分数', () => {
        const event = eventNode('promise', '艾莉丝');
        event.structured_kv.event = '旧钟楼约定';
        const baseline = new KeywordScorer('艾莉丝的旧钟楼约定');
        const repeated = new KeywordScorer('艾莉丝的旧钟楼约定', '艾莉丝的旧钟楼约定',
            '艾莉丝的旧钟楼约定', '艾莉丝的旧钟楼约定');
        baseline.observe(event);
        repeated.observe(event);
        expect(repeated.score(event)!.keywordScore).toBe(baseline.score(event)!.keywordScore);
    });

    it('手动兜底预览复用候选并且不记录召回日志', async () => {
        config.useKeywordRecall = false;
        await getDbForChat(chatId).events.put(eventNode('preview-fallback'));
        const result = await retriever.search('Alice', undefined, { keywordFallback: true, mode: 'keyword', isManualTest: true });
        expect(result.candidates?.map(event => event.id)).toEqual(['preview-fallback']);
        expect(RecallLogService.log).not.toHaveBeenCalled();
    });
});

describe('类脑共存、保护记录与预算开关', () => {
    it('相同类脑强度不会把不同高分截成同分，最终预算仍优先高分事件', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        config.selection = { eventLimit: 1, minScore: 0, maxTokens: 0 };
        const weaker = eventNode('weaker', 'Alice', 999);
        const stronger = eventNode('stronger', 'Alice', 1);
        await getDbForChat(chatId).events.bulkPut([weaker, stronger]);
        const process = brainRecallCache.process.bind(brainRecallCache);
        vi.spyOn(brainRecallCache, 'process').mockImplementation(candidates =>
            process(candidates).map(slot => ({ ...slot, finalScore: 0.9 })));
        const context = job({ query: 'Alice' }, { recallConfig: config, candidates: [
            { id: weaker.id, node: weaker, summary: weaker.summary, keywordScore: 0.9, hybridScore: 0.9 },
            { id: stronger.id, node: stronger, summary: stronger.summary, keywordScore: 0.96, hybridScore: 0.96 },
        ] });
        await new BrainRecallStep().execute(context);
        expect(context.data!.candidates.find((candidate: any) => candidate.id === weaker.id).hybridScore).toBeCloseTo(1.044);
        expect(context.data!.candidates.find((candidate: any) => candidate.id === stronger.id).hybridScore).toBeCloseTo(1.1136);
        await new SelectRecallStep().execute(context);
        expect(context.data!.candidates.map((candidate: any) => candidate.id)).toEqual([stronger.id]);
    });

    it.each([
        { keywordScore: 0.8, expected: 0.8 },
        { keywordScore: 0.8, embeddingScore: 0.4, expected: 0.8 },
        { keywordScore: 0.6, embeddingScore: 0.9, expected: 0.9 },
        { keywordScore: 0.8, hybridScore: NaN, expected: 0.8 },
    ])('缺少有效最终分时使用较高的关键词或向量基础分：%j', async ({ expected, ...scores }) => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        const node = eventNode('base-score');
        await getDbForChat(chatId).events.put(node);
        const context = job({ query: 'Alice' }, { recallConfig: config,
            candidates: [{ id: node.id, node, summary: node.summary, ...scores }] });
        await new BrainRecallStep().execute(context);
        const candidate = context.data!.candidates[0];
        expect(candidate.hybridScore).toBeCloseTo(expected * (0.8 + 0.4 * candidate._brainIntensity));
        expect(candidate.hybridScore).toBeGreaterThan(0);
    });

    it.each([0, 0.1])('已有最终分为 %s 时保持原有类脑乘系数语义', async score => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        const node = eventNode('existing-score');
        await getDbForChat(chatId).events.put(node);
        const context = job({ query: 'Alice' }, { recallConfig: config,
            candidates: [{ id: node.id, node, summary: node.summary, keywordScore: 0.8, hybridScore: score }] });
        await new BrainRecallStep().execute(context);
        const candidate = context.data!.candidates[0];
        expect(candidate.hybridScore).toBeCloseTo(score * (0.8 + 0.4 * candidate._brainIntensity));
    });

    it.each(['agentic', 'keyword'] as const)('首次只命中实体后的 %s 复查仍选出事件，但不重复更新类脑', async mode => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        config.selection = { minScore: 0, maxTokens: 0 };
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        await getDbForChat(chatId).events.put(eventNode('retry-event', 'Bob'));
        const initial = await retriever.search('Alice', undefined, { keywordFallback: true, skipContext: true });
        expect(initial.nodes).toEqual([]);
        expect(initial.recalledEntities?.map(entity => entity.id)).toEqual(['alice']);
        expect(initial.brainRoundApplied).toBe(true);
        const round = brainRecallCache.getCurrentRound();
        const snapshot = structuredClone(brainRecallCache.getShortTermSnapshot());
        expect(snapshot.find(slot => slot.id === 'alice')?.recallCount).toBe(1);
        const nextRound = vi.spyOn(brainRecallCache, 'nextRound');
        const process = vi.spyOn(brainRecallCache, 'process');
        const persist = vi.spyOn(brainRecallCache, 'persist');

        const retried = mode === 'agentic'
            ? await retriever.agenticSearch([{ id: 'retry-event', score: 0.9, reason: '复查确认' }],
                { query: 'Alice', skipBrainUpdate: true })
            : await retriever.search('Alice', ['Bob'], { keywordFallback: true, skipContext: true, skipBrainUpdate: true });
        expect(retried.nodes.map(event => event.id)).toEqual(['retry-event']);
        expect(retried.recalledEntities?.map(entity => entity.id)).toEqual(['alice']);
        expect(retried.brainRoundApplied).toBe(false);
        expect(brainRecallCache.getCurrentRound()).toBe(round);
        expect(brainRecallCache.getShortTermSnapshot()).toEqual(snapshot);
        expect(nextRound).not.toHaveBeenCalled();
        expect(process).not.toHaveBeenCalled();
        expect(persist).not.toHaveBeenCalled();
        expect(RecallLogService.log).toHaveBeenCalledTimes(2);
        expect(vi.mocked(RecallLogService.log).mock.calls[1][0].mode).toBe(mode);
    });

    it('首次候选被最终阈值筛空后的复查保留原类脑强度和召回次数', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        config.selection = { minScore: 1, maxTokens: 0 };
        await getDbForChat(chatId).events.put(eventNode('retry-event'));
        const initial = await retriever.search('Alice', undefined, { keywordFallback: true, skipContext: true });
        expect(initial.nodes).toEqual([]);
        expect(initial.selectionStats?.candidateEvents).toBe(1);
        expect(initial.brainRoundApplied).toBe(true);
        const round = brainRecallCache.getCurrentRound();
        const snapshot = structuredClone(brainRecallCache.getShortTermSnapshot());
        expect(snapshot.find(slot => slot.id === 'retry-event')?.recallCount).toBe(1);
        const retried = await retriever.agenticSearch([{ id: 'retry-event', score: 0.9, reason: '复查确认' }],
            { query: 'Alice', skipBrainUpdate: true });
        expect(retried.nodes.map(event => event.id)).toEqual(['retry-event']);
        expect(brainRecallCache.getCurrentRound()).toBe(round);
        expect(brainRecallCache.getShortTermSnapshot()).toEqual(snapshot);
        expect(RecallLogService.log).toHaveBeenCalledTimes(2);
    });

    it('首次没有候选时不标记类脑已更新，后续普通检索照常推进类脑', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        config.selection = { minScore: 0, maxTokens: 0 };
        const initial = await retriever.search('Alice', undefined, { keywordFallback: true, skipContext: true });
        expect(initial.brainRoundApplied).toBe(false);
        expect(brainRecallCache.getCurrentRound()).toBe(0);
        await getDbForChat(chatId).events.put(eventNode('normal-event'));
        const recalled = await retriever.search('Alice', undefined, { keywordFallback: true, skipContext: true });
        expect(recalled.nodes.map(event => event.id)).toEqual(['normal-event']);
        expect(recalled.brainRoundApplied).toBe(true);
        expect(brainRecallCache.getCurrentRound()).toBe(1);
        expect(brainRecallCache.getShortTermSnapshot().find(slot => slot.id === 'normal-event')?.recallCount).toBe(1);
    });

    it.each([21, 23])('Agentic 模型返回 %s 条时，最终事件上限 20 必须保留得分最高的 20 条', async count => {
        config.useAgenticRAG = true;
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true, workingLimit: 20, shortTermLimit: 20 };
        config.selection = { enabled: true, eventLimit: 20, minScore: 1, maxTokens: 1 };
        const events = Array.from({ length: count }, (_, index) => eventNode(`limit-${index}`));
        await getDbForChat(chatId).events.bulkPut(events);
        const result = await retriever.agenticSearch(events.map((event, index) => ({
            id: event.id, score: (index + 1) / 100, reason: '模型选择'
        })), { query: 'Bob' });
        const expected = events.slice(-20).reverse().map(event => event.id);
        expect(result.nodes.map(event => event.id)).toEqual(expected);
        expect(result.entries).toHaveLength(20);
        expect(result.candidates).toHaveLength(20);
        expect(result.selectionStats?.filteredCounts['超过最终事件数量']).toBe(count - 20);
        expect(result.filteredRecalls?.filter(item => item.reason === '超过最终事件数量')).toHaveLength(count - 20);
        expect(vi.mocked(RecallLogService.log).mock.calls.at(-1)?.[0].results).toHaveLength(20);
    });

    it('Agentic 数量上限在有效 ID 去重后应用，不让缺失 ID 或重复 ID 占名额', async () => {
        config.selection = { eventLimit: 20, maxTokens: 0 };
        const events = Array.from({ length: 21 }, (_, index) => eventNode(`unique-${index}`));
        await getDbForChat(chatId).events.bulkPut(events);
        const recalls = events.map((event, index) => ({ id: event.id, score: 0.9 - index / 100, reason: '' }));
        const result = await retriever.agenticSearch([{ id: 'missing-id', score: 1, reason: '' },
            recalls[0], ...recalls], { query: 'Bob' });
        expect(result.nodes.map(event => event.id)).toEqual(events.slice(0, 20).map(event => event.id));
        expect(result.selectionStats?.filteredCounts['超过最终事件数量']).toBe(1);
    });

    it.each([{ enabled: false, eventLimit: 20 }, { enabled: true, eventLimit: 0 }])(
        'Agentic 显式关闭数量限制时保留旧行为：%j', async selection => {
            config.selection = { ...selection, maxTokens: 1 };
            const events = Array.from({ length: 23 }, (_, index) => eventNode(`unlimited-${index}`));
            await getDbForChat(chatId).events.bulkPut(events);
            const result = await retriever.agenticSearch(events.map(event => ({ id: event.id, score: 0.9, reason: '' })), { query: 'Bob' });
            expect(result.nodes).toHaveLength(23);
        }
    );
    it('关闭最终预算时完整透传，不计 Token、不追加阈值或内容去重', async () => {
        config.selection = { enabled: false, eventLimit: 1, entityLimit: 1, maxTokens: 1, minScore: 1 };
        const candidates = ['one', 'two'].map(id => ({ id, summary: '重复摘要', node: eventNode(id), keywordScore: 0.1 }));
        const entities = ['alice', 'bob'].map(id => ({ ...entityNode(id, id), _keywordScore: 0.1 }));
        const count = vi.spyOn(WorldbookMetricsService, 'countTokensBatch');
        const context = job({ query: 'Alice' }, { recallConfig: config, candidates, recalledEntities: entities });
        await new SelectRecallStep().execute(context);
        expect(context.data!.candidates).toBe(candidates);
        expect(context.data!.recalledEntities).toBe(entities);
        expect(context.data!.selectionStats).toBeUndefined();
        expect(count).not.toHaveBeenCalled();
    });
    it('旧配置没有预算 enabled 字段时，继续按原上限筛选', async () => {
        config.selection = { eventLimit: 1, maxTokens: 0 };
        const context = job({ query: 'Alice' }, { recallConfig: config,
            candidates: ['one', 'two'].map(id => ({ id, summary: id, node: eventNode(id), keywordScore: 0.8 })) });
        await new SelectRecallStep().execute(context);
        expect(context.data!.candidates).toHaveLength(1);
        expect(context.data!.filteredRecalls[0].reason).toBe('超过最终事件数量');
    });
    it('Agentic 在最终事件上限内绕过类脑容量，旧缓存不能带入其他事件', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true, workingLimit: 1, shortTermLimit: 2 };
        config.selection = { eventLimit: 24, maxTokens: 1, minScore: 1 };
        config.useAgenticRAG = true;
        const events = Array.from({ length: 24 }, (_, index) => eventNode('agentic-' + index));
        await getDbForChat(chatId).events.bulkPut(events);
        brainRecallCache.setConfig(config.brainRecall);
        brainRecallCache.nextRound();
        brainRecallCache.process([{ id: 'old-unrelated', category: 'event', embeddingScore: 1, rerankScore: 1 }]);
        const result = await retriever.agenticSearch(events.map(event => ({ id: event.id, score: 0.1, reason: '有效选择' })), { query: 'Bob' });
        expect(new Set(result.nodes.map(event => event.id))).toEqual(new Set(events.map(event => event.id)));
        expect(result.selectionStats?.protectedCount).toBe(24);
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });
    it('锁定事件及实体绕过类脑淘汰，不占普通候选工作名额', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true, workingLimit: 1 };
        const lockedEvent = eventNode('locked'); lockedEvent.is_locked = true;
        const lockedEntity = entityNode('locked-person', 'Alice'); lockedEntity.is_locked = true;
        await getDbForChat(chatId).entities.put(lockedEntity);
        brainRecallCache.setConfig(config.brainRecall);
        brainRecallCache.nextRound();
        brainRecallCache.process([{ id: 'locked', category: 'event', embeddingScore: 1 }, { id: lockedEntity.id, category: 'entity', embeddingScore: 1 }]);
        const context = job({ query: 'Alice' }, { recallConfig: config,
            candidates: [{ id: 'locked', summary: '锁定记忆', node: lockedEvent, keywordScore: 0.01 },
                ...['one', 'two'].map((id, index) => ({ id, summary: id, node: eventNode(id), keywordScore: 0.9 - index * 0.3 }))],
            keywordEntityIds: [{ id: lockedEntity.id, score: 0.01, source: 'current', reliable: true, reason: '直接命中' }] });
        const process = vi.spyOn(brainRecallCache, 'process');
        await new BrainRecallStep().execute(context);
        expect(context.data!.candidates.map((event: any) => event.id)).toEqual(['locked', 'one']);
        expect(process.mock.calls[0][0].map(item => item.id)).toEqual(['one', 'two']);
        expect(brainRecallCache.getShortTermSnapshot().some(item => item.id === 'locked' || item.id === lockedEntity.id)).toBe(false);
        config.selection = { eventLimit: 1, entityLimit: 1, minScore: 1, maxTokens: 1 };
        await new SelectRecallStep().execute(context);
        expect(context.data!.candidates.map((event: any) => event.id)).toEqual(['locked']);
        expect(context.data!.recalledEntities.map((entity: any) => entity.id)).toEqual([lockedEntity.id]);
    });
    it('Agentic 有效空决策在类脑开启且有旧缓存时也不补入历史事件', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true, workingLimit: 1 };
        config.useAgenticRAG = true;
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        brainRecallCache.setConfig(config.brainRecall);
        brainRecallCache.nextRound();
        brainRecallCache.process([{ id: 'old-event', category: 'event', embeddingScore: 1 }]);
        const result = await retriever.agenticSearch([], { query: 'Alice' });
        expect(result.nodes).toEqual([]);
        expect(result.agenticDecisionAccepted).toBe(true);
        expect(result.recalledEntities?.map(entity => entity.id)).toEqual(['alice']);
    });
    it('手动预览不改变类脑轮次或移除受保护的旧缓存', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        brainRecallCache.setConfig(config.brainRecall);
        brainRecallCache.nextRound();
        brainRecallCache.process([{ id: 'locked', category: 'event', embeddingScore: 1 }]);
        const before = brainRecallCache.getShortTermSnapshot();
        const locked = eventNode('locked'); locked.is_locked = true;
        await new BrainRecallStep().execute(job({ isManualTest: true }, { recallConfig: config,
            candidates: [{ id: locked.id, summary: locked.summary, node: locked, keywordScore: 0.8 }] }));
        expect(brainRecallCache.getCurrentRound()).toBe(1);
        expect(brainRecallCache.getShortTermSnapshot()).toEqual(before);
    });
});

describe('第一阶段召回准确性', () => {
    it('关键词在实际布尔归档数据中优先保留本轮命中，避免数据库首条占位', async () => {
        config.keywordTopK = { events: 1, entities: 1 };
        await getDbForChat(chatId).events.bulkPut([
            eventNode('a-history', 'Bob', 999),
            eventNode('z-current', 'Alice', 1)
        ]);
        await getDbForChat(chatId).entities.bulkPut([
            entityNode('a-history-person', 'Bob', 999),
            entityNode('z-current-person', 'Alice', 1)
        ]);
        const context = job({
            query: 'Alice的事情',
            scanContext: '此前在讨论Bob'
        });
        await new KeywordRetrieveStep().execute(context);
        expect(
            context.data!.keywordCandidates.map((item: any) => item.id)
        ).toEqual(['z-current']);
        expect(
            context.data!.keywordEntityIds.map((item: any) => item.id)
        ).toEqual(['z-current-person']);
    });

    it('仅关键词模式也能召回事件与完整归档实体，且不调用向量或重排 API', async () => {
        config.enabled = false;
        await getDbForChat(chatId).events.put(eventNode('event'));
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        const result = await retriever.search('Alice', undefined, {
            skipContext: true
        });
        expect(result.nodes.map((item) => item.id)).toEqual(['event']);
        expect(result.recalledEntities?.map((item) => item.id)).toEqual([
            'alice'
        ]);
        expect(result.recalledEntities?.[0].description).toBe('完整设定-alice');
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
        await MacroService.refreshCacheWithNodes(
            result.nodes,
            result.recalledEntities || []
        );
        expect(MacroService.getEntityStates()).toContain('完整设定-alice');
    });

    it('可选向量服务失败时，仍保留关键词事件召回', async () => {
        config.useEmbedding = true;
        tavern.extensionSettings.engram.apiSettings.vectorConfig.retryConfig = {
            maxAttempts: 1,
            retryDelay: 0
        };
        await getDbForChat(chatId).events.put(eventNode('keyword'));
        vi.mocked(embeddingService.embed).mockRejectedValueOnce(
            new Error('network error')
        );
        const result = await retriever.search('Alice', undefined, {
            skipContext: true
        });
        expect(result.nodes.map((item) => item.id)).toEqual(['keyword']);
        expect(embeddingService.embed).toHaveBeenCalledTimes(1);
    });

    it('合并先排序再限制候选，0.99 的向量事件不会被关键词占位挤掉', async () => {
        config.keywordTopK = { events: 2, entities: 3 };
        const context = job(
            { query: 'Alice' },
            {
                recallConfig: config,
                candidates: [
                    { id: 'vector-best', summary: 'V', embeddingScore: 0.99 }
                ],
                keywordCandidates: [
                    {
                        id: 'old',
                        summary: 'K0',
                        keywordScore: 0.8,
                        keywordCurrentMatches: 0
                    },
                    {
                        id: 'current',
                        summary: 'K1',
                        keywordScore: 0.8,
                        keywordCurrentMatches: 1
                    }
                ]
            }
        );
        await new RerankMergeStep().execute(context);
        expect(context.data!.candidates.map((item: any) => item.id)).toEqual([
            'vector-best',
            'current'
        ]);
        expect(context.data!.originalCandidateCount).toBe(3);
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('同一 ID 合并为一个候选，并保留关键词和向量两路信息', async () => {
        const context = job(
            { query: 'Alice' },
            {
                recallConfig: config,
                candidates: [
                    { id: 'shared', summary: 'S', embeddingScore: 0.95 }
                ],
                keywordCandidates: [
                    {
                        id: 'shared',
                        summary: 'S',
                        keywordScore: 0.8,
                        keywordCurrentMatches: 2,
                        node: eventNode('shared')
                    }
                ]
            }
        );
        await new RerankMergeStep().execute(context);
        expect(context.data!.candidates).toHaveLength(1);
        expect(context.data!.candidates[0]).toMatchObject({
            id: 'shared',
            embeddingScore: 0.95,
            keywordScore: 0.8,
            keywordCurrentMatches: 2
        });
    });

    it('向量查询保留长本轮输入及末尾意图，背景仅占独立预算', async () => {
        config.useEmbedding = true;
        const current = '😀'.repeat(650) + '请查最后约定的地点';
        const background = '旧背景'.repeat(800) + '老地方是旧钟楼';
        const context = job(
            { query: current, intentContext: background },
            { recallConfig: config }
        );
        await new VectorRetrieveStep().execute(context);
        const embedded = vi.mocked(embeddingService.embed).mock.calls[0][0];
        expect(embedded).toContain(current);
        expect(embedded).toContain('老地方是旧钟楼');
        expect([...embedded].length).toBeLessThan([...current].length + 650);
    });

    it('正式检索回溯最近消息时不重复本轮输入，指代背景仍进入查询', async () => {
        config.useEmbedding = true;
        const embeddedEvent = eventNode('embedded');
        embeddedEvent.is_embedded = true;
        embeddedEvent.embedding = [1, 0];
        await getDbForChat(chatId).events.put(embeddedEvent);
        const current = '他在老地方等我吗？';
        tavern.chat = [
            { is_user: false, mes: 'Alice之前在旧钟楼等候。' },
            { is_user: false, mes: '老地方指的是旧钟楼。' },
            { is_user: true, mes: current }
        ];
        await retriever.search(current);
        const embedded = vi.mocked(embeddingService.embed).mock.calls[0][0];
        expect(embedded.split(current)).toHaveLength(2);
        expect(embedded).toContain('Alice');
        expect(embedded).toContain('旧钟楼');
    });

    it('Agentic 事件裁决不合并关键词事件，但会携带完整实体', async () => {
        await getDbForChat(chatId).events.bulkPut([
            eventNode('keyword', 'Alice'),
            eventNode('agentic', 'Bob')
        ]);
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        const result = await retriever.agenticSearch(
            [{ id: 'agentic', score: 0.9, reason: '相关背景' }],
            { query: 'Alice' }
        );
        expect(result.agenticDecisionAccepted).toBe(true);
        expect(result.nodes.map((item) => item.id)).toEqual(['agentic']);
        expect(result.recalledEntities?.[0]).toMatchObject({
            id: 'alice',
            description: '完整设定-alice'
        });
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('Agentic 有效空决策仍能召回实体，且不会补入关键词事件', async () => {
        await getDbForChat(chatId).events.put(eventNode('keyword'));
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        const result = await retriever.agenticSearch([], { query: 'Alice' });
        expect(result.agenticDecisionAccepted).toBe(true);
        expect(result.nodes).toEqual([]);
        expect(result.recalledEntities?.map((item) => item.id)).toEqual([
            'alice'
        ]);
    });

    it('所有 Agentic ID 无效时明确允许兜底，重复 ID 只保留最高分', async () => {
        await getDbForChat(chatId).events.put(eventNode('valid'));
        expect(
            (
                await retriever.agenticSearch([
                    { id: 'missing', score: 0.9, reason: '' }
                ])
            ).agenticDecisionAccepted
        ).toBe(false);
        const result = await retriever.agenticSearch([
            { id: 'valid', score: 0.2, reason: '低分' },
            { id: 'valid', score: 0.9, reason: '高分' }
        ]);
        expect(result.nodes.map((item) => item.id)).toEqual(['valid']);
        expect(result.candidates?.[0]).toMatchObject({
            embeddingScore: 0.9,
            reason: '高分'
        });
    });

    it('显式事件和实体在后续刷新中保持，显式空列表清除历史详情并覆盖类脑回退', async () => {
        const event = eventNode('old');
        await getDbForChat(chatId).events.put(event);
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        await MacroService.refreshCacheWithNodes([event], [{ id: 'alice' }]);
        await MacroService.refreshEngramCache();
        expect(MacroService.getSummaries()).toContain('事件-old');
        expect(MacroService.getEntityStates()).toContain('完整设定-alice');
        vi.spyOn(brainRecallCache, 'getShortTermSnapshot').mockReturnValue([
            { id: 'old', category: 'event' },
            { id: 'alice', category: 'entity' }
        ] as any);
        await MacroService.refreshCacheWithNodes([], []);
        expect(MacroService.getSummaries()).toBe('');
        expect(MacroService.getEntityStates()).not.toContain('完整设定-alice');
    });

    it('Agentic 事件直通，普通实体的类脑处理每轮仅执行一次', async () => {
        config.brainRecall = {
            ...DEFAULT_BRAIN_RECALL_CONFIG,
            enabled: true,
            workingLimit: 4,
            eventWorkingLimit: 2,
            entityWorkingLimit: 2
        };
        await getDbForChat(chatId).events.put(eventNode('selected'));
        await getDbForChat(chatId).entities.put(entityNode('alice', 'Alice'));
        const nextRound = vi.spyOn(brainRecallCache, 'nextRound');
        const result = await retriever.agenticSearch(
            [{ id: 'selected', score: 0.9, reason: '相关' }],
            { query: 'Alice' }
        );
        expect(nextRound).toHaveBeenCalledTimes(1);
        expect(brainRecallCache.getShortTermSnapshot()).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ id: 'alice', category: 'entity' })
            ])
        );
        expect(result.nodes.map(event => event.id)).toEqual(['selected']);
        expect(brainRecallCache.getShortTermSnapshot().some(slot => slot.id === 'selected')).toBe(false);
    });

    it('预览装配不推进类脑轮次或写入召回日志', async () => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: true };
        await getDbForChat(chatId).events.put(eventNode('selected'));
        const nextRound = vi.spyOn(brainRecallCache, 'nextRound');
        await retriever.agenticSearch(
            [{ id: 'selected', score: 0.9, reason: '' }],
            { query: 'Alice', isManualTest: true }
        );
        expect(nextRound).not.toHaveBeenCalled();
        expect(RecallLogService.log).not.toHaveBeenCalled();
    });
});

it('关键词扫描不会把查询分区标签当成人物或事件触发词', async () => {
    await getDbForChat(chatId).entities.bulkPut([
        entityNode('alice', 'Alice'),
        entityNode('label', 'Current')
    ]);
    await getDbForChat(chatId).events.bulkPut([
        eventNode('alice-event', 'Alice'),
        eventNode('label-event', 'Current')
    ]);
    const context = job({ query: 'Alice', scanContext: '此前在讨论Bob' });
    await new KeywordRetrieveStep().execute(context);
    expect(context.data!.keywordEntityIds.map((item: any) => item.id)).toEqual([
        'alice'
    ]);
    expect(context.data!.keywordCandidates.map((item: any) => item.id)).toEqual(
        ['alice-event']
    );
});

it('Agentic 数据库读取后切换聊天会取消流程，不混入新聊天的实体或缓存', async () => {
    const selected = eventNode('selected');
    vi.spyOn(getDbForChat(chatId).events, 'bulkGet').mockImplementationOnce(
        async () => {
            tavern.chatId = 'another-chat';
            return [selected];
        }
    );
    const nextRound = vi.spyOn(brainRecallCache, 'nextRound');
    await expect(
        retriever.agenticSearch([{ id: 'selected', score: 0.9, reason: '' }], {
            query: 'Alice'
        })
    ).rejects.toThrow('UserCancelled');
    expect(nextRound).not.toHaveBeenCalled();
});

it('本轮只有指代时，最近人物和地点优先于更早背景中的同分事件', async () => {
    config.keywordTopK = { events: 1, entities: 1 };
    const older = eventNode('older', 'Bob', 999);
    older.structured_kv.location = ['王宫'];
    const recent = eventNode('recent', 'Alice', 1);
    recent.structured_kv.location = ['旧钟楼'];
    await getDbForChat(chatId).events.bulkPut([older, recent]);
    await getDbForChat(chatId).entities.bulkPut([
        entityNode('older-person', 'Bob', 999), entityNode('recent-person', 'Alice', 1)
    ]);
    const context = job({
        query: '他在老地方吗？',
        scanContext: 'Bob在王宫。Alice在旧钟楼。',
        intentContext: 'Alice说老地方指旧钟楼。'
    });
    await new KeywordRetrieveStep().execute(context);
    expect(context.data!.keywordCandidates.map((item: any) => item.id)).toEqual(['recent']);
    expect(context.data!.keywordEntityIds.map((item: any) => item.id)).toEqual(['recent-person']);
});

it('旧配置缺少向量开关时不意外调用向量 API，仍保留关键词结果', async () => {
    delete (config as Partial<RecallConfig>).useEmbedding;
    await getDbForChat(chatId).events.put(eventNode('keyword'));
    const result = await retriever.search('Alice', undefined, { skipContext: true });
    expect(result.nodes.map(item => item.id)).toEqual(['keyword']);
    expect(embeddingService.embed).not.toHaveBeenCalled();
});

it('模型增强词不能压过用户原文明确提及的人物', async () => {
    config.keywordTopK = { events: 1, entities: 1 };
    const current = eventNode('z-current', 'Alice', 1);
    const enhanced = eventNode('a-enhanced', 'Bob', 999);
    enhanced.structured_kv.location = ['王宫'];
    await getDbForChat(chatId).events.bulkPut([current, enhanced]);
    await getDbForChat(chatId).entities.bulkPut([
        entityNode('current-person', 'Alice', 1), entityNode('enhanced-person', 'Bob', 999)
    ]);
    const context = job({ query: 'Alice', unifiedQueries: ['Bob在王宫的经历'] });
    await new KeywordRetrieveStep().execute(context);
    expect(context.data!.keywordCandidates.map((item: any) => item.id)).toEqual(['z-current']);
    expect(context.data!.keywordEntityIds.map((item: any) => item.id)).toEqual(['current-person']);
});

describe('第二阶段相关性与关联筛选', () => {
    it('不同正文只有相同人物命中时如实同分，具体剧情与地点命中后提高对应事件评分', () => {
        const summaries = [
            '念念在钟楼归还怀表。', '念念在码头收到一封信。', '念念在花园修剪玫瑰。', '念念在书房整理旧账本。',
            '念念在集市买了一匹布。', '念念在茶馆听到一段传闻。', '念念在医馆探望病人。', '念念在客栈订了一间房。',
        ];
        const events = Array.from({ length: 1038 }, (_, index) => {
            const event = eventNode('same-score-' + index);
            event.structured_kv.role = index < 388 ? ['方修', '念念'] : ['旁人'];
            event.summary = summaries[index] || '独立归档记忆-' + index;
            return event;
        });
        events[0].structured_kv.event = '钟楼归还怀表';
        events[0].structured_kv.location = ['钟楼'];
        const scorer = new KeywordScorer('念念', '方修、念念');
        events.forEach(event => scorer.observe(event));
        const scored = events.slice(0, 8).map(event => scorer.score(event)!);
        expect(new Set(scored.map(event => event.summary)).size).toBe(8);
        expect(scored.map(event => event.keywordScore)).toEqual(Array(8).fill(0.5641935104317498));
        expect(scored.map(event => event.reason)).toEqual(Array(8).fill('本轮：人物 念念；最近背景：人物 方修、念念'));

        const focused = new KeywordScorer('念念在钟楼归还怀表', '方修、念念');
        events.forEach(event => focused.observe(event));
        const relevant = focused.score(events[0])!;
        const personOnly = focused.score(events[1])!;
        expect(relevant.keywordScore).toBeGreaterThan(scored[0].keywordScore!);
        expect(relevant.keywordScore).toBeGreaterThan(personOnly.keywordScore!);
        expect(relevant.keywordEvidence?.current).toMatchObject({ titleExact: true, locations: ['钟楼'] });
        expect(personOnly.keywordEvidence?.current).toMatchObject({ titleExact: false, locations: [] });
    });

    it('同一人物的多个事件，优先召回本轮明确的钟楼约定，而非最新无关经历', async () => {
        config.keywordTopK = { events: 1, entities: 3 };
        const promise = eventNode('promise', '艾莉丝', 1);
        promise.structured_kv.event = '旧钟楼约定';
        promise.structured_kv.causality = '艾莉丝答应在旧钟楼兑现约定';
        const meal = eventNode('meal', '艾莉丝', 999);
        meal.structured_kv.event = '午餐';
        await getDbForChat(chatId).events.bulkPut([meal, promise]);
        const result = await retriever.search('找艾莉丝兑现旧钟楼约定', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['promise']);
        expect(result.candidates?.[0].reason).toContain('事件标题完整匹配');
        expect(result.candidates?.[0].keywordEvidence.source).toBe('current');
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('没有人物地点匹配时，也能根据事件主题找到旧约定', async () => {
        const promise = eventNode('promise', 'Bob');
        promise.structured_kv.event = '取回怀表';
        await getDbForChat(chatId).events.put(promise);
        const result = await retriever.search('之前取回怀表的事情', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['promise']);
        expect(result.candidates?.[0].keywordEvidence.current.topics).toContain('怀表');
    });

    it('摘要中的独有物品能召回，所有事件共有的普通词会被降权过滤', async () => {
        const events = ['one', 'two', 'three', 'four'].map(id => eventNode(id, 'Bob'));
        events.forEach(event => event.summary = '在这里进行普通讨论');
        events[0].summary += '，并发现红宝石';
        await getDbForChat(chatId).events.bulkPut(events);
        const gem = await retriever.search('红宝石', undefined, { skipContext: true });
        expect(gem.nodes.map(event => event.id)).toEqual(['one']);
        const generic = await retriever.search('普通讨论', undefined, { skipContext: true });
        expect(generic.nodes).toEqual([]);
        expect(generic.filteredRecalls?.some(item => item.reason === '相关性低于最终阈值')).toBe(true);
    });

    it('英文名称采用词边界，Ann 不会因 Anna 被误唤醒', async () => {
        await getDbForChat(chatId).events.put(eventNode('ann', 'Ann'));
        await getDbForChat(chatId).entities.put(entityNode('ann', 'Ann'));
        const result = await retriever.search('Anna在哪里', undefined, { skipContext: true });
        expect(result.nodes).toEqual([]);
        expect(result.recalledEntities).toEqual([]);
    });

    it.each([
        { relations: { Leon: { type: 'friend' } } },
        { relations: [{ target: 'Leon', type: 'friend' }] },
        { relations: { Leon: 'friend' } }
    ])('兼容已有关系格式，仅扩展一层并传入完整归档实体：%j', async ({ relations }) => {
        const alice = entityNode('alice', 'Alice');
        alice.profile.relations = relations;
        const leon = entityNode('leon', 'Leon');
        leon.profile.relations = { Bob: { type: 'friend' } };
        await getDbForChat(chatId).entities.bulkPut([alice, leon, entityNode('bob', 'Bob')]);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.recalledEntities?.map(entity => entity.id)).toEqual(['alice', 'leon']);
        expect(result.recalledEntities?.[1]._recallReason).toContain('Alice → friend → Leon');
        expect(result.relationTraces?.[0].status).toBe('expanded');
        await MacroService.refreshCacheWithNodes(result.nodes, result.recalledEntities);
        expect(MacroService.getEntityStates()).toContain('完整设定-leon');
        expect(MacroService.getEntityStates()).not.toContain('完整设定-bob');
        expect((await getDbForChat(chatId).entities.get('alice'))?.profile.relations).toEqual(relations);
    });

    it('空值、格式错误和不存在的关系目标不会创建实体或中断召回', async () => {
        expect(normalizeEntityRelations(null)).toEqual([]);
        expect(normalizeEntityRelations('Leon')).toEqual([]);
        expect(normalizeEntityRelations([null, 1, { target: ' ' }])).toEqual([]);
        const alice = entityNode('alice', 'Alice');
        alice.profile.relations = { Missing: { type: 'friend' }, Broken: null };
        await getDbForChat(chatId).entities.put(alice);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.recalledEntities?.map(entity => entity.id)).toEqual(['alice']);
        expect(result.relationTraces?.[0].reason).toBe('目标实体不存在');
        expect(await getDbForChat(chatId).entities.count()).toBe(1);
    });

    it('重复别名不任选一个目标；明确名称优先于别名', () => {
        const alice = entityNode('alice', 'Alice');
        alice.profile.relations = { 同伴: { type: 'friend' }, Leon: { type: 'ally' } };
        const leon = entityNode('leon', 'Leon'); leon.aliases = ['同伴'];
        const bob = entityNode('bob', 'Bob'); bob.aliases = ['同伴', 'Leon'];
        const recall = new EntityRelationRecall([alice, leon, bob]);
        const sources = { current: 'Alice', recent: '', background: '', enhanced: '' };
        const result = recall.expand(recall.match(sources), 'Alice', 2, 5);
        expect(result.candidates.map(entity => entity.id)).toEqual(['leon']);
        expect(result.traces.some(trace => trace.reason === '目标名称或别名存在歧义')).toBe(true);
        expect(recall.match({ ...sources, current: '同伴' })).toEqual([]);
    });

    it('兼容逗号别名、大小写和目标两端空格', () => {
        const alice = entityNode('alice', 'Alice'); alice.aliases = ['小艾，艾莉丝'];
        alice.profile.relations = [{ target: ' lEoN ', type: 'friend' }];
        const recall = new EntityRelationRecall([alice, entityNode('leon', 'Leon')]);
        const matched = recall.match({ current: '艾莉丝', recent: '', background: '', enhanced: '' });
        expect(matched[0].id).toBe('alice');
        expect(recall.expand(matched, '艾莉丝', 2, 5).candidates[0].id).toBe('leon');
    });

    it('泛化别名和增强词命中不会继续扩展关系；最近明确人物可用于指代', () => {
        const alice = entityNode('alice', 'Alice'); alice.aliases = ['顾问'];
        alice.profile.relations = { Leon: { type: 'friend' } };
        const recall = new EntityRelationRecall([alice, entityNode('leon', 'Leon')]);
        const sources = { current: '顾问', recent: '', background: '', enhanced: '' };
        expect(recall.expand(recall.match(sources), sources.current, 2, 5).candidates).toEqual([]);
        expect(recall.expand(recall.match({ ...sources, current: '他呢', enhanced: 'Alice' }), '他呢', 2, 5).candidates).toEqual([]);
        expect(recall.expand(recall.match({ ...sources, current: '他呢', recent: 'Alice说过这件事' }), '他呢', 2, 5).candidates[0].id).toBe('leon');
        const mixed = recall.match({ ...sources, recent: 'Alice说过这件事' });
        expect(mixed[0].source).toBe('recent');
        expect(recall.expand(mixed, '顾问', 2, 5).candidates[0].id).toBe('leon');
    });

    it('按本轮关系需求排序，并同时执行单实体与关联总限额', () => {
        const alice = entityNode('alice', 'Alice');
        alice.profile.relations = { Bob: { type: 'friend' }, Leon: { type: 'master' }, Charlie: { type: 'enemy' } };
        const recall = new EntityRelationRecall([alice, ...['Bob', 'Leon', 'Charlie'].map(name => entityNode(name.toLowerCase(), name))]);
        const seeds = recall.match({ current: 'Alice的师父是谁', recent: '', background: '', enhanced: '' });
        const one = recall.expand(seeds, 'Alice的师父是谁', 1, 5);
        expect(one.candidates.map(entity => entity.id)).toEqual(['leon']);
        expect(one.traces.filter(trace => trace.reason === '超过单个实体的关联限额')).toHaveLength(2);
        const total = recall.expand(seeds, 'Alice的师父是谁', 3, 1);
        expect(total.candidates.map(entity => entity.id)).toEqual(['leon']);
        expect(total.traces.filter(trace => trace.reason === '超过关联实体总限额')).toHaveLength(2);
    });

    it('新增关联开关关闭后仍保留直接匹配实体', async () => {
        config.relationRecall = { enabled: false };
        const alice = entityNode('alice', 'Alice'); alice.profile.relations = { Leon: { type: 'friend' } };
        await getDbForChat(chatId).entities.bulkPut([alice, entityNode('leon', 'Leon')]);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.recalledEntities?.map(entity => entity.id)).toEqual(['alice']);
    });

    it('最终事件上限与候选 TopK 独立，淘汰原因进入日志且注入只包含入选事件', async () => {
        config.keywordTopK = { events: 5, entities: 3 };
        config.selection = { eventLimit: 1, maxTokens: 0 };
        await getDbForChat(chatId).events.bulkPut([eventNode('one'), eventNode('two')]);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.nodes).toHaveLength(1);
        expect(result.selectionStats?.candidateEvents).toBe(2);
        expect(result.filteredRecalls?.[0].reason).toBe('超过最终事件数量');
        expect(vi.mocked(RecallLogService.log).mock.calls[0][0].filteredRecalls?.[0].reason).toBe('超过最终事件数量');
        await MacroService.refreshCacheWithNodes(result.nodes, []);
        expect(MacroService.getSummaries()).toContain(result.nodes[0].summary);
        expect(MacroService.getSummaries()).not.toContain('事件-' + result.filteredRecalls![0].id);
    });

    it('按宿主 Token 计数分配预算，事件和直接实体交替，关联最后', async () => {
        tavern.getTokenCountAsync = vi.fn(async () => 40);
        config.selection = { eventLimit: 12, entityLimit: 8, maxTokens: 90, minScore: 0 };
        const context = job({ query: 'Alice' }, { recallConfig: config,
            candidates: ['one', 'two'].map(id => ({ id, summary: id, node: eventNode(id), keywordScore: 0.8 })),
            recalledEntities: [
                { ...entityNode('alice', 'Alice'), _keywordScore: 0.9, _recallSource: 'current' },
                { ...entityNode('leon', 'Leon'), _keywordScore: 0.72, _recallSource: 'relation' }
            ] });
        await new SelectRecallStep().execute(context);
        expect(context.data!.candidates.map((event: any) => event.id)).toEqual(['one']);
        expect(context.data!.recalledEntities.map((entity: any) => entity.id)).toEqual(['alice']);
        expect(context.data!.selectionStats.tokens).toBe(80);
        expect(context.data!.filteredRecalls.every((item: any) => item.reason === '超过召回 Token 预算')).toBe(true);
    });

    it('相同摘要和时间合并，不同时间的同类事件仍保留', async () => {
        config.selection = { eventLimit: 0, maxTokens: 0 };
        const events = ['one', 'two', 'three'].map(id => eventNode(id));
        events.forEach(event => { event.summary = 'Alice来到钟楼'; event.structured_kv.event = '钟楼会面'; event.structured_kv.time_anchor = '约定后第1天'; });
        events[2].structured_kv.time_anchor = '约定后第2天';
        await getDbForChat(chatId).events.bulkPut(events);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.nodes).toHaveLength(2);
        expect(new Set(result.nodes.map(event => event.structured_kv.time_anchor)).size).toBe(2);
        expect(result.filteredRecalls?.some(item => item.reason === '重复事件内容')).toBe(true);
    });

    it('有效 Agentic 事件遵守数量上限，但不被本地阈值和 Token 预算否决', async () => {
        config.selection = { eventLimit: 1, maxTokens: 1, minScore: 1 };
        const one = eventNode('one'); one.is_locked = true;
        await getDbForChat(chatId).events.bulkPut([one, eventNode('two')]);
        const keyword = await retriever.search('Alice', undefined, { skipContext: true });
        expect(keyword.nodes.map(event => event.id)).toEqual(['one']);
        config.selection.eventLimit = 2;
        const agentic = await retriever.agenticSearch([
            { id: 'one', score: 0.2, reason: '需要核对的旧事实' },
            { id: 'two', score: 0.1, reason: '必要背景' }
        ], { query: 'Bob' });
        expect(agentic.agenticDecisionAccepted).toBe(true);
        expect(agentic.nodes.map(event => event.id)).toEqual(['one', 'two']);
        const manual = await retriever.agenticSearch([{ id: 'two', score: 0.1, reason: '手动确认' }],
            { query: 'Bob', mode: 'hybrid', isManualTest: true });
        expect(manual.nodes.map(event => event.id)).toEqual(['two']);
    });

    it('Agentic 空事件决策也可以补充关联实体，不补关键词事件或调用向量', async () => {
        const alice = entityNode('alice', 'Alice'); alice.profile.relations = [{ target: 'Leon', type: 'friend' }];
        await getDbForChat(chatId).events.put(eventNode('keyword'));
        await getDbForChat(chatId).entities.bulkPut([alice, entityNode('leon', 'Leon')]);
        const result = await retriever.agenticSearch([], { query: 'Alice' });
        expect(result.agenticDecisionAccepted).toBe(true);
        expect(result.nodes).toEqual([]);
        expect(result.recalledEntities?.map(entity => entity.id)).toEqual(['alice', 'leon']);
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('混合模式保留高相关向量候选，不改数据库向量且只生成一次查询向量', async () => {
        config.useEmbedding = true;
        config.keywordTopK = { events: 2, entities: 3 };
        const semantic = eventNode('semantic', 'Bob'); semantic.is_embedded = true; semantic.embedding = [1, 0];
        await getDbForChat(chatId).events.bulkPut([semantic, eventNode('keyword')]);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['semantic', 'keyword']);
        expect(result.candidates?.[0].embeddingScore).toBe(1);
        expect((await getDbForChat(chatId).events.get('semantic'))?.embedding).toEqual([1, 0]);
        expect(embeddingService.embed).toHaveBeenCalledTimes(1);
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('重排的辅助权重不会让弱候选压过明显相关的基础结果，0 权重保持原排序', () => {
        const candidates = [{ id: 'strong', summary: '', embeddingScore: 0.9, rerankScore: 0.1 },
            { id: 'weak', summary: '', keywordScore: 0.5, rerankScore: 1 }];
        expect(scoreAndSort(candidates, 0.5, 0.15).map(event => event.id)).toEqual(['strong', 'weak']);
        expect(scoreAndSort(candidates, 0.5, 0)[0].hybridScore).toBe(0.9);
        expect(scoreAndSort(candidates, 0.5, 100)[0].hybridScore).toBeLessThanOrEqual(1);
    });

    it('纯关键词也可选重排；API 返回全零占位时保持本地结果', async () => {
        config.useRerank = true;
        vi.spyOn(rerankService, 'isEnabled').mockReturnValue(true);
        vi.mocked(rerankService.rerank).mockResolvedValue([{ index: 0, relevance_score: 0 }]);
        await getDbForChat(chatId).events.put(eventNode('keyword'));
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['keyword']);
        expect(result.candidates?.[0].hybridScore).toBe(result.candidates?.[0].keywordScore);
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).toHaveBeenCalledTimes(1);
    });

    it('0 重排权重无需调用 API，省略第二阶段配置仍能使用默认值', async () => {
        config.useRerank = true; config.rerankWeight = 0;
        delete config.relationRecall; delete config.selection;
        vi.spyOn(rerankService, 'isEnabled').mockReturnValue(true);
        await getDbForChat(chatId).events.put(eventNode('keyword'));
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['keyword']);
        expect(result.selectionStats?.maxTokens).toBe(4000);
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('固定剧情时间锚点可以辅助检索，排序不把录入时间当作剧情日期', async () => {
        config.keywordTopK = { events: 1, entities: 3 };
        const first = eventNode('first', 'Alice', 999);
        first.structured_kv.time_anchor = '钟楼约定后第1天';
        const second = eventNode('second', 'Alice', 1);
        second.structured_kv.time_anchor = '钟楼约定后第2天';
        await getDbForChat(chatId).events.bulkPut([first, second]);
        const result = await retriever.search('Alice在钟楼约定后第2天做了什么', undefined, { skipContext: true });
        expect(result.nodes.map(event => event.id)).toEqual(['second']);
        expect(result.candidates?.[0].reason).toContain('固定时间锚点匹配');
    });

    it('旧环境没有原生分词时能降级，已有正则触发仍生效', () => {
        vi.spyOn(Intl, 'Segmenter').mockImplementation(() => { throw new Error('unused'); });
        // 显式模拟旧浏览器属性缺失，结束后由 restoreAllMocks 恢复。
        Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined });
        expect(extractRecallTerms('旧钟楼取回怀表')).toContain('怀表');
        expect(extractRecallTerms('please meet Alice')).toContain('alice');
        expect(matchKey('我提到了艾莉丝', '/艾莉[丝斯]/i', true)).toBe(true);
    });

    it('直接命中占满实体 TopK 时，关联不能挤掉直接实体且日志说明原因', async () => {
        config.keywordTopK = { events: 3, entities: 1 };
        const alice = entityNode('alice', 'Alice'); alice.profile.relations = { Leon: { type: 'friend' } };
        await getDbForChat(chatId).entities.bulkPut([alice, entityNode('leon', 'Leon')]);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.recalledEntities?.map(entity => entity.id)).toEqual(['alice']);
        expect(result.relationTraces?.[0].reason).toContain('优先保留直接命中');
    });

    it('最终实体限额和 Token 预算可关闭，候选保留上限仍有效', async () => {
        config.selection = { eventLimit: 0, entityLimit: 0, maxTokens: 0, minScore: 0 };
        config.keywordTopK = { events: 3, entities: 3 };
        const alice = entityNode('alice', 'Alice'); alice.profile.relations = { Leon: { type: 'friend' } };
        await getDbForChat(chatId).entities.bulkPut([alice, entityNode('leon', 'Leon')]);
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.recalledEntities).toHaveLength(2);
        expect(result.selectionStats?.maxTokens).toBe(0);
    });

    it('Token 计数等待期间切换聊天，不提交结果或日志', async () => {
        await getDbForChat(chatId).events.put(eventNode('keyword'));
        tavern.getTokenCountAsync = vi.fn(async () => { tavern.chatId = 'switched'; return 10; });
        const result = await retriever.search('Alice', undefined, { skipContext: true });
        expect(result.nodes).toEqual([]);
        expect(RecallLogService.log).not.toHaveBeenCalled();
    });

    it('关闭关键词事件或把其候选设为 0，仍保留独立向量召回', async () => {
        config.useEmbedding = true;
        config.keywordTopK = { events: 0, entities: 3 };
        const event = eventNode('semantic', 'Bob'); event.is_embedded = true; event.embedding = [1, 0];
        await getDbForChat(chatId).events.put(event);
        expect((await retriever.search('Alice', undefined, { skipContext: true })).nodes.map(event => event.id)).toEqual(['semantic']);
        config.enableEventKeyword = false;
        expect((await retriever.search('Alice', undefined, { skipContext: true })).nodes.map(event => event.id)).toEqual(['semantic']);
    });

    it('常见本轮人物的匹配优先于最近背景的完整事件标题', async () => {
        config.keywordTopK = { events: 1, entities: 3 };
        const events = ['one', 'two', 'three'].map(id => eventNode(id, 'Alice'));
        const old = eventNode('old', 'Bob'); old.structured_kv.event = 'Bob的旧钟楼约定';
        await getDbForChat(chatId).events.bulkPut([...events, old]);
        const context = job({ query: 'Alice', intentContext: 'Bob的旧钟楼约定' });
        await new KeywordRetrieveStep().execute(context);
        expect(context.data!.keywordCandidates[0].node.structured_kv.role).toEqual(['Alice']);
    });

    it('类脑加成不能使弱相关词越过最终阈值，衰减不会否决有效向量候选', async () => {
        const context = job({ query: 'Alice' }, { recallConfig: config,
            candidates: [
                { id: 'weak', summary: '弱匹配', node: eventNode('weak'), keywordScore: 0.25, hybridScore: 0.9 },
                { id: 'vector', summary: '相关语义', node: eventNode('vector'), embeddingScore: 0.4, hybridScore: 0.25 }
            ] });
        await new SelectRecallStep().execute(context);
        expect(context.data!.candidates.map((event: any) => event.id)).toEqual(['vector']);
    });
});


describe('多人物聊天的本轮焦点', () => {
    async function setupConversation() {
        config.keywordTopK = { events: 50, entities: 15 };
        config.selection = { enabled: true, eventLimit: 20, entityLimit: 8, maxTokens: 10000, minScore: 0.3 };
        tavern.characterId = 0;
        tavern.characters = [{ name: '白川' }];
        tavern.chat = [
            { is_user: false, name: '白川', mes: '（白川坐在窗边，翻看纸张。）' },
            { is_user: true, name: '玩家', mes: '我去找另一个人。' },
            { is_user: false, name: '白川', mes: '（阿岚把手撑在桌边，等你接着说。）' }
        ];
        const aEvents = Array.from({ length: 5 }, (_, i) => eventNode('focus-' + i, '阿岚', i + 1));
        const bEvents = Array.from({ length: 20 }, (_, i) => eventNode('background-' + i, '白川', i + 100));
        await getDbForChat(chatId).events.bulkPut([...aEvents, ...bEvents]);
        // 正文生成的 A 尚没有实体档案，不能依赖角色卡或实体表判断焦点。
        await getDbForChat(chatId).entities.put(entityNode('card-person', '白川'));
        return { aEvents, bEvents };
    }

    it.each([false, true])('明确在与 A 互动时，不用背景 B 的独立事件填满 20 条（类脑=%s）', async (brainEnabled) => {
        const { aEvents } = await setupConversation();
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: brainEnabled, workingLimit: 30, shortTermLimit: 35 };
        const result = await retriever.search('阿岚，你还记得以前的事吗？', undefined, { keywordFallback: true });
        expect(new Set(result.nodes.map(event => event.id))).toEqual(new Set(aEvents.map(event => event.id)));
        expect(result.recalledEntities?.map(entity => entity.id)).not.toContain('card-person');
        expect(result.filteredRecalls).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'background-0', reason: '仅命中非本轮人物的背景，缺少本轮剧情联系' })
        ]));
        expect(config.selection?.eventLimit).toBe(20);
    });

    it('本轮仅用“你”时，可由最近正文的唯一人物 A 承接，而非角色卡消息名 B', async () => {
        const { aEvents } = await setupConversation();
        const result = await retriever.search('你还记得以前的事吗？', undefined, { keywordFallback: true });
        expect(new Set(result.nodes.map(event => event.id))).toEqual(new Set(aEvents.map(event => event.id)));
        expect(result.recalledEntities?.map(entity => entity.id)).not.toContain('card-person');
    });

    it('B 对当前话题有具体联系、共同人物、锁定或关联关系时仍保留，不做人物白名单', async () => {
        await setupConversation();
        const relevant = eventNode('related-story', '白川');
        relevant.structured_kv.event = '归还怀表';
        relevant.summary = '白川曾归还怀表。';
        const shared = eventNode('shared-story', '白川');
        shared.structured_kv.role.push('阿岚');
        const locked = eventNode('locked-story', '白川');
        locked.is_locked = true;
        await getDbForChat(chatId).events.bulkPut([relevant, shared, locked]);
        const aEntity = entityNode('focus-person', '阿岚');
        aEntity.profile!.relations = [{ target: '白川', type: 'master' }];
        await getDbForChat(chatId).entities.put(aEntity);
        const result = await retriever.search('阿岚，归还怀表是怎么回事？', undefined, { keywordFallback: true });
        expect(result.nodes.map(event => event.id)).toEqual(expect.arrayContaining(['related-story', 'shared-story', 'locked-story']));
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(false);
        expect(result.recalledEntities?.map(entity => entity.id)).toContain('card-person');
    });

    it('最近同时出现 A/B 或第三人称指代有歧义时，不猜当前人物并误删另一人的记忆', async () => {
        await setupConversation();
        tavern.chat.at(-1).mes = '（阿岚和白川坐在桌边，等你接着说。）';
        const result = await retriever.search('他还记得以前的事吗？', undefined, { keywordFallback: true });
        expect(result.nodes.some(event => event.id.startsWith('focus-'))).toBe(true);
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(true);
    });

    it('忽略草稿与审视剧情中的角色卡 B，只用最近正文 A 判断焦点', async () => {
        const { aEvents } = await setupConversation();
        tavern.chat.at(-1).mes = '<draft_notes>白川是角色卡人物，分析白川的状态。</draft_notes>\n审视剧情：\n- 时间：2021-01-02（星期六）|20:00|晚上\n- 角色状态：白川清醒\n- 姿势：白川站立\n（阿岚把手撑在桌边，等你接着说。）';
        const result = await retriever.search('你还记得吗？', undefined, { keywordFallback: true });
        expect(new Set(result.nodes.map(event => event.id))).toEqual(new Set(aEvents.map(event => event.id)));
        expect(result.recalledEntities?.map(entity => entity.id)).not.toContain('card-person');
    });

    it('最近 A 的具体话题可以保留只记在 B 名下的必要前因', async () => {
        await setupConversation();
        tavern.chat.at(-1).mes = '（阿岚提起了旧怀表的来历，等你接着说。）';
        const relevant = eventNode('prior-cause', '白川');
        relevant.structured_kv.event = '收到旧怀表';
        relevant.summary = '白川在集市收到旧怀表。';
        await getDbForChat(chatId).events.put(relevant);
        const result = await retriever.search('你还记得吗？', undefined, { keywordFallback: true });
        expect(result.nodes.map(event => event.id)).toContain('prior-cause');
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(false);
        expect(result.recalledEntities?.map(entity => entity.id)).toContain('card-person');
    });

    it('事件摘要中明确关联 A 时，不因 role 只记录 B 就误删', async () => {
        await setupConversation();
        const related = eventNode('summary-link', '白川');
        related.summary = '白川曾经向阿岚交付礼物。';
        await getDbForChat(chatId).events.put(related);
        const result = await retriever.search('你还记得吗？', undefined, { keywordFallback: true });
        expect(result.nodes.map(event => event.id)).toContain('summary-link');
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(false);
    });

    it('本轮命中 A 的唯一别名时，沿用现有实体别名规则识别焦点', async () => {
        const { aEvents } = await setupConversation();
        const a = entityNode('focus-person', '阿岚');
        a.aliases = ['岚岚'];
        await getDbForChat(chatId).entities.put(a);
        const result = await retriever.search('岚岚，你还记得吗？', undefined, { keywordFallback: true });
        expect(new Set(result.nodes.map(event => event.id))).toEqual(new Set(aEvents.map(event => event.id)));
    });

    it.each(['他还记得吗？', '大家以前都经历过什么？'])('第三人称歧义或多人话题不根据最近的 A 强行过滤 B：%s', async query => {
        await setupConversation();
        const result = await retriever.search(query, undefined, { keywordFallback: true });
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(true);
    });

    it('不同人物的同名别名有歧义时，不擅自选择最近正文中的 A', async () => {
        await setupConversation();
        const a = entityNode('focus-person', '阿岚');
        const b = entityNode('card-person', '白川');
        a.aliases = b.aliases = ['小白'];
        await getDbForChat(chatId).entities.bulkPut([a, b]);
        const result = await retriever.search('小白，你还记得吗？', undefined, { keywordFallback: true });
        expect(result.nodes.some(event => event.id.startsWith('focus-'))).toBe(true);
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(true);
    });

    it('预处理增强查询明确检索 B 时，保留原有跨人物复查行为', async () => {
        await setupConversation();
        const result = await retriever.search('阿岚，你还记得吗？', ['白川'], { keywordFallback: true });
        expect(result.nodes.some(event => event.id.startsWith('background-'))).toBe(true);
    });

    it('独立向量路仍可保留语义相关的 B 事件，日志不同时把该事件标成已淘汰', async () => {
        await setupConversation();
        config.useEmbedding = true;
        const db = getDbForChat(chatId);
        const vectorEvent = (await db.events.get('background-0'))!;
        vectorEvent.is_embedded = true;
        vectorEvent.embedding = [1, 0];
        await db.events.put(vectorEvent);
        const result = await retriever.search('阿岚，你还记得吗？');
        expect(result.nodes.map(event => event.id)).toContain('background-0');
        expect(result.filteredRecalls?.some(item => item.category === 'event' && item.id === 'background-0')).toBe(false);
        expect(result.filteredRecalls?.some(item => item.id === 'background-1')).toBe(true);
    });

    it('有效 Agentic 决策仍然直通，不用关键词人物筛选否决模型选中的必要背景', async () => {
        await setupConversation();
        const result = await retriever.agenticSearch([
            { id: 'background-0', score: 0.95, reason: 'B 的历史事件是 A 当前话题的必要原因' }
        ], { query: '阿岚，你还记得以前的事吗？' });
        expect(result.agenticDecisionAccepted).toBe(true);
        expect(result.nodes.map(event => event.id)).toEqual(['background-0']);
    });
});


describe('关键词兜底的具体增强证据', () => {
    it.each([false, true])('本轮仅指代时，摘要中的具体物品不被默认阈值淘汰（类脑=%s）', async brain => {
        config.brainRecall = { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: brain };
        const event = eventNode('lost-watch', '旧友');
        event.structured_kv.event = '归还物品';
        event.summary = '旧友曾把怀表交给我，约好见面时归还。';
        await getDbForChat(chatId).events.put(event);
        const result = await retriever.search('你还记得那件事吗？', ['怀表'], { keywordFallback: true, skipContext: true });
        expect(result.nodes.map(item => item.id)).toEqual(['lost-watch']);
        expect(result.candidates?.[0].keywordEvidence.source).toBe('enhanced');
        expect(result.candidates?.[0].keywordScore).toBeGreaterThanOrEqual(0.3);
        expect(result.candidates?.[0].keywordScore).toBeLessThanOrEqual(0.34);
        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(rerankService.rerank).not.toHaveBeenCalled();
    });

    it('旧配置只保存类脑开关时，也保留默认容量并正常召回具体增强摘要', async () => {
        config.brainRecall = { enabled: true } as typeof config.brainRecall;
        const event = eventNode('legacy-brain-watch', '旧友');
        event.structured_kv.event = '归还物品';
        event.summary = '旧友曾把怀表交给我，约好见面时归还。';
        await getDbForChat(chatId).events.put(event);
        const result = await retriever.search('你还记得那件事吗？', ['怀表'], { keywordFallback: true, skipContext: true });
        expect(result.nodes.map(item => item.id)).toEqual(['legacy-brain-watch']);
        expect(brainRecallCache.getConfig().workingLimit).toBe(DEFAULT_BRAIN_RECALL_CONFIG.workingLimit);
    });

    it.each(['recent', 'background'])('具体增强词同时出现在%s时，不因主来源优先级再次漏召回', async source => {
        const input = '你还记得那件事吗？';
        tavern.chat = [{ is_user: false, mes: '我还留着那块怀表。' },
            ...(source === 'background' ? [{ is_user: false, mes: '天气转凉了。' }, { is_user: false, mes: '雨停了。' }] : []),
            { is_user: true, mes: input }];
        const event = eventNode('context-watch', '旧友');
        event.structured_kv.event = '归还物品';
        event.summary = '旧友曾把怀表交给我，约好见面时归还。';
        await getDbForChat(chatId).events.put(event);
        const result = await retriever.search(input, ['怀表'], { keywordFallback: true });
        expect(result.nodes.map(item => item.id)).toEqual(['context-watch']);
        expect(result.candidates?.[0].keywordEvidence.source).toBe(source);
    });

    it.each(['标题', '地点', '时间锚点'])('具体增强%s可形成有效兜底候选', async field => {
        const event = eventNode('specific-evidence', '旧友');
        event.summary = '旧友的独立归档记录';
        event.structured_kv.event = field === '标题' ? '归还怀表' : '归还物品';
        event.structured_kv.location = field === '地点' ? ['钟楼'] : [];
        event.structured_kv.time_anchor = field === '时间锚点' ? '2026-12-01' : '';
        await getDbForChat(chatId).events.put(event);
        const query = field === '标题' ? '归还怀表' : field === '地点' ? '钟楼' : '2026-12-01';
        const result = await retriever.search('你还记得那件事吗？', [query], { keywordFallback: true, skipContext: true });
        expect(result.nodes.map(item => item.id)).toEqual(['specific-evidence']);
    });

    it.each(['皇家', '普通讨论'])('增强泛词或所有事件共有的摘要词不跨过默认阈值：%s', async query => {
        const events = ['common-one', 'common-two'].map(id => {
            const event = eventNode(id, '旧友');
            event.structured_kv.event = '独立经历';
            event.summary = '在皇家进行普通讨论';
            return event;
        });
        await getDbForChat(chatId).events.bulkPut(events);
        const result = await retriever.search('你还记得那件事吗？', [query], { keywordFallback: true, skipContext: true });
        expect(result.nodes).toEqual([]);
        expect(result.filteredRecalls?.some(item => item.reason === '相关性低于最终阈值')).toBe(true);
    });

    it('仅增强人物命中沿用原有低权重，不因具体证据修复提高评分', () => {
        const event = eventNode('person-only');
        const scorer = new KeywordScorer('你还记得那件事吗？', '', '', 'Alice');
        scorer.observe(event);
        expect(scorer.score(event)?.keywordScore).toBeCloseTo(0.32);
    });

    it.each(['高阈值', 'Token预算'])('具体增强摘要仍遵守用户设置的%s', async limit => {
        config.selection = { ...DEFAULT_RECALL_CONFIG.selection,
            ...(limit === '高阈值' ? { minScore: 0.5 } : { maxTokens: 1 }) };
        const event = eventNode('limited-watch', '旧友');
        event.structured_kv.event = '归还物品';
        event.summary = '旧友曾把怀表交给我，约好见面时归还。';
        await getDbForChat(chatId).events.put(event);
        const result = await retriever.search('你还记得那件事吗？', ['怀表'], { keywordFallback: true, skipContext: true });
        expect(result.nodes).toEqual([]);
        expect(result.filteredRecalls?.some(item => item.reason ===
            (limit === '高阈值' ? '相关性低于最终阈值' : '超过召回 Token 预算'))).toBe(true);
    });
});
