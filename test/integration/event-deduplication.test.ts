import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsManager } from '@/config/settings';
import { chatManager } from '@/data/ChatManager';
import { getDbForChat } from '@/data/db';
import { findDuplicateEventIds, getEventSource } from '@/data/EventIdentity';
import type { EventNode } from '@/data/types/graph';
import { llmAdapter } from '@/integrations/llm/Adapter';
import { MacroService, WorldInfoService } from '@/integrations/tavern';
import { WorldBookSlotService } from '@/integrations/tavern/worldbook';
import { summarizerService } from '@/modules/memory/Summarizer';
import { SaveEvent } from '@/modules/workflow/steps/persistence/SaveEvent';
import { useMemoryStore } from '@/state/memoryStore';
import { filterEvents, groupEvents } from '@/ui/views/memory-stream/utils/streamProcessors';

let sequence = 0;
let chatId: string;
let context: any;
const eventData = {
    summary: 'Alice 到市场买东西', level: 0, significance_score: 0.5, is_archived: false, is_embedded: false,
    structured_kv: { event: '购物', role: ['Alice'], location: ['市场'], time_anchor: '', logic: [], causality: '' },
    source_range: { start_index: 11, end_index: 20 },
};
function job(extra: any = {}) {
    return { id: 'dedup', chatId, config: {}, trigger: 'manual', input: {}, metadata: { startTime: 0, stepsExecuted: [] }, ...extra } as any;
}
beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    chatId = `dedup-${++sequence}`;
    vi.mocked(window.SillyTavern.getContext).mockReturnValue({ extensionSettings: {} } as any);
    const settings = structuredClone(SettingsManager.getSettings());
    settings.syncConfig = { enabled: false, autoSync: false };
    settings.globalPreviewEnabled = false;
    settings.apiSettings = null;
    settings.summarizerConfig = {};
    context = {
        chatId, chat: Array.from({ length: 50 }, (_, i) => ({ mes: `第${i + 1}楼`, is_user: i % 2 === 0, name: 'User' })),
        characters: [], characterId: 0, name1: 'User', name2: 'Alice',
        extensionSettings: { engram: settings }, saveSettingsDebounced: vi.fn(),
    };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    useMemoryStore.getState().reset();
    vi.spyOn(MacroService, 'refreshEngramCache').mockResolvedValue();
    vi.spyOn(MacroService, 'refreshCache').mockResolvedValue();
    vi.spyOn(WorldBookSlotService, 'init').mockResolvedValue();
    vi.spyOn(WorldInfoService, 'getScopes').mockReturnValue({ global: [], chat: [] } as any);
    vi.spyOn(llmAdapter, 'generate').mockResolvedValue({
        success: true, content: JSON.stringify({ events: [{ summary: 'Alice 到市场买东西', meta: { event: '购物' } }] }),
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
    await summarizerService.initializeForCurrentChat();
    summarizerService.updateConfig({ enabled: true, floorInterval: 10, bufferSize: 0, autoHide: false, previewEnabled: false });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('事件提取进度与幂等提交', () => {
    it('实体和总结并发更新保留双方进度，自动总结从下一段开始', async () => {
        await chatManager.updateState({ last_summarized_floor: 10, last_extracted_floor: 0 }, chatId);
        await Promise.all([
            chatManager.updateState({ last_extracted_floor: 20 }, chatId),
            useMemoryStore.getState().saveEvents([eventData], { chatId, lastSummarizedFloor: 20 }),
        ]);
        expect(await chatManager.getState(chatId)).toMatchObject({ last_summarized_floor: 20, last_extracted_floor: 20 });
        expect((await summarizerService.triggerSummary())?.sourceFloors).toEqual([21, 30]);
        const events = await getDbForChat(chatId).events.toArray();
        expect(events.filter(e => e.source_range.start_index === 11)).toHaveLength(1);
    });

    it('补处理旧楼层不会降低数据库、Store 或服务中的进度', async () => {
        await useMemoryStore.getState().saveEvents([eventData], { chatId, lastSummarizedFloor: 40 });
        await summarizerService.triggerSummary(true, [1, 10]);
        expect((await chatManager.getState(chatId)).last_summarized_floor).toBe(40);
        expect(useMemoryStore.getState().lastSummarizedFloor).toBe(40);
        expect(summarizerService.getStatus().lastSummarizedFloor).toBe(40);
        expect((await summarizerService.triggerSummary())?.sourceFloors).toEqual([41, 50]);
    });

    it('重复提交相同输入复用所有已有事件，不再次调用模型', async () => {
        await summarizerService.triggerSummary(true, [1, 10]);
        const before = await getDbForChat(chatId).events.toArray();
        await summarizerService.triggerSummary(true, [1, 10]);
        expect(await getDbForChat(chatId).events.toArray()).toEqual(before);
        expect(llmAdapter.generate).toHaveBeenCalledTimes(1);
        expect(context.extensionSettings.engram.statistics.totalEvents).toBe(1);
    });

    it('手动重置仍可降低进度，重新扫描已有片段不会产生副本', async () => {
        await summarizerService.triggerSummary(true, [1, 10]);
        await summarizerService.setLastSummarizedFloor(0);
        expect((await chatManager.getState(chatId)).last_summarized_floor).toBe(0);
        await summarizerService.triggerSummary(true);
        expect((await chatManager.getState(chatId)).last_summarized_floor).toBe(10);
        expect(await getDbForChat(chatId).events.count()).toBe(1);
        expect((await summarizerService.triggerSummary(true))?.sourceFloors).toEqual([11, 20]);
    });

    it('同一楼层的原文被修改后可以重新提取不同事件', async () => {
        await summarizerService.triggerSummary(true, [1, 10]);
        context.chat[0].mes = '剧情已改为森林探险';
        vi.mocked(llmAdapter.generate).mockResolvedValue({ success: true, content: '{"events":[{"summary":"森林探险","meta":{"event":"探险"}}]}' });
        await summarizerService.triggerSummary(true, [1, 10]);
        expect(llmAdapter.generate).toHaveBeenCalledTimes(2);
        expect(await getDbForChat(chatId).events.count()).toBe(2);
    });

    it('同批重复去重，但同来源的不同事件都保存', async () => {
        const a = { summary: '购物', meta: { event: '购物' } };
        const b = { summary: '遇见朋友', meta: { event: '相遇' } };
        const task = job({ input: { range: [1, 10], chatHistory: '原文' }, parsedData: { events: [a, a, b] } });
        await new SaveEvent().execute(task);
        expect(await getDbForChat(chatId).events.count()).toBe(2);
        expect(task.output).toHaveLength(2);
        expect(task.metadata.insertedEventCount).toBe(2);
    });

    it('并发工作流为同一输入生成不同措辞时只保存一个完整批次', async () => {
        const a = job({ input: { range: [1, 10], chatHistory: '同一原文' }, parsedData: { events: [{ summary: '版本 A' }, { summary: '版本 A 第二件事' }] } });
        const b = job({ input: { range: [1, 10], chatHistory: '同一原文' }, parsedData: { events: [{ summary: '版本 B' }] } });
        await Promise.all([new SaveEvent().execute(a), new SaveEvent().execute(b)]);
        expect(a.output.map((e: EventNode) => e.id).sort()).toEqual(b.output.map((e: EventNode) => e.id).sort());
        const count = await getDbForChat(chatId).events.count();
        expect(count).toBe(a.output.length);
        expect(a.metadata.insertedEventCount + b.metadata.insertedEventCount).toBe(count);
    });

    it('旧记录精确重复复用原 ID，保留编辑、归档、锁定和向量字段', async () => {
        const db = getDbForChat(chatId);
        const existing = { ...eventData, id: 'legacy', timestamp: 1, is_locked: true, is_archived: true, is_embedded: true, embedding: [0.1] };
        await db.events.add(existing);
        const source = getEventSource('chat', [11, 20], '原文');
        const saved = await useMemoryStore.getState().saveEvents([eventData], { source, lastSummarizedFloor: 20 });
        expect(saved.map(e => e.id)).toEqual(['legacy']);
        expect(await db.events.get('legacy')).toEqual({ ...existing, source });
        expect(useMemoryStore.getState().recentEvents).toEqual([]);
    });

    it('同样文字位于不同楼层、不同层级或不同导入文本时保留', async () => {
        const store = useMemoryStore.getState();
        await store.saveEvents([eventData, { ...eventData, source_range: { start_index: 21, end_index: 30 } }, { ...eventData, level: 1 }]);
        for (const text of ['文档 A', '文档 B']) {
            await store.saveEvents([eventData], { source: getEventSource('import', [11, 20], text) });
        }
        expect(await getDbForChat(chatId).events.count()).toBe(5);
    });

    it('相同导入片段重试只写入一次，与聊天来源分离', async () => {
        const store = useMemoryStore.getState();
        const source = getEventSource('import', [0, 0], '导入原文');
        const events = [{ ...eventData, source_range: { start_index: 0, end_index: 0 } }];
        const first = await store.saveEvents(events, { source });
        const second = await store.saveEvents([{ ...events[0], summary: '换了说法' }], { source });
        expect(first.map(e => e.id)).toEqual(second.map(e => e.id));
        expect(await getDbForChat(chatId).events.count()).toBe(1);
    });

    it('重复提取不会覆盖用户已经编辑和锁定的摘要', async () => {
        await summarizerService.triggerSummary(true, [1, 10]);
        const db = getDbForChat(chatId);
        const [saved] = await db.events.toArray();
        await db.events.update(saved.id, { summary: '用户手工修订', is_locked: true });
        await summarizerService.triggerSummary(true, [1, 10]);
        expect(await db.events.count()).toBe(1);
        expect(await db.events.get(saved.id)).toMatchObject({ summary: '用户手工修订', is_locked: true });
        expect(llmAdapter.generate).toHaveBeenCalledTimes(1);
    });

    it('不同聊天相同内容仍分别保存；没有正文的手动空白记录不合并', async () => {
        const store = useMemoryStore.getState();
        await store.saveEvents([eventData]);
        await store.saveEvents([eventData], { chatId: `${chatId}-other` });
        expect(await getDbForChat(`${chatId}-other`).events.count()).toBe(1);
        await store.saveEvents([{ ...eventData, summary: '' }, { ...eventData, summary: '' }]);
        expect(await getDbForChat(chatId).events.count()).toBe(3);
    });

    it('取消会回滚防重写入及进度，之后重试仍能完整保存', async () => {
        let checks = 0;
        const store = useMemoryStore.getState();
        const source = getEventSource('chat', [11, 20], '原文');
        await expect(store.saveEvents([eventData], {
            source, lastSummarizedFloor: 20,
            assertActive: () => { if (++checks === 2) {throw new Error('cancel');} },
        })).rejects.toThrow('cancel');
        expect(await getDbForChat(chatId).events.count()).toBe(0);
        expect((await chatManager.getState(chatId)).last_summarized_floor).toBe(0);
        expect(await store.saveEvents([eventData], { source, lastSummarizedFloor: 20 })).toHaveLength(1);
    });

    it('历史重复选择保留锁定及向量记录，不跨层级或来源匹配', async () => {
        const rows: EventNode[] = [
            { ...eventData, id: 'original', timestamp: 1, is_embedded: true, embedding: [1] },
            { ...eventData, id: 'duplicate', timestamp: 2 },
            { ...eventData, id: 'locked', timestamp: 3, is_locked: true },
            { ...eventData, id: 'outline', timestamp: 4, level: 1 },
            { ...eventData, id: 'other', timestamp: 5, source_range: { start_index: 21, end_index: 30 } },
        ];
        expect(findDuplicateEventIds(rows).sort()).toEqual(['duplicate', 'original']);
        expect(findDuplicateEventIds(rows.filter(e => e.id !== 'locked'))).toEqual(['duplicate']);
        const displayed = groupEvents(filterEvents(rows, new Map(), '', false, new Set(), 'asc'), 'asc').flatMap(g => g.events);
        expect(displayed).toHaveLength(rows.length);
        expect(new Set(displayed.map(e => e.id)).size).toBe(rows.length);
    });

    it('旧记录字段类型不规范时不会阻断整个记忆库的后续写入', async () => {
        const db = getDbForChat(chatId);
        await db.events.add({ ...eventData, id: 'old-number', timestamp: 1, structured_kv: { ...eventData.structured_kv, event: 42, time_anchor: 2026 } } as any);
        await db.events.add({ ...eventData, id: 'old-no-summary', timestamp: 2, summary: 123 } as any);
        await expect(useMemoryStore.getState().saveEvents([{ ...eventData, summary: '新事件' }])).resolves.toHaveLength(1);
        expect(await db.events.count()).toBe(3);
        expect(findDuplicateEventIds(await db.events.toArray())).toEqual([]);
    });
});
