import { SettingsManager } from '@/config/settings';
import { RobustJsonParser } from '@/core/utils/JsonParser';
import type { JobContext } from '../../core/JobContext';
import type { IStep } from '../../core/Step';

/** 补查是检索中间步骤，不把空决策作为正文提交，也不弹出中间结果审阅。 */
export class PrepareDirectoryLookup implements IStep {
    name = 'PrepareDirectoryLookup';
    async execute(context: JobContext): Promise<void> {
        const raw = context.extractedTags?.recall_decision;
        if (!raw) {return;}
        const parsed = RobustJsonParser.parse(raw);
        if (SettingsManager.get('apiSettings')?.recallConfig?.useAgenticRAG
            && Array.isArray(parsed?.recalls) && parsed.recalls.length === 0
            && !Object.prototype.hasOwnProperty.call(parsed, 'lookup')
            && !context.extractedTags?.output) {
            // 纯空决策先交回预处理器复查，仍为空时由调用方执行关键词兜底。
            context.config.previewEnabled = false;
        }
        if (context.input?.agenticDirectoryTruncated !== true
            || context.metadata.directoryLookupSupported !== true
            || SettingsManager.get('apiSettings')?.recallConfig?.agenticIndex?.allowLookup === false) {return;}
        if (typeof parsed?.lookup === 'string' && parsed.lookup.trim().length >= 2 && parsed.lookup.trim().length <= 200
            && Array.isArray(parsed.recalls) && parsed.recalls.length === 0) {
            context.metadata.directoryLookup = parsed.lookup.trim();
            context.config.previewEnabled = false;
        }
    }
}
