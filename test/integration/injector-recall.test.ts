import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { injector } from '@/modules/rag/injection/Injector';
import { retriever } from '@/modules/rag/retrieval/Retriever';
import { preprocessor } from '@/modules/preprocessing';
import { MacroService, TavernEventType } from '@/integrations/tavern';
import { recallDecisionDisplay } from '@/ui/services/RecallDecisionDisplay';

const handlers = new Map<string, (...args: any[]) => any>();
let context: any;
beforeEach(async () => {
    vi.restoreAllMocks();
    recallDecisionDisplay.clear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    context = {
        chatId: 'injector-A',
        chat: [{ name: 'User', is_user: true, mes: 'Alice' }],
        eventSource: {
            on: (event: string, handler: any) => {
                const previous = handlers.get(event);
                handlers.set(event, previous ? async (...args: any[]) => { await previous(...args); await handler(...args); } : handler);
            }
        },
        extensionSettings: {
            engram: {
                apiSettings: {
                    recallConfig: {
                        enabled: false,
                        useKeywordRecall: true,
                        usePreprocessing: false
                    }
                }
            }
        }
    };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    vi.spyOn(preprocessor, 'getConfig').mockReturnValue({
        enabled: false
    } as any);
    vi.spyOn(MacroService, 'refreshCache').mockResolvedValue();
    vi.spyOn(MacroService, 'refreshCacheWithNodes').mockResolvedValue();
    vi.spyOn(retriever, 'search').mockResolvedValue({
        nodes: [{ id: 'event', summary: 'memory' }],
        entries: []
    } as any);
    injector.init();
    await handlers.get(TavernEventType.CHAT_CHANGED)!();
});
afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it('仅关键词模式会执行检索并注入召回结果', async () => {
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(
        [{ id: 'event', summary: 'memory' }],
        [], expect.any(Function)
    );
});

it.each([0, 2])('纯关键词召回无需模型决策也保存实际回执（事件数=%s）', async count => {
    const nodes = Array.from({ length: count }, (_, index) => ({ id: `keyword-${index}`, summary: `记忆 ${index}` }));
    vi.mocked(retriever.search).mockResolvedValue({ nodes: nodes as any, entries: [],
        candidates: nodes.map(node => ({ ...node, keywordScore: 0.8, reason: '本轮关键词匹配' })) });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        decision: '', status: 'applied', events: count,
        appliedDecision: JSON.stringify({ recalls: nodes.map(node => ({ id: node.id, summary: node.summary,
            score: 0.8, scoreDetails: { keywordScore: 0.8 }, reason: '本轮关键词匹配' })) }),
    }));
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(nodes, [], expect.any(Function));
    expect(context.chat[0].mes).toBe('Alice');
});

it('实际回执保留节点摘要与顺序，按最终混合分数展示并保留模型决策原文', async () => {
    const nodes = [
        { id: 'first', summary: 'Alice已兑现城门约定。<script>alert("summary")</script> & <回忆>原始摘要</回忆>' },
        { id: 'second', summary: 'Alice与Bob在山谷见面。' },
        { id: 'third', summary: 'Bob独自返回小镇。' },
    ];
    const modelRecalls = nodes.map((node, index) => ({ id: node.id, score: (index + 1) / 10, reason: '模型原始理由' }));
    const decision = JSON.stringify({ recalls: modelRecalls }, null, 2);
    enableAgentic(modelRecalls);
    context.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = false;
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null, rawOutput: '',
        recallDecision: decision, agenticRecalls: modelRecalls, processingTime: 10 });
    vi.mocked(retriever.search).mockResolvedValue({ nodes: nodes as any, entries: [], candidates: [
        { id: 'third', summary: '候选摘要不能代替实际节点', embeddingScore: 0.3, keywordScore: 0.6, reason: '关键词匹配：Bob' },
        { id: 'first', summary: '候选摘要不能代替实际节点', embeddingScore: 0.2, keywordScore: 0.8, hybridScore: 0.9, reason: '关键词匹配：城门约定' },
        { id: 'second', summary: '候选摘要不能代替实际节点', embeddingScore: 0.95, keywordScore: 0.7, hybridScore: 0.75, reason: '关键词匹配：山谷' },
    ] });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledTimes(1);
    const receipt = display.mock.calls[0][2];
    expect(receipt.decision).toBe(decision);
    expect(receipt.events).toBe(3);
    expect(JSON.parse(receipt.appliedDecision!).recalls).toEqual([
        { id: 'first', summary: nodes[0].summary, score: 0.9,
            scoreDetails: { keywordScore: 0.8, embeddingScore: 0.2 }, reason: '关键词匹配：城门约定' },
        { id: 'second', summary: nodes[1].summary, score: 0.75,
            scoreDetails: { keywordScore: 0.7, embeddingScore: 0.95 }, reason: '关键词匹配：山谷' },
        { id: 'third', summary: nodes[2].summary, score: 0.6,
            scoreDetails: { keywordScore: 0.6, embeddingScore: 0.3 }, reason: '关键词匹配：Bob' },
    ]);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(nodes, [], expect.any(Function));
    expect(context.chat[0].mes).toBe('Alice');
});

