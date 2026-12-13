import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { preprocessor } from '@/modules/preprocessing';
import { WorkflowEngine } from '@/modules/workflow/core/WorkflowEngine';
import { notificationService } from '@/ui/services/NotificationService';
import { injectMessage } from '@/integrations/tavern';

// 本文件测试工作流结果的消费边界，不需要加载被 run mock 掉的完整步骤树。
vi.mock('@/modules/workflow/definitions/PreprocessWorkflow', () => ({
    createPreprocessWorkflow: () => ({ name: 'PreprocessResultTest', steps: [] })
}));
vi.mock('@/integrations/tavern', () => ({ injectMessage: vi.fn() }));

beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(window.SillyTavern.getContext).mockReturnValue({
        chatId: 'preprocessor-recall',
        extensionSettings: { engram: { apiSettings: { recallConfig: { useAgenticRAG: true } } } }
    } as any);
    vi.spyOn(preprocessor, 'getConfig').mockReturnValue({
        enabled: true,
        autoTrigger: true,
        preview: false,
        templateId: 'builtin_agentic_recall'
    });
    vi.spyOn(notificationService, 'running').mockReturnValue(undefined as any);
    vi.spyOn(notificationService, 'remove').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

function decisionContext(recalls: unknown, output?: string) {
    const decision = JSON.stringify({ recalls });
    const raw = '<recall_decision>' + decision + '</recall_decision>';
    return {
        metadata: {},
        output: output || raw,
        llmResponse: { content: raw },
        extractedTags: {
            recall_decision: decision,
            ...(output ? { output } : {})
        }
    } as any;
}

async function processDecision(recalls: unknown, output?: string) {
    vi.spyOn(WorkflowEngine, 'run').mockResolvedValue(decisionContext(recalls, output));
    return preprocessor.process('原始本轮输入');
}

