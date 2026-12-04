import { Logger } from '@/core/logger';
import type { EventNode } from '@/data/types/graph';
import { getEventSource } from '@/data/EventIdentity';
import { MacroService, getCurrentChatId, hideMessageRange } from '@/integrations/tavern';
import { useMemoryStore } from '@/state/memoryStore';
import { notificationService } from '@/ui/services/NotificationService';
import type { JobContext } from '../../core/JobContext';
import { WorkflowEngine } from '../../core/WorkflowEngine';
import type { IStep } from '../../core/Step';

// Replaces Pipeline.ts logic
export class SaveEvent implements IStep {
    name = 'SaveEvent';

    async execute(context: JobContext): Promise<void> {
        context.chatId ??= getCurrentChatId();
        WorkflowEngine.assertActive(context);
        const content = context.output || context.cleanedContent;
        if (!content && !Array.isArray(context.parsedData?.events)) {
            throw new Error('SaveEvent: 无内容可保存');
        }

        const store = useMemoryStore.getState();
        const db = await store.initChat();
        WorkflowEngine.assertActive(context);
        if (!db) {throw new Error('No chat context');}


        let eventsToSave: any[] = [];

        if (context.parsedData && context.parsedData.events) {
            eventsToSave = context.parsedData.events;
        } else {

            try {
                const { RobustJsonParser } = await import('@/core/utils/JsonParser');
                const parsed = RobustJsonParser.parse<any>(content);
                if (parsed && parsed.events) {
                    eventsToSave = parsed.events;
                }
            } catch (e) {
                throw new Error('SaveEvent: 无法解析 JSON 事件数据', { cause: e });
            }
        }

        if (eventsToSave.length === 0) {
            throw new Error('SaveEvent: 无有效事件');
        }

        const preparedEvents: Omit<EventNode, 'id' | 'timestamp'>[] = [];
        const range = context.input.range || [0, 0];

        // 3. 保存逻辑 (Burn & Save)
        for (const evt of eventsToSave) {
            // V1.6 FIX: Prioritize structured_kv (from UI) over meta
            const kv = evt.structured_kv || evt.meta || {};

            // Burn logic (Construct Summary String) V1.6: New compact format
            // Format: 标题(因果链 | 逻辑标签):
            // (时间 | 人物) 摘要内容

            // Build title suffix with causality and logic
            const titleSuffixParts: string[] = [];
            if (kv.causality) {titleSuffixParts.push(kv.causality);}
            if (kv.logic && kv.logic.length > 0) {
                const logicStr = Array.isArray(kv.logic) ? kv.logic.join(', ') : kv.logic;
                titleSuffixParts.push(logicStr);
            }
            const titleSuffix = titleSuffixParts.length > 0 ? ` (${titleSuffixParts.join(' | ')})` : '';

            // Build title line
            const eventTitle = kv.event || '';
            const titleLine = eventTitle ? `${eventTitle}${titleSuffix}:\n` : '';

            // Build meta line (time | location | characters)
            const metaParts: string[] = [];
            if (kv.time_anchor) {metaParts.push(kv.time_anchor);}
            if (kv.location) {
                const loc = Array.isArray(kv.location) ? kv.location.join(', ') : kv.location;
                if (loc) {metaParts.push(loc);}
            }
            const roles = kv.role || kv.characters || []; // Support both names
            const rolesArray = Array.isArray(roles) ? roles : [roles];
            if (rolesArray.length > 0) {metaParts.push(rolesArray.join(', '));}
            const metaLine = metaParts.length > 0 ? `(${metaParts.join(' | ')}) ` : '';

            const rawSummary = evt.summary || `[Summary Missing] ${kv.event || '无摘要'}`;
            const burnedSummary = `${titleLine}${metaLine}${rawSummary}`;

            preparedEvents.push({
                is_archived: false,
                is_embedded: false,
                level: 0,
                significance_score: evt.significance_score || 0.5,
                source_range: {
                    end_index: range[1],
                    start_index: range[0]
                },
                structured_kv: {
                    causality: kv.causality || '',
                    event: kv.event || '',
                    location: Array.isArray(kv.location) ? kv.location : (kv.location ? [kv.location] : []),
                    logic: Array.isArray(kv.logic) ? kv.logic : (kv.logic ? [kv.logic] : []),
                    role: rolesArray,
                    time_anchor: kv.time_anchor || ''
                },
                summary: burnedSummary
            });
        }
        const isImport = context.input?.isImport === true;
        const sourceText = isImport ? context.input.text || context.input.chatHistory : context.input.chatHistory;
        const source = typeof sourceText === 'string' && sourceText.trim()
            ? getEventSource(isImport ? 'import' : 'chat', range, sourceText)
            : undefined;
        const savedEvents = await store.saveEvents(preparedEvents, {
            chatId: context.chatId ?? undefined,
            lastSummarizedFloor: range[1] > 0 && !isImport ? range[1] : undefined,
            assertActive: () => WorkflowEngine.assertActive(context),
            source,
            onCommitted: count => { context.metadata.insertedEventCount = count; },
        });
        context.output = savedEvents;
        WorkflowEngine.assertActive(context);

        // Refresh Macro Cache
        await MacroService.refreshEngramCache();
        WorkflowEngine.assertActive(context);

        // 5. Auto Hide (Optional) - Should this be a separate step?
        // 放在这里方便，或者放在 Workflow 的最后
        // 在新规范下，如果是导入操作，我们完全不应该去隐藏哪怕一条所谓的 "消息楼层"，因为它可能根本不存在于当期聊天
        if (context.config.autoHide && range[1] > 0 && !isImport) {
            const startIndex = range[0] - 1;
            const endIndex = range[1] - 1;
            Logger.info('SaveEvent', '准备执行自动隐藏', {
                autoHide: context.config.autoHide,
                hideRange: [startIndex, endIndex],
                isImport,
                savedEventCount: savedEvents.length,
                workflowRange: range,
            });
            hideMessageRange(startIndex, endIndex, context.chatId ?? undefined).catch(error => {
                Logger.error('SaveEvent', '自动隐藏失败', error);
            });
        }

        const insertedCount = context.metadata.insertedEventCount ?? savedEvents.length;
        Logger.success('SaveEvent', `新增 ${insertedCount} 个事件，复用 ${savedEvents.length - insertedCount} 个已有事件`);
        if (insertedCount > 0) {
            notificationService.success(`已保存 ${insertedCount} 个事件`, 'Engram');
        } else {
            notificationService.info('已跳过重复摘要，保留已有记忆', 'Engram');
        }
    }
}