it('简短事件标题取自实际节点，回执仍保存完整摘要和最终分数', async () => {
    const summary = 'Alice在城门兑现约定。\n' + '完整历史摘要含角色、地点和经过。'.repeat(20)
        + '\n<script>alert("原始摘要")</script> & <回忆>完整内容</回忆>';
    const nodes = [{ id: 'titled-event', summary, structured_kv: { event: ' \n 城门约定兑现 \t ' } }];
    vi.mocked(retriever.search).mockResolvedValue({ nodes, entries: [], candidates: [{
        id: 'titled-event', summary: '候选摘要不能作为事件标题', title: '候选伪标题',
        node: { ...nodes[0], summary: '候选摘要', structured_kv: { event: '候选事件主题' } },
        embeddingScore: 0.9, keywordScore: 0.8, hybridScore: 0.7, reason: '本轮关键词匹配：城门约定',
    }] } as any);
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledTimes(1);
    const receipt = display.mock.calls[0][2];
    expect(JSON.parse(receipt.appliedDecision!).recalls).toEqual([{ id: 'titled-event', summary,
        title: '城门约定兑现', score: 0.7, scoreDetails: { keywordScore: 0.8, embeddingScore: 0.9 },
        reason: '本轮关键词匹配：城门约定' }]);
    expect(receipt.events).toBe(1);
    expect(nodes[0].summary).toBe(summary);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(nodes, [], expect.any(Function));
    expect(context.chat[0].mes).toBe('Alice');
});

it('实际事件主题为空白、非字符串或缺失时，回执不从候选伪造标题', async () => {
    const nodes = [
        { id: 'blank-title', summary: '第一条完整摘要', structured_kv: { event: ' \n\t ' } },
        { id: 'invalid-title', summary: '第二条完整摘要', structured_kv: { event: 42 } },
        { id: 'missing-title', summary: '第三条完整摘要' },
    ];
    vi.mocked(retriever.search).mockResolvedValue({ nodes, entries: [], candidates: nodes.map(node => ({
        id: node.id, summary: '候选伪摘要', title: '候选伪标题', hybridScore: 0.8, reason: '本轮关键词匹配',
    })) } as any);
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(JSON.parse(display.mock.calls[0][2].appliedDecision!).recalls).toEqual(nodes.map(node => ({
        id: node.id, summary: node.summary, score: 0.8, reason: '本轮关键词匹配',
    })));
    expect(context.chat[0].mes).toBe('Alice');
});

it('同人物关键词事件分别保存真实摘要、基础分和类脑后的完整排序分', async () => {
    const nodes = [
        { id: 'hug', summary: '念念在门口主动拥抱方修。', structured_kv: { event: '拥抱' } },
        { id: 'promise', summary: '方修承诺明天陪念念去医院复查。', structured_kv: { event: '承诺' } },
    ];
    const keywordScore = 0.5060494315050614;
    const hybridScore = keywordScore * 1.05;
    vi.mocked(retriever.search).mockResolvedValue({ nodes, entries: [], candidates: nodes.map(node => ({
        id: node.id, keywordScore, hybridScore, _brainIntensity: 0.625,
        reason: '最近背景：人物 方修、念念',
    })) } as any);
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(JSON.parse(display.mock.calls[0][2].appliedDecision!).recalls).toEqual(nodes.map(node => ({
        id: node.id, title: node.structured_kv.event, summary: node.summary, score: hybridScore,
        scoreDetails: { keywordScore, brainIntensity: 0.625 }, reason: '最近背景：人物 方修、念念',
    })));
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(nodes, [], expect.any(Function));
});

it('回执只保存有效评分，零分仍保留，不将无效分数写成 null', async () => {
    const nodes = [{ id: 'invalid', summary: '无有效评分' }, { id: 'zero', summary: '有效零分' }];
    vi.mocked(retriever.search).mockResolvedValue({ nodes, entries: [], candidates: [
        { id: 'invalid', keywordScore: NaN, embeddingScore: Infinity, hybridScore: NaN, _brainIntensity: NaN },
        { id: 'zero', keywordScore: 0, hybridScore: 0, _brainIntensity: 0 },
    ] } as any);
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(JSON.parse(display.mock.calls[0][2].appliedDecision!).recalls).toEqual([
        { id: 'invalid', summary: nodes[0].summary, reason: '' },
        { id: 'zero', summary: nodes[1].summary, score: 0, scoreDetails: { keywordScore: 0, brainIntensity: 0 }, reason: '' },
    ]);
});

it.each(['disabled', 'query', 'failure'])('普通召回没有 Agentic 原文也生成回执（预处理=%s）', async mode => {
    Object.assign(context.extensionSettings.engram.apiSettings.recallConfig, {
        enabled: true, useAgenticRAG: false, usePreprocessing: mode !== 'disabled',
    });
    vi.mocked(preprocessor.getConfig).mockReturnValue({ enabled: true, autoTrigger: true } as any);
    const process = vi.spyOn(preprocessor, 'process');
    if (mode === 'failure') {process.mockRejectedValue(new Error('preprocessing failed'));}
    else {process.mockResolvedValue({ success: true, output: null, query: '旧约定', rawOutput: '', processingTime: 10 });}
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', mode === 'query' ? ['旧约定'] : undefined);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        decision: '', status: 'applied', events: 1, appliedDecision: '{"recalls":[{"id":"event","summary":"memory","reason":""}]}',
    }));
    expect(context.chat[0].mes).toBe('Alice');
});

it('Agentic 缺少原始决策时仍保存关键词兜底回执', async () => {
    enableAgentic([]);
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        decision: '', status: 'fallback', events: 1, appliedDecision: '{"recalls":[{"id":"event","summary":"memory","reason":""}]}',
        detail: expect.stringContaining('关键词兜底'),
    }));
});

it('输入框中的纯关键词召回也生成待绑定消息的回执', async () => {
    context.chat = [{ name: 'Assistant', is_user: false, mes: '已有回复' }];
    const textarea = { value: 'Alice' };
    vi.spyOn(document, 'querySelector').mockImplementation(selector => selector === '#send_textarea' ? textarea as any : null);
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    const pending = vi.spyOn(recallDecisionDisplay, 'recordPending').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined);
    expect(pending).toHaveBeenCalledWith('injector-A', 'Alice', expect.objectContaining({
        decision: '', status: 'applied', events: 1, appliedDecision: '{"recalls":[{"id":"event","summary":"memory","reason":""}]}',
    }));
    expect(display).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Alice');
});