describe('Agentic 决策与用户正文的边界', () => {
    it.each(['{"recalls":[{"id":"missing-event","score":0.9}]}', ''])('关键词零命中复查以原输入和上一决策 %s 只调用一次工作流', async previousDecision => {
        const recalls = [{ id: 'evt_retry', score: 0.9, reason: '钟楼的约定' }];
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValue(decisionContext(recalls));
        const result = await preprocessor.process('接着说', {
            recallRetry: { previousDecision, query: '钟楼的归还约定' },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0][1]?.input).toMatchObject({
            text: '接着说', directoryQuery: '钟楼的归还约定',
            previousOutput: `<recall_decision>${previousDecision || '{"recalls":[]}'}</recall_decision>`,
            feedback: expect.stringMatching(/关键词兜底.*未命中/),
        });
        expect(run.mock.calls[0][1]?.input.feedback).toContain('唯一一次复查');
        expect(result).toMatchObject({ success: true, agenticRecalls: recalls, output: null });
    });

    it('关键词零命中复查仍为空时不再触发自动空决策复查', async () => {
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValue(decisionContext([]));
        const result = await preprocessor.process('接着说', {
            recallRetry: { previousDecision: '{"recalls":[]}', query: '钟楼的归还约定' },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ success: true, agenticRecalls: [], output: null });
    });

    it('关键词零命中复查返回 lookup 时不补查，也不作为有效最终决策', async () => {
        const context = decisionContext([]);
        const lookup = '{"recalls":[],"lookup":"钟楼的归还约定"}';
        context.metadata.directoryLookup = '钟楼的归还约定';
        context.extractedTags.recall_decision = lookup;
        context.llmResponse.content = `<recall_decision>${lookup}</recall_decision>`;
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValue(context);
        const result = await preprocessor.process('接着说', {
            recallRetry: { previousDecision: '{"recalls":[]}', query: '钟楼的归还约定' },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(result.agenticRecalls).toBeUndefined();
        expect(result.output).toBeNull();
    });

    it('关键词零命中复查的 skipToInjection 不写入 AI 消息', async () => {
        vi.mocked(injectMessage).mockClear();
        const success = vi.spyOn(notificationService, 'success').mockImplementation(() => {});
        const context = decisionContext([], '不应写入的 AI 消息');
        context.metadata.skipToInjection = true;
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValue(context);
        const result = await preprocessor.process('接着说', {
            recallRetry: { previousDecision: '{"recalls":[]}', query: '钟楼的归还约定' },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(injectMessage).not.toHaveBeenCalled();
        expect(success).not.toHaveBeenCalled();
        expect(result.output).toBeNull();
    });

    it('未指定复查选项时仍兼容原有 skipToInjection 的 AI 消息注入', async () => {
        vi.mocked(injectMessage).mockClear();
        const success = vi.spyOn(notificationService, 'success').mockImplementation(() => {});
        const context = decisionContext([], '原有 AI 消息');
        context.metadata.skipToInjection = true;
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValue(context);
        const result = await preprocessor.process('接着说');
        expect(run).toHaveBeenCalledTimes(1);
        expect(injectMessage).toHaveBeenCalledExactlyOnceWith('char', '原有 AI 消息');
        expect(success).toHaveBeenCalled();
        expect(result).toMatchObject({ success: true, output: '' });
    });

    it('空决策最多复查一次，仍为空时保留原文供兜底回执使用', async () => {
        const result = await processDecision([]);
        expect(result.success).toBe(true);
        expect(result.agenticRecalls).toEqual([]);
        expect(result.recallDecision).toBe('{"recalls":[]}');
        expect(result.output).toBeNull();
        expect(WorkflowEngine.run).toHaveBeenCalledTimes(2);
        expect(vi.mocked(WorkflowEngine.run).mock.calls[1][1]?.input).toMatchObject({
            directoryQuery: '原始本轮输入', feedback: expect.stringContaining('唯一一次复查')
        });
    });

    it('复查命中时使用第二次决策和原始输出', async () => {
        const recalls = [{ id: 'evt_retry', score: 0.9, reason: '相关约定' }];
        const first = decisionContext([]); first.extractedTags.query = '旧钟楼约定';
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValueOnce(first).mockResolvedValueOnce(decisionContext(recalls));
        const result = await preprocessor.process('原始本轮输入');
        expect(run).toHaveBeenCalledTimes(2);
        expect(run.mock.calls[1][1]?.input).toMatchObject({ text: '原始本轮输入', directoryQuery: '旧钟楼约定' });
        expect(result.agenticRecalls).toEqual(recalls);
        expect(result.recallDecision).toContain('evt_retry');
        expect(result.rawOutput).toContain('evt_retry');
        expect(result.output).toBeNull();
    });

    it('复查请求失败仍保留首次空决策，允许调用方执行关键词兜底', async () => {
        const run = vi.spyOn(WorkflowEngine, 'run').mockResolvedValueOnce(decisionContext([])).mockRejectedValueOnce(new Error('network error'));
        const result = await preprocessor.process('原始本轮输入');
        expect(run).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ success: true, agenticRecalls: [], recallDecision: '{"recalls":[]}', output: null });
    });

    it('复查未再次输出 query 时保留首次增强词，供关键词兜底使用', async () => {
        const first = decisionContext([]); first.extractedTags.query = '钟楼的归还约定';
        vi.spyOn(WorkflowEngine, 'run').mockResolvedValueOnce(first).mockResolvedValueOnce(decisionContext([]));
        const result = await preprocessor.process('接着说');
        expect(result.query).toBe('钟楼的归还约定');
        expect(result).toMatchObject({ success: true, agenticRecalls: [], agenticRetried: true });
    });

    it('复查审阅时明确清空 query，不恢复首次增强词', async () => {
        const first = decisionContext([]); first.extractedTags.query = '钟楼的归还约定';
        const reviewed = decisionContext([]); reviewed.extractedTags.query = '';
        vi.spyOn(WorkflowEngine, 'run').mockResolvedValueOnce(first).mockResolvedValueOnce(reviewed);
        expect((await preprocessor.process('接着说')).query).toBeNull();
    });

    it('复查被取消时中止，不把取消当作空决策成功', async () => {
        vi.spyOn(WorkflowEngine, 'run').mockResolvedValueOnce(decisionContext([])).mockRejectedValueOnce(new Error('UserCancelled'));
        const result = await preprocessor.process('原始本轮输入');
        expect(result.success).toBe(false);
        expect(result.error).toBe('用户取消');
    });

    it('首次返回时已切换聊天，不再发起复查', async () => {
        const run = vi.spyOn(WorkflowEngine, 'run').mockImplementationOnce(async () => {
            vi.mocked(window.SillyTavern.getContext).mockReturnValue({ chatId: 'other-chat' } as any);
            return decisionContext([]);
        });
        expect((await preprocessor.process('原始本轮输入')).success).toBe(false);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('未开启 Agentic 时，空列表不增加模型调用', async () => {
        (window.SillyTavern.getContext() as any).extensionSettings.engram.apiSettings.recallConfig.useAgenticRAG = false;
        await processDecision([]);
        expect(WorkflowEngine.run).toHaveBeenCalledTimes(1);
    });

    it('正常 ID 裁决保留，但纯裁决不成为用户正文', async () => {
        const result = await processDecision([{ id: 'evt_valid', score: 0.9 }]);
        expect(result.agenticRecalls).toEqual([
            { id: 'evt_valid', score: 0.9, reason: '' }
        ]);
        expect(result.recallDecision).toContain('evt_valid');
        expect(result.output).toBeNull();
        expect(WorkflowEngine.run).toHaveBeenCalledTimes(1);
    });

    it.each([
        { recalls: [{ score: 0.9 }] },
        { recalls: [{ id: 'evt_bad', score: '0.9' }] },
        { recalls: [{ id: 'evt_bad', score: 2 }] },
        { recalls: [{ id: 'evt_bad', score: 0.8, reason: {} }] },
        { recalls: {} }
    ])('畸形裁决 %j 不能被转换为有效空列表', async ({ recalls }) => {
        const result = await processDecision(recalls);
        expect(result.agenticRecalls).toBeUndefined();
        expect(result.recallDecision).toBe(JSON.stringify({ recalls }));
        expect(result.output).toBeNull();
    });

    it('同时含有 output 的旧混合模板仍保留原有正文行为', async () => {
        const result = await processDecision([], '用户确认的正文');
        expect(result.agenticRecalls).toEqual([]);
        expect(result.output).toBe('用户确认的正文');
    });

    it('展示用户审阅后的最终决策，保留模型原始输出供日志使用', async () => {
        const original = '{"recalls":[]}';
        const reviewed = '{"recalls":[{"id":"evt_reviewed","score":0.8,"reason":"用户确认"}]}';
        vi.spyOn(WorkflowEngine, 'run').mockResolvedValue({ metadata: {},
            output: '<recall_decision>' + original + '</recall_decision>',
            llmResponse: { content: '<recall_decision>' + original + '</recall_decision>' },
            extractedTags: { recall_decision: reviewed } } as any);
        const result = await preprocessor.process('本轮问题');
        expect(result.recallDecision).toBe(reviewed);
        expect(result.rawOutput).toContain(original);
        expect(result.agenticRecalls?.[0].id).toBe('evt_reviewed');
        expect(result.output).toBeNull();
    });
});
