import { SettingsManager } from '@/config/settings';
import { LogModule, Logger } from '@/core/logger';
import { generateShortUUID } from '@/core/utils';
import { getCurrentChatId } from '@/integrations/tavern/core/context';
import { embeddingService } from '@/modules/rag/embedding/EmbeddingService';
import { WorkflowEngine } from '@/modules/workflow/core/WorkflowEngine';
import { SaveEvent } from '@/modules/workflow/steps/persistence/SaveEvent';
import { ParseJson } from '@/modules/workflow/steps/processing/ParseJson';
import type { BatchTask, IBatchTaskHandler } from '../types';
import { BatchUtils } from '@/modules/batch/utils/BatchUtils';

/** 外部导入模式 */
export type ImportMode = 'fast' | 'detailed';

/** 外部导入配置 */
export interface ImportConfig {
    mode: ImportMode;
    chunkSize: number;
    overlapSize: number;
}

/**
 * 导入外部大文本的任务处理器
 * 负责分片小说/生肉、送去大模型摘要并通过 Workflow 落地
 */
export class ImportTextTask implements IBatchTaskHandler {
    readonly type = 'import';

    constructor(
        private text: string,
        private config: ImportConfig
    ) {}

    /**
     * 第一步：分片并预估需要创建的 Task 数
     */
    async estimate(): Promise<BatchTask[]> {
        const chunks = BatchUtils.chunkText(this.text, this.config.chunkSize, this.config.overlapSize);
        if (chunks.length === 0) {return [];}

        // 我们对于 Import 这个行为，就只构建一个宏观级的任务单元
        const mainTask: BatchTask = {
            id: generateShortUUID('imp_'),
            name: `导入外部文本 (${chunks.length} 个片段)`,
            progress: { current: 0, total: chunks.length },
            status: 'pending',
            type: 'import',
        };

        return [mainTask];
    }

    /**
     * 第二步：在 BatchEngine 的循环 tick 里逐个执行
     */
    async *execute(
        tasks: BatchTask[],
        checkStopSignal: () => boolean,
        updateContext: (taskIndex: number, progressCurrent: number) => void
    ): AsyncGenerator<void, void, unknown> {
        const chatId = getCurrentChatId();
        const signal = { get cancelled() { return checkStopSignal(); } };
        const chunks = BatchUtils.chunkText(this.text, this.config.chunkSize, this.config.overlapSize);
        const failures: string[] = [];
        let success = 0;

        for (let i = 0; i < chunks.length; i++) {
            if (checkStopSignal()) { return; }
            const chunk = chunks[i];
            const input = { isImport: true, text: chunk, range: [i, i] as [number, number] };
            try {
                // 始终保留原文作为降级数据；解析失败不会丢掉整个片段。
                let parsedData: any = { events: [{
                    summary: chunk,
                    meta: { event: '(import)', location: ['(import)'], role: [], logic: [],
                        causality: '', time_anchor: new Date().toISOString() },
                }] };
                let summarized = false;
                if (this.config.mode === 'detailed') {
                    const llmResult = await BatchUtils.summarizeChunk(chunk, i);
                    if (checkStopSignal()) { return; }
                    if (llmResult) {
                        try {
                            const parsed = await WorkflowEngine.run(
                                { name: 'ImportParse', steps: [new ParseJson()] },
                                { chatId, signal, input, llmResponse: { content: llmResult, success: true } },
                            );
                            if (Array.isArray(parsed.parsedData?.events) && parsed.parsedData.events.length > 0) {
                                parsedData = parsed.parsedData;
                                summarized = true;
                            }
                        } catch (error) {
                            if (checkStopSignal() || (error as any)?.isCancellation) { return; }
                            Logger.warn(LogModule.BATCH, `分块 ${i} 无有效摘要，保留原文`, error);
                        }
                    }
                }

                // WorkflowEngine 返回 JobContext，已保存事件位于 output。
                const result = await WorkflowEngine.run(
                    { name: 'ImportSave', steps: [new SaveEvent()] },
                    { chatId, signal, input, parsedData },
                );
                if (checkStopSignal()) { return; }
                const savedEvents = result.output;
                if (!Array.isArray(savedEvents) || savedEvents.length === 0) {
                    throw new Error('导入未保存任何事件');
                }

                const vectorConfig = SettingsManager.get('apiSettings')?.vectorConfig;
                if (vectorConfig) {
                    embeddingService.setConfig(vectorConfig);
                    for (const evt of savedEvents) {
                        if (checkStopSignal()) { return; }
                        await embeddingService.embedEvent(evt);
                    }
                }
                if (checkStopSignal()) { return; }

                if (summarized) {
                    const { createEntityWorkflow } = await import('@/modules/workflow/definitions/EntityWorkflow');
                    await WorkflowEngine.run(createEntityWorkflow(), {
                        chatId, signal,
                        config: { category: 'entity_extraction', dryRun: false, logType: 'entity_extraction', previewEnabled: false },
                        input: { ...input, chatHistory: chunk },
                        trigger: 'auto',
                    });
                }
                success++;
            } catch (error) {
                if (checkStopSignal() || (error as any)?.isCancellation) { return; }
                const message = error instanceof Error ? error.message : String(error);
                failures.push(`片段 ${i + 1}: ${message}`);
                Logger.error(LogModule.BATCH, `处理分块 ${i} 失败`, { error: message });
            }
            updateContext(0, i + 1);
            yield;
        }

        Logger.info(LogModule.BATCH, `外部导入结束: ${success}/${chunks.length} 成功`);
        // 在所有进度回调之后抛出，避免错误状态被进度更新覆盖为 running/done。
        if (failures.length > 0) {
            throw new Error(`${failures.length}/${chunks.length} 个片段处理失败；已保存的数据保留。${failures.join('；')}`);
        }
    }
}