it.each(['edit', 'chat', 'cancel'])('过期关键词召回不能保存当前消息回执（%s）', async change => {
    const controller = new AbortController();
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        if (change === 'edit') {context.chat[0].mes = '新问题';}
        else if (change === 'chat') {context.chatId = 'injector-B';}
        else {controller.abort();}
        return { nodes: [{ id: 'old-event', summary: '旧结果' } as any], entries: [] };
    });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    const pending = vi.spyOn(recallDecisionDisplay, 'recordPending').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false, signal: controller.signal }, false);
    expect(display).not.toHaveBeenCalled();
    expect(pending).not.toHaveBeenCalled();
});

it('关闭全部召回功能时不执行检索', async () => {
    context.extensionSettings.engram.apiSettings.recallConfig.useKeywordRecall = false;
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.search).not.toHaveBeenCalled();
});

it('检索返回前切换聊天时，不能将旧结果注入新聊天', async () => {
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        context.chatId = 'injector-B';
        return {
            nodes: [{ id: 'old-event', summary: 'A memory' }],
            entries: []
        } as any;
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});

it('离开聊天后又返回同一聊天，旧请求也不能覆盖当前召回', async () => {
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        context.chatId = 'injector-B'; await handlers.get(TavernEventType.CHAT_CHANGED)!();
        context.chatId = 'injector-A'; context.chat = [{ name: 'User', is_user: true, mes: '新的问题' }];
        await handlers.get(TavernEventType.CHAT_CHANGED)!();
        return { nodes: [{ id: 'old-event', summary: '旧请求结果' }], entries: [] } as any;
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});

it('等待检索时本轮消息被编辑，不注入旧问题的结果', async () => {
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        context.chat[0].mes = '修改后的问题';
        return { nodes: [{ id: 'old-event', summary: '旧问题结果' }], entries: [] } as any;
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});

it('纯关键词模式保留本轮用户输入里的标签原文', async () => {
    const original = '请解释 <think>用户的原始数据</think> 这段内容';
    context.chat[0].mes = original;
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(context.chat[0].mes).toBe(original);
});

it('生成信号取消后，不应用晚到的召回结果', async () => {
    const controller = new AbortController();
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        controller.abort(); return { nodes: [{ id: 'old', summary: '旧结果' }], entries: [] } as any;
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false, signal: controller.signal }, false);
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});

it('取消后立即重试同一消息，旧任务未返回也不会阻止新召回', async () => {
    const controller = new AbortController();
    let finishOld!: (result: any) => void;
    vi.mocked(retriever.search).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    const oldParams = { automatic_trigger: false, signal: controller.signal };
    const oldRun = handle('normal', oldParams, false);
    await vi.waitFor(() => expect(retriever.search).toHaveBeenCalledTimes(1));
    controller.abort();
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
    finishOld({ nodes: [{ id: 'old', summary: '旧结果' }], entries: [] });
    await oldRun;
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledTimes(1);
    expect(context.chat[0]._engram_processed).toBe(true);
});

it('取消的召回结束后，重新生成不能沿用未完成的缓存', async () => {
    const controller = new AbortController();
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        controller.abort(); return { nodes: [], entries: [] };
    });
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    const params = { automatic_trigger: false, signal: controller.signal };
    await handle('normal', params, false);
    await handle('regenerate', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
});

it('等待检索时消息被修改，下一次请求仍可检索新问题', async () => {
    vi.mocked(retriever.search).mockImplementationOnce(async () => {
        context.chat[0].mes = '修改后的问题';
        return { nodes: [], entries: [] };
    });
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenLastCalledWith('修改后的问题', undefined);
    expect(retriever.search).toHaveBeenCalledTimes(2);
});

it.each(['regenerate', 'swipe'])('已有助手回复时，%s 能重新召回编辑后的用户问题', async type => {
    context.chat[0]._engram_processed = true;
    context.chat[0].mes = '编辑后的问题';
    context.chat.push({ name: 'Assistant', is_user: false, mes: '待替换的回复' });
    await handlers.get(TavernEventType.MESSAGE_EDITED)!(0);
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(type, { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('编辑后的问题', undefined);
});

it('已成功追加预处理内容的消息，在重新生成时不再次追加', async () => {
    enableAgentic([]);
    vi.mocked(preprocessor.getConfig).mockReturnValue({ enabled: true, autoTrigger: true, templateId: 'append' } as any);
    context.extensionSettings.engram.apiSettings.promptTemplates = [{ id: 'append', injectionMode: 'append' }];
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: '补充信息', query: null,
        rawOutput: '', processingTime: 0, agenticRecalls: [] });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: true });
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    expect(context.chat[0].mes).toBe('Alice\n\n补充信息');
    await vi.advanceTimersByTimeAsync(1000);
    context.chat.push({ is_user: false, mes: '已有回复' });
    await handlers.get(TavernEventType.GENERATION_ENDED)!();
    await handle('regenerate', { automatic_trigger: false }, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(1);
    expect(context.chat[0].mes).toBe('Alice\n\n补充信息');
});

