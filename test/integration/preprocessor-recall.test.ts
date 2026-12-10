import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { preprocessor } from '@/modules/preprocessing';
import { WorkflowEngine } from '@/modules/workflow/core/WorkflowEngine';
import { notificationService } from '@/ui/services/NotificationService';

// 本文件测试工作流结果的消费边界，不需要加载被 run mock 掉的完整步骤树。
vi.mock('@/modules/workflow/definitions/PreprocessWorkflow', () => ({
    createPreprocessWorkflow: () => ({ name: 'PreprocessResultTest', steps: [] })
}));

beforeEach(() => {
    vi.restoreAllMocks();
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

async function processDecision(recalls: unknown, output?: string) {
    const decision = JSON.stringify({ recalls });
    const raw = '<recall_decision>' + decision + '</recall_decision>';
    vi.spyOn(WorkflowEngine, 'run').mockResolvedValue({
        metadata: {},
        output: output || raw,
        llmResponse: { content: raw },
        extractedTags: {
            recall_decision: decision,
            ...(output ? { output } : {})
        }
    } as any);
    return preprocessor.process('原始本轮输入');
}

describe('Agentic 决策与用户正文的边界', () => {
    it('有效空列表保留为已解析决策，且不追加 JSON 到用户正文', async () => {
        const result = await processDecision([]);
        expect(result.success).toBe(true);
        expect(result.agenticRecalls).toEqual([]);
        expect(result.recallDecision).toBe('{"recalls":[]}');
        expect(result.output).toBeNull();
    });

    it('正常 ID 裁决保留，但纯裁决不成为用户正文', async () => {
        const result = await processDecision([{ id: 'evt_valid', score: 0.9 }]);
        expect(result.agenticRecalls).toEqual([
            { id: 'evt_valid', score: 0.9, reason: '' }
        ]);
        expect(result.recallDecision).toContain('evt_valid');
        expect(result.output).toBeNull();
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
