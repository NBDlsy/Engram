import type { WorkflowDefinition } from '../core/WorkflowEngine';
import { BrainRecallStep } from '../steps/rag/BrainRecallStep';
import { KeywordRetrieveStep } from '../steps/rag/KeywordRetrieveStep';
import { RecordRecallLogStep } from '../steps/rag/RecordRecallLogStep';
import { RerankMergeStep } from '../steps/rag/RerankMergeStep';
import { VectorRetrieveStep } from '../steps/rag/VectorRetrieveStep';
import { SelectRecallStep } from '../steps/rag/SelectRecallStep';

export const createRetrievalWorkflow = (): WorkflowDefinition => ({
    name: 'RetrievalWorkflow',
    steps: [
        new KeywordRetrieveStep(), // 优先进行关键词硬扫
        new VectorRetrieveStep(),  // 然后进行向量检索
        new RerankMergeStep(),     // 合并两者并可选执行 Rerank
        new BrainRecallStep(),     // 投入类脑缓存进行衰减处理
        new SelectRecallStep(),    // 独立控制最终详情数量与预算
        new RecordRecallLogStep()
    ]
});

/** Agentic 只裁决事件 ID，复用实体检索、类脑处理和结果装配。 */
export const createAgenticRetrievalWorkflow = (): WorkflowDefinition => ({
    name: 'AgenticRetrievalWorkflow',
    steps: [
        new KeywordRetrieveStep({ entityOnly: true }),
        new BrainRecallStep(),
        new SelectRecallStep(),
        new RecordRecallLogStep()
    ]
});