it('Agentic 无效后仍保留没有正文改写的检索增强词', async () => {
    enableAgentic([{ id: 'missing', score: 0.9, reason: '' }]);
    vi.mocked(preprocessor.process).mockResolvedValue({
        success: true, output: null, query: 'Alice的旧约定', rawOutput: '', processingTime: 0,
        agenticRecalls: [{ id: 'missing', score: 0.9, reason: '' }]
    });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({
        nodes: [], entries: [], agenticDecisionAccepted: false
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', ['Alice的旧约定'], { keywordFallback: true, mode: 'keyword' });
    expect(context.chat[0].mes).toBe('Alice');
});

it('Agentic 异常发生时若已切换聊天，不再用旧输入触发新聊天的兜底检索', async () => {
    enableAgentic([{ id: 'old', score: 0.9, reason: '' }]);
    vi.spyOn(retriever, 'agenticSearch').mockImplementationOnce(async () => {
        context.chatId = 'injector-B';
        throw new Error('old request failed');
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.search).not.toHaveBeenCalled();
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});

function enableAgentic(recalls: any[] | undefined) {
    Object.assign(context.extensionSettings.engram.apiSettings.recallConfig, {
        enabled: true,
        useAgenticRAG: true,
        usePreprocessing: true
    });
    vi.mocked(preprocessor.getConfig).mockReturnValue({
        enabled: true,
        autoTrigger: true
    } as any);
    vi.spyOn(preprocessor, 'process').mockResolvedValue({
        success: true,
        output: null,
        query: null,
        rawOutput: '',
        processingTime: 0,
        agenticRecalls: recalls
    });
}

it('Agentic 复查后的空列表必须先执行关键词检索，再注入结果', async () => {
    enableAgentic([]);
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({
        nodes: [],
        entries: [],
        recalledEntities: [],
        agenticDecisionAccepted: true
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.agenticSearch).not.toHaveBeenCalled();
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith([{ id: 'event', summary: 'memory' }], [], expect.any(Function));
    expect(context.chat[0].mes).toBe('Alice');
});

it('Agentic 空决策的关键词兜底同时传递命中的事件和实体', async () => {
    enableAgentic([]);
    const entities = [{ id: 'alice', description: '完整设定' }];
    vi.mocked(retriever.search).mockResolvedValue({
        nodes: [{ id: 'event', summary: 'memory' }],
        entries: [],
        recalledEntities: entities,
    } as any);
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(
        [{ id: 'event', summary: 'memory' }],
        entities, expect.any(Function)
    );
});

it('Agentic ID 全部无效时执行关键词兜底', async () => {
    enableAgentic([{ id: 'missing', score: 0.9, reason: '' }]);
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({
        nodes: [],
        entries: [],
        agenticDecisionAccepted: false
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
});

it('Agentic 请求失败时仍可降级关键词检索', async () => {
    enableAgentic([{ id: 'event', score: 0.9, reason: '' }]);
    vi.spyOn(retriever, 'agenticSearch').mockRejectedValue(
        new Error('request failed')
    );
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
});

it('Agentic 决策无法解析时不当成有效空列表，仍使用传统检索', async () => {
    enableAgentic(undefined);
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({
        nodes: [],
        entries: []
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(retriever.agenticSearch).not.toHaveBeenCalled();
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
});

it('传统检索为空也显式清除之前的事件和实体选择', async () => {
    vi.mocked(retriever.search).mockResolvedValueOnce({
        nodes: [],
        entries: [],
        recalledEntities: []
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith([], [], expect.any(Function));
});

it('Agentic 返回前切换聊天时不能把旧事件或实体传给新聊天', async () => {
    enableAgentic([{ id: 'old', score: 0.9, reason: '' }]);
    vi.spyOn(retriever, 'agenticSearch').mockImplementationOnce(async () => {
        context.chatId = 'injector-B';
        return {
            nodes: [{ id: 'old', summary: '旧记忆' }],
            entries: [],
            recalledEntities: [{ id: 'old-entity' }],
            agenticDecisionAccepted: true
        } as any;
    });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!(
        'normal',
        { automatic_trigger: false },
        false
    );
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
});

it.each([true, false])('按实际应用结果显示 Agentic 回执（accepted=%s），不改写用户正文', async accepted => {
    const recalls = [{ id: 'event', score: 0.9, reason: '本轮需要' }];
    enableAgentic(recalls);
    const decision = JSON.stringify({ recalls });
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null,
        rawOutput: '<recall_decision>' + decision + '</recall_decision>', recallDecision: decision,
        agenticRecalls: recalls, processingTime: 10 });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: accepted ? [{ id: 'event' } as any] : [],
        entries: [], agenticDecisionAccepted: accepted });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        decision, status: accepted ? 'applied' : 'fallback', events: 1,
    }));
    expect(JSON.parse(display.mock.calls[0][2].appliedDecision!).recalls).toEqual([
        { id: 'event', ...(accepted ? {} : { summary: 'memory' }), reason: '' },
    ]);
    expect(context.chat[0].mes).toBe('Alice');
});

it.each([{ modelCount: 0, appliedCount: 4 }, { modelCount: 7, appliedCount: 2 }, { modelCount: 2, appliedCount: 5 }])(
    '兜底回执保存实际列表，避免模型 %j 条与实际条数混用', async ({ modelCount, appliedCount }) => {
        const recalls = Array.from({ length: modelCount }, (_, index) => ({ id: `invalid-model-${index}`, score: 0.9, reason: '模型候选' }));
        enableAgentic(recalls);
        const decision = JSON.stringify({ recalls });
        vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null,
            rawOutput: '', recallDecision: decision, agenticRecalls: recalls, processingTime: 10 });
        vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: false });
        const nodes = Array.from({ length: appliedCount }, (_, index) => ({ id: `actual-${index}`, summary: `实际事件 ${index}` }));
        vi.mocked(retriever.search).mockResolvedValue({ nodes: nodes as any, entries: [],
            candidates: nodes.map(node => ({ ...node, keywordScore: 0.8, reason: '本轮关键词匹配' })) });
        const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
        await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
        const saved = display.mock.calls[0][2];
        expect(saved).toMatchObject({ decision, status: 'fallback', events: appliedCount });
        const actual = JSON.parse(saved.appliedDecision!);
        expect(actual.recalls.map((item: any) => item.id)).toEqual(nodes.map(node => node.id));
        expect(actual.recalls.map((item: any) => item.summary)).toEqual(nodes.map(node => node.summary));
        expect(actual.recalls).toHaveLength(saved.events);
        expect(actual.recalls.every((item: any) => item.score === 0.8 && item.reason === '本轮关键词匹配')).toBe(true);
        expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith(nodes, [], expect.any(Function));
    }
);

it('空决策显示关键词兜底回执和实际事件数', async () => {
    enableAgentic([]);
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null,
        rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: true });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'fallback', events: 1, detail: expect.stringContaining('关键词兜底'),
    }));
    expect(retriever.search).toHaveBeenCalledTimes(1);
});

it('关键词开关关闭时，Agentic 空决策仍发起本次关键词兜底并保留增强词', async () => {
    enableAgentic([]);
    context.extensionSettings.engram.apiSettings.recallConfig.useKeywordRecall = false;
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: '旧约定',
        rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', ['旧约定'], { keywordFallback: true, mode: 'keyword' });
    expect(context.extensionSettings.engram.apiSettings.recallConfig.useKeywordRecall).toBe(false);
});

it('关键词兜底仍未命中时如实显示，清除旧召回选择后继续', async () => {
    enableAgentic([]);
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null,
        rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], recalledEntities: [] });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'fallback', events: 0, detail: expect.stringContaining('未命中相关事件'),
    }));
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith([], [], expect.any(Function));
});

it('关键词兜底零事件后追加复查，最终只保存复查命中的实际事件', async () => {
    enableAgentic([]);
    const emptyDecision = '{"recalls":[]}';
    const recalls = [{ id: 'retried-event', score: 0.9, reason: '复查找回旧约定' }];
    const decision = JSON.stringify({ recalls });
    vi.mocked(preprocessor.process)
        .mockResolvedValueOnce({ success: true, output: null, query: '旧约定', rawOutput: '',
            recallDecision: emptyDecision, agenticRecalls: [], agenticRetried: true, processingTime: 10 })
        .mockResolvedValueOnce({ success: true, output: '复查正文不能写入用户消息', query: null, rawOutput: '',
            recallDecision: decision, agenticRecalls: recalls, processingTime: 10 });
    vi.mocked(retriever.search).mockResolvedValueOnce({ nodes: [], entries: [], recalledEntities: [] });
    const nodes = [{ id: 'retried-event', summary: '旧约定' }];
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: nodes as any, entries: [], agenticDecisionAccepted: true,
        candidates: nodes.map(node => ({ ...node, embeddingScore: 0.9, reason: '复查找回旧约定' })) });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(2);
    expect(preprocessor.process).toHaveBeenNthCalledWith(2, 'Alice', expect.objectContaining({
        recallRetry: { previousDecision: emptyDecision, query: '旧约定' },
    }));
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(retriever.agenticSearch).toHaveBeenCalledWith(recalls, { query: 'Alice' });
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith(nodes, [], expect.any(Function));
    expect(display).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        decision, status: 'applied', events: 1,
        appliedDecision: '{"recalls":[{"id":"retried-event","summary":"旧约定","score":0.9,"reason":"复查找回旧约定"}]}',
        detail: expect.stringContaining('复查'),
    }));
    expect(context.chat[0].mes).toBe('Alice');
});

it('关键词兜底复查仍为零时停止，不重复扫描相同增强词或无限复查', async () => {
    enableAgentic([]);
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: '旧约定',
        rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], recalledEntities: [] });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: false });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(retriever.agenticSearch).not.toHaveBeenCalled();
    expect(display).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'fallback', events: 0, appliedDecision: '{"recalls":[]}',
        detail: expect.stringContaining('未命中相关事件'),
    }));
    expect(display.mock.calls[0][2].detail).toContain('复查');
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith([], [], expect.any(Function));
});

it.each(['agentic', 'keyword'])('首次关键词检索已推进类脑时，复查召回跳过重复更新（%s）', async mode => {
    enableAgentic([]);
    const recalls = mode === 'agentic' ? [{ id: 'retried-event', score: 0.9, reason: '复查命中' }] : [];
    vi.mocked(preprocessor.process)
        .mockResolvedValueOnce({ success: true, output: null, query: '旧约定', rawOutput: '',
            recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 })
        .mockResolvedValueOnce({ success: true, output: null, query: 'Alice在城门的承诺', rawOutput: '',
            recallDecision: JSON.stringify({ recalls }), agenticRecalls: recalls, processingTime: 10 });
    const nodes = [{ id: 'retried-event', summary: '复查后的实际事件' }];
    vi.mocked(retriever.search)
        .mockResolvedValueOnce({ nodes: [], entries: [], recalledEntities: [{ id: 'entity', description: '已命中实体资料' }],
            brainRoundApplied: true } as any)
        .mockResolvedValue({ nodes: nodes as any, entries: [] });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: nodes as any, entries: [], agenticDecisionAccepted: true });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    if (mode === 'agentic') {
        expect(retriever.agenticSearch).toHaveBeenCalledWith(recalls, { query: 'Alice', skipBrainUpdate: true });
        expect(retriever.search).toHaveBeenCalledTimes(1);
    } else {
        expect(retriever.search).toHaveBeenNthCalledWith(2, 'Alice', expect.arrayContaining(['Alice在城门的承诺']),
            { keywordFallback: true, mode: 'keyword', skipBrainUpdate: true });
        expect(retriever.search).toHaveBeenCalledTimes(2);
        expect(retriever.agenticSearch).not.toHaveBeenCalled();
    }
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith(nodes, expect.any(Array), expect.any(Function));
    expect(display).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({ events: 1 }));
    expect(JSON.parse(display.mock.calls[0][2].appliedDecision!).recalls.map((item: any) => item.id)).toEqual(['retried-event']);
});

it('复查更新增强词后再次关键词召回，保存第二次命中的最终列表', async () => {
    enableAgentic([]);
    vi.mocked(preprocessor.process)
        .mockResolvedValueOnce({ success: true, output: null, query: '旧约定', rawOutput: '',
            recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 })
        .mockResolvedValueOnce({ success: true, output: null, query: 'Alice在城门的承诺', rawOutput: '',
            recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    const nodes = [{ id: 'new-keyword-event', summary: '城门承诺' }];
    vi.mocked(retriever.search)
        .mockResolvedValueOnce({ nodes: [], entries: [], recalledEntities: [] })
        .mockResolvedValueOnce({ nodes: nodes as any, entries: [],
            candidates: nodes.map(node => ({ ...node, keywordScore: 0.8, reason: '复查增强词匹配' })) });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenNthCalledWith(2, 'Alice', expect.arrayContaining(['Alice在城门的承诺']),
        { keywordFallback: true, mode: 'keyword' });
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith(nodes, [], expect.any(Function));
    expect(display).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'fallback', events: 1, detail: expect.stringContaining('复查'),
        appliedDecision: '{"recalls":[{"id":"new-keyword-event","summary":"城门承诺","score":0.8,"scoreDetails":{"keywordScore":0.8},"reason":"复查增强词匹配"}]}',
    }));
});

it.each(['throw', 'unsuccessful'])('关键词兜底后的复查失败仍保存零事件回执并继续生成（%s）', async failure => {
    enableAgentic([]);
    vi.mocked(preprocessor.process).mockResolvedValueOnce({ success: true, output: null, query: null,
        rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    if (failure === 'throw') {vi.mocked(preprocessor.process).mockRejectedValueOnce(new Error('retry failed'));}
    else {vi.mocked(preprocessor.process).mockResolvedValueOnce({ success: false, output: null, query: null,
        rawOutput: '', error: 'retry failed', processingTime: 10 });}
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], recalledEntities: [] });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'fallback', events: 0, appliedDecision: '{"recalls":[]}', detail: expect.stringContaining('复查'),
    }));
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith([], [], expect.any(Function));
    expect(context.chat[0].mes).toBe('Alice');
});

it.each(['cancel', 'chat', 'preprocess_cancel'])('等待零事件复查期间取消或切换聊天不能应用晚到结果（%s）', async change => {
    enableAgentic([]);
    const controller = new AbortController();
    vi.mocked(preprocessor.process)
        .mockResolvedValueOnce({ success: true, output: null, query: null, rawOutput: '',
            recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 })
        .mockImplementationOnce(async () => {
            if (change === 'cancel') {controller.abort();}
            else if (change === 'chat') {context.chatId = 'injector-B';}
            else {return { success: false, error: '用户取消', output: null, query: null, rawOutput: '', processingTime: 10 };}
            return { success: true, output: null, query: '过期增强词', rawOutput: '',
                recallDecision: '{"recalls":[{"id":"late-event","score":0.9,"reason":"旧请求"}]}',
                agenticRecalls: [{ id: 'late-event', score: 0.9, reason: '旧请求' }], processingTime: 10 };
        });
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], recalledEntities: [] });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [{ id: 'late-event' } as any], entries: [], agenticDecisionAccepted: true });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false, signal: controller.signal }, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(retriever.agenticSearch).not.toHaveBeenCalled();
    expect(display).not.toHaveBeenCalled();
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 'late-event' })]), expect.any(Array), expect.any(Function)
    );
});

it('首次预处理返回用户取消时停止后续召回并释放标记，允许立即重发', async () => {
    enableAgentic([]);
    vi.mocked(preprocessor.process).mockResolvedValueOnce({ success: false, error: '用户取消',
        output: null, query: null, rawOutput: '', processingTime: 10 });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: false });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    const params: any = { automatic_trigger: false };
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', params, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(1);
    expect(retriever.search).not.toHaveBeenCalled();
    expect(retriever.agenticSearch).not.toHaveBeenCalled();
    expect(MacroService.refreshCacheWithNodes).not.toHaveBeenCalled();
    expect(display).not.toHaveBeenCalled();
    expect(params._engram_processed).toBeUndefined();
    expect(context.chat[0]._engram_processed).toBeUndefined();
    await handle('normal', params, false);
    expect(preprocessor.process).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith([{ id: 'event', summary: 'memory' }], [], expect.any(Function));
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({ status: 'fallback', events: 1 }));
    expect(context.chat[0].mes).toBe('Alice');
});

it('纯关键词零事件时不因启用 Agentic 配置意外追加模型调用', async () => {
    context.extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = true;
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], recalledEntities: [] });
    const process = vi.spyOn(preprocessor, 'process');
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(process).not.toHaveBeenCalled();
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        decision: '', status: 'applied', events: 0, appliedDecision: '{"recalls":[]}',
    }));
});

it('Agentic 标记为接受但实际返回零事件时仍走关键词兜底', async () => {
    enableAgentic([{ id: 'event', score: 0.9, reason: '' }]);
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: true });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
});

it('关闭回执展示不影响有效 Agentic 决策的执行和注入', async () => {
    enableAgentic([]);
    context.extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt = false;
    vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null,
        rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: [], entries: [], agenticDecisionAccepted: true });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(retriever.agenticSearch).not.toHaveBeenCalled();
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledWith([{ id: 'event', summary: 'memory' }], [], expect.any(Function));
    expect(retriever.search).toHaveBeenCalledWith('Alice', undefined, { keywordFallback: true, mode: 'keyword' });
    expect(context.chat[0].mes).toBe('Alice');
});

it.each(['edit', 'chat', 'cancel'])('过期预处理结果不能展示为当前消息回执（%s）', async change => {
    enableAgentic([]);
    const controller = new AbortController();
    vi.mocked(preprocessor.process).mockImplementationOnce(async () => {
        if (change === 'edit') {context.chat[0].mes = '新问题';}
        else if (change === 'chat') {context.chatId = 'injector-B';}
        else {controller.abort();}
        return { success: true, output: null, query: null, rawOutput: '',
            recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 };
    });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false, signal: controller.signal }, false);
    expect(display).not.toHaveBeenCalled();
});


it.each(['normal', 'regenerate', 'swipe'])('召回成功后模型连接失败，%s 重试复用结果而不依赖消息对象上的标记', async type => {
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    const clear = vi.spyOn(recallDecisionDisplay, 'clearMessage');
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    const receipt = display.mock.calls[0][2];
    await vi.advanceTimersByTimeAsync(1000);
    // 429 / 524 后酒馆结束本次生成，并用新的参数、消息对象发起下一次模型请求。
    await handlers.get(TavernEventType.GENERATION_ENDED)!();
    context.chat = context.chat.map(({ _engram_processed, ...message }: any) => ({ ...message }));
    await handle(type, { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenLastCalledWith('injector-A', context.chat[0], receipt);
    expect(context.chat[0]._engram_processed).toBe(true);
});

it('召回成功后模型请求被终止，换新请求信号也不重新召回', async () => {
    const controller = new AbortController();
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false, signal: controller.signal }, false);
    controller.abort();
    await handlers.get(TavernEventType.GENERATION_STOPPED)!();
    await vi.advanceTimersByTimeAsync(1000);
    delete context.chat[0]._engram_processed;
    await handle('normal', { automatic_trigger: false, signal: new AbortController().signal }, false);
    expect(retriever.search).toHaveBeenCalledTimes(1);
});

it.each(['normal', 'regenerate'])('模型重试删除本轮助手回复时，%s 保留已成功的召回', async type => {
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    context.chat.push({ name: 'Assistant', is_user: false, mes: '失败的回复' });
    context.chat.pop();
    await handlers.get(TavernEventType.MESSAGE_DELETED)!(1);
    delete context.chat[0]._engram_processed;
    await handle(type, { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(1);
});

it.each(['normal', 'regenerate'])('召回成功后编辑用户问题，%s 即便复用请求参数也重新召回', async type => {
    const params = { automatic_trigger: false };
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', params, false);
    await vi.advanceTimersByTimeAsync(1000);
    context.chat[0].mes = '编辑后的问题';
    await handlers.get(TavernEventType.MESSAGE_EDITED)!(0);
    await handle(type, params, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenLastCalledWith('编辑后的问题', undefined);
});

it('本轮用户消息被删除后同文重发，不复用上一次成功召回', async () => {
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    context.chat.pop();
    await handlers.get(TavernEventType.MESSAGE_DELETED)!(0);
    context.chat.push({ name: 'User', is_user: true, mes: 'Alice' });
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
});

it('检索失败不保存成功缓存，同一消息和请求参数可以立即重试召回', async () => {
    vi.mocked(retriever.search).mockRejectedValueOnce(new Error('检索失败'));
    const params = { automatic_trigger: false };
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', params, false);
    await handle('normal', params, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
    expect(MacroService.refreshCacheWithNodes).toHaveBeenCalledTimes(1);
});

it('成功的空召回也可复用，模型重试不会再次检索或恢复旧事件', async () => {
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], recalledEntities: [] });
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    await vi.advanceTimersByTimeAsync(1000);
    delete context.chat[0]._engram_processed;
    const refresh = vi.spyOn(MacroService, 'refreshEngramCache').mockResolvedValue();
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith([], [], undefined, expect.any(Function));
});


it('前文内容变化后不能沿用同一问题的成功召回', async () => {
    context.chat.unshift({ name: 'Assistant', is_user: false, mes: '旧前文' });
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    await vi.advanceTimersByTimeAsync(1000);
    context.chat[0].mes = '新前文';
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
});

it('新一轮同文用户输入不能命中上一轮成功缓存', async () => {
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    await vi.advanceTimersByTimeAsync(1000);
    context.chat.push({ name: 'Assistant', is_user: false, mes: '已有回复' },
        { name: 'User', is_user: true, mes: 'Alice' });
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
});

it('切换聊天再返回原聊天，也不沿用旧聊天的成功召回', async () => {
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    context.chatId = 'injector-B';
    await handlers.get(TavernEventType.CHAT_CHANGED)!();
    context.chatId = 'injector-A';
    await handlers.get(TavernEventType.CHAT_CHANGED)!();
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
});

it('输入框召回成功后重试，以及用户消息随后入列，均复用同一轮结果', async () => {
    context.chat = [{ name: 'Assistant', is_user: false, mes: '已有回复' }];
    const textarea = { value: 'Alice', dispatchEvent: vi.fn() };
    vi.spyOn(document, 'querySelector').mockReturnValue(textarea as any);
    const pending = vi.spyOn(recallDecisionDisplay, 'recordPending').mockImplementation(() => {});
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    await vi.advanceTimersByTimeAsync(1000);
    await handle('normal', { automatic_trigger: false }, false);
    expect(pending).toHaveBeenCalledTimes(2);
    context.chat.push({ name: 'User', is_user: true, mes: 'Alice', send_date: 123 });
    textarea.value = '';
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(1);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[1], expect.objectContaining({ status: 'applied', events: 1 }));
});

it('复用缓存时消息被编辑，不能回写旧问题的处理标记或回执', async () => {
    const handle = handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!;
    await handle('normal', { automatic_trigger: false }, false);
    await vi.advanceTimersByTimeAsync(1000);
    delete context.chat[0]._engram_processed;
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    vi.spyOn(MacroService, 'refreshEngramCache').mockImplementationOnce(async () => {
        context.chat[0].mes = '新的问题';
    });
    await handle('normal', { automatic_trigger: false }, false);
    expect(display).not.toHaveBeenCalled();
    expect(context.chat[0]._engram_processed).toBeUndefined();
    await handle('normal', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
    expect(retriever.search).toHaveBeenLastCalledWith('新的问题', undefined);
});


it.each(['关键词兜底', '普通检索'])('%s失败不保存已兜底或成功缓存，立即重试仍执行检索', async mode => {
    if (mode === '关键词兜底') {
        enableAgentic([]);
        vi.mocked(preprocessor.process).mockResolvedValue({ success: true, output: null, query: null,
            rawOutput: '', recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 });
    }
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], failureReason: '工作流执行异常' });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    const params: any = { automatic_trigger: false };
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', params, false);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'not_applied', events: 0, appliedDecision: '{"recalls":[]}',
        detail: expect.stringContaining(mode === '关键词兜底' ? '关键词兜底检索失败：工作流执行异常' : '普通检索失败：工作流执行异常'),
    }));
    expect((injector as any).successfulRecall).toBeNull();
    expect(params._engram_processed).toBeUndefined();
    expect(context.chat[0]._engram_processed).toBeUndefined();
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith([], [], expect.any(Function));
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [{ id: 'recovered', summary: '恢复后的事件' } as any], entries: [] });
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('regenerate', { automatic_trigger: false }, false);
    expect(retriever.search).toHaveBeenCalledTimes(2);
    expect(display).toHaveBeenLastCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: mode === '关键词兜底' ? 'fallback' : 'applied', events: 1,
    }));
});

it.each(['跳过召回', '预算筛选'])('零事件回执保留%s原因，不将正常空结果误标为异常', async reason => {
    enableAgentic([]);
    const diagnostics = reason === '跳过召回'
        ? { skippedReason: '当前没有向量化或归档条目，已跳过召回流程' }
        : { selectionStats: { candidateEvents: 3, candidateEntities: 0, selectedEvents: 0,
            selectedEntities: 0, tokens: 0, maxTokens: 1, protectedCount: 0,
            filteredCounts: { '超过召回 Token 预算': 2, '相关性低于最终阈值': 1 } } };
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], ...diagnostics });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    const receipt = display.mock.calls[0][2];
    expect(receipt).toMatchObject({ status: 'fallback', events: 0, appliedDecision: '{"recalls":[]}' });
    expect(receipt.detail).not.toContain('检索失败');
    expect(receipt.detail).toContain(reason === '跳过召回'
        ? '当前没有向量化或归档条目' : '筛选原因：超过召回 Token 预算 2 条；相关性低于最终阈值 1 条');
});

it('关键词检索异常后复查成功，仍只应用实际恢复的事件', async () => {
    enableAgentic([]);
    const recalls = [{ id: 'recovered-agentic', score: 0.9, reason: '复查恢复事件' }];
    vi.mocked(preprocessor.process)
        .mockResolvedValueOnce({ success: true, output: null, query: null, rawOutput: '',
            recallDecision: '{"recalls":[]}', agenticRecalls: [], processingTime: 10 })
        .mockResolvedValueOnce({ success: true, output: null, query: null, rawOutput: '',
            recallDecision: JSON.stringify({ recalls }), agenticRecalls: recalls, processingTime: 10 });
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], failureReason: '暂时的检索异常' });
    const nodes = [{ id: 'recovered-agentic', summary: '实际恢复事件' }];
    vi.spyOn(retriever, 'agenticSearch').mockResolvedValue({ nodes: nodes as any, entries: [], agenticDecisionAccepted: true });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenCalledWith('injector-A', context.chat[0], expect.objectContaining({ status: 'applied', events: 1 }));
    expect(MacroService.refreshCacheWithNodes).toHaveBeenLastCalledWith(nodes, [], expect.any(Function));
    expect((injector as any).successfulRecall).not.toBeNull();
});


it.each([
    { totalEvents: 0, candidateEvents: 0, detail: '当前聊天没有可召回的归档事件' },
    { totalEvents: 12, candidateEvents: 0, detail: '已检查 12 条归档事件，当前输入和增强关键词没有命中' },
    { totalEvents: 12, candidateEvents: 2, detail: '关键词索引命中 2 条候选，但未形成有效事件结果' },
])('零结果保留实际关键词扫描诊断：$detail', async ({ totalEvents, candidateEvents, detail }) => {
    enableAgentic([]);
    vi.mocked(retriever.search).mockResolvedValue({ nodes: [], entries: [], keywordIndexStats: {
        mode: 'index', totalEvents, candidateEvents, fallbackEvents: 0,
        update: { mode: 'cached', changedEvents: 0, changedEntities: 0 }
    } });
    const display = vi.spyOn(recallDecisionDisplay, 'record').mockImplementation(() => {});
    await handlers.get(TavernEventType.GENERATION_AFTER_COMMANDS)!('normal', { automatic_trigger: false }, false);
    expect(display).toHaveBeenLastCalledWith('injector-A', context.chat[0], expect.objectContaining({
        status: 'fallback', events: 0, detail: expect.stringContaining(detail),
    }));
});
