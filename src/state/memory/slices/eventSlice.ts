import { generateShortUUID } from '@/core/utils';
import { chatManager } from '@/data/ChatManager';
import { exportChatData, getDbForChat } from '@/data/db';
import { getEventContentKey, getEventSource } from '@/data/EventIdentity';
import type { EventNode } from '@/data/types/graph';
import { getCurrentChatId, WorldInfoService } from '@/integrations/tavern';
import type { StateCreator } from 'zustand';
import { getCurrentDb, tryGetCurrentDb } from './coreSlice';
import { SettingsManager } from '@/config/settings';
import { buildAgenticDirectory, type AgenticDirectoryOptions } from '@/modules/rag/retrieval/AgenticDirectory';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';

export interface SaveEventsOptions {
    chatId?: string;
    lastSummarizedFloor?: number;
    /** 可选的提交校验；抛错时撤销整个批次及进度。 */
    assertActive?: () => void;
    source?: EventNode['source'];
    /** 提交完成后返回实际新增数，避免重复提取虚增统计。 */
    onCommitted?: (insertedCount: number) => void;
}

export interface EventState {
    saveEvent: (event: Omit<EventNode, 'id' | 'timestamp'> & { timestamp?: number }) => Promise<EventNode>;
    saveEvents: (events: (Omit<EventNode, 'id' | 'timestamp'> & { timestamp?: number })[], options?: SaveEventsOptions) => Promise<EventNode[]>;
    importDatabase: (sourceDbName: string) => Promise<{ events: number, entities: number; skippedEvents?: number; skippedEntities?: number }>;
    getEventSummaries: (recalledIds?: string[], excludedIds?: string[]) => Promise<string>;
    countEventTokens: () => Promise<{ totalTokens: number; eventCount: number; activeEventCount: number }>;

    getEventsToMerge: (keepRecentCount?: number) => Promise<EventNode[]>;
    deleteEvents: (eventIds: string[]) => Promise<void>;
    updateEvent: (eventId: string, updates: Partial<EventNode>) => Promise<void>;
    updateEvents: (updates: { id: string, updates: Partial<EventNode> }[]) => Promise<void>;
    getAllEvents: () => Promise<EventNode[]>;
    archiveEvents: (eventIds: string[]) => Promise<void>;
    markEventsAsEmbedded: (eventIds: string[]) => Promise<void>;
    toggleEventLock: (eventId: string) => Promise<boolean>;
    getArchivedEventSummaries: () => Promise<string>;
    /** Agentic RAG: 构建双层 XML 目录索引 (极简 structured_kv，不含 summary) */
    getAgenticIndex: (options?: AgenticDirectoryOptions) => Promise<string>;
    /** Agentic RAG: 仅返回纯蓝灯事件的完整 summary */
    getPureActiveEvents: (excludedIds?: string[]) => Promise<string>;
}

export const createEventSlice: StateCreator<any, [], [], EventState> = (set, get) => ({
    saveEvent: async (eventData) => {
        const db = getCurrentDb();
        if (!db) {throw new Error('[MemoryStore] No current chat');}

        const event: EventNode = {
            ...eventData,
            id: generateShortUUID('evt_'),
            is_archived: eventData.is_archived ?? false,
            is_embedded: eventData.is_embedded ?? false,
            timestamp: eventData.timestamp ?? Date.now(),
        };

        await db.events.add(event);

        set((state: any) => ({
            recentEvents: [...state.recentEvents, event].slice(-10)
        }));

        return event;
    },

    saveEvents: async (eventsData, options = {}) => {
        const chatId = options.chatId ?? getCurrentChatId();
        if (!chatId) {throw new Error('[MemoryStore] No current chat');}
        const db = getDbForChat(chatId);
        if (eventsData.length === 0) {return [];}

        const events: EventNode[] = eventsData.map(data => ({
            ...data,
            ...(options.source ? { source: options.source } : {}),
            id: generateShortUUID('evt_'),
            is_archived: data.is_archived ?? false,
            is_embedded: data.is_embedded ?? false,
            timestamp: data.timestamp ?? Date.now(),
        }));

        let savedEvents: EventNode[] = [];
        let insertedEvents: EventNode[] = [];
        let committedFloor: number | undefined;

        // 总结事件与对应楼层必须同时提交，失败或取消时一起回滚。
        const tables = options.lastSummarizedFloor !== undefined ? [db.events, db.meta] : [db.events];
        await db.transaction('rw', tables, async () => {
            options.assertActive?.();
            const existingEvents = await db.events.toArray();
            const sourceEvents = options.source ? existingEvents.filter(event =>
                event.source?.kind === options.source!.kind &&
                event.source?.fingerprint === options.source!.fingerprint &&
                event.level === events[0].level &&
                event.source_range?.start_index === events[0].source_range?.start_index &&
                event.source_range?.end_index === events[0].source_range?.end_index,
            ) : [];
            if (sourceEvents.length > 0) {
                // 输入相同但模型换了一种说法时，也不能再追加整组事件。
                savedEvents = sourceEvents;
            } else {
                const byContent = new Map<string, EventNode>();
                for (const event of existingEvents) {
                    const key = getEventContentKey(event);
                    if (key && !byContent.has(key)) {byContent.set(key, event);}
                }
                const seenIds = new Set<string>();
                for (const event of events) {
                    const key = getEventContentKey(event);
                    const existing = key ? byContent.get(key) : undefined;
                    let saved = existing ?? event;
                    // 老记录精确匹配后补记来源，后续同一输入无需再次调用模型。
                    if (existing && options.source && !existing.source) {
                        saved = { ...existing, source: options.source };
                        await db.events.update(existing.id, { source: options.source });
                        if (key) {byContent.set(key, saved);}
                    }
                    if (!existing) {
                        insertedEvents.push(event);
                        if (key) {byContent.set(key, event);}
                    }
                    if (!seenIds.has(saved.id)) {
                        savedEvents.push(saved);
                        seenIds.add(saved.id);
                    }
                }
                if (insertedEvents.length > 0) {await db.events.bulkAdd(insertedEvents);}
            }
            if (options.lastSummarizedFloor !== undefined) {
                const state = await chatManager.getState(chatId);
                committedFloor = Math.max(state.last_summarized_floor, options.lastSummarizedFloor);
                await chatManager.updateState({ last_summarized_floor: committedFloor }, chatId);
            }
            options.assertActive?.();
        });

        if (getCurrentChatId() === chatId) {
            set((state: any) => ({
                recentEvents: [...state.recentEvents, ...insertedEvents].slice(-10),
                ...(committedFloor !== undefined ? { lastSummarizedFloor: committedFloor } : {}),
            }));
        }

        options.onCommitted?.(insertedEvents.length);
        return savedEvents;
    },

    importDatabase: async (sourceDbName: string) => {
        const destDb = getCurrentDb();
        if (!destDb) {throw new Error('[MemoryStore] No current chat context to import into');}

        const Dexie = (await import('dexie')).default;
        const sourceDb = new Dexie(sourceDbName, { autoOpen: false });

        try {
            if (!(await Dexie.exists(sourceDbName))) {
                throw new Error(`Database ${sourceDbName} does not exist`);
            }
            await sourceDb.open();

            const { events: allEvents, entities: allEntities } = await exportChatData(sourceDb);
            const merged = await destDb.transaction('rw', destDb.events, destDb.entities, async () => {
                const [existingEvents, existingEntities] = await Promise.all([
                    destDb.events.bulkGet(allEvents.map(event => event.id)), destDb.entities.bulkGet(allEntities.map(entity => entity.id)),
                ]);
                const events = allEvents.filter((_, index) => !existingEvents[index]).map(event => ({ ...event,
                    source: { kind: 'import' as const, fingerprint: typeof event.source?.fingerprint === 'string' && event.source.fingerprint
                        ? event.source.fingerprint : getEventSource('import', [event.source_range?.start_index || 0, event.source_range?.end_index || 0],
                            JSON.stringify([sourceDbName, event.id, event.summary, event.structured_kv])).fingerprint } }));
                const entities = allEntities.filter((_, index) => !existingEntities[index]);
                if (events.length) {await destDb.events.bulkAdd(events);}
                if (entities.length) {await destDb.entities.bulkAdd(entities);}
                const skippedEvents = allEvents.length - events.length, skippedEntities = allEntities.length - entities.length;
                return { events: events.length, entities: entities.length,
                    ...(skippedEvents ? { skippedEvents } : {}), ...(skippedEntities ? { skippedEntities } : {}) };
            });
            return merged;
        } finally {
            if (sourceDb.isOpen()) {sourceDb.close();}
        }
    },

    getEventSummaries: async (recalledIds?: string[], excludedIds?: string[]) => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            if (events.length === 0) {return '';}

            const recalledSet = recalledIds ? new Set(recalledIds) : null;
            const excludedSet = new Set(excludedIds || []);
            const targetEvents = events.filter(e => {
                if (excludedSet.has(e.id) && !e.is_locked && !recalledSet?.has(e.id)) {return false;}
                if (e.level >= 1) {return true;}
                if (!e.is_archived) {return true;}
                if (e.is_archived && recalledSet?.has(e.id)) {return true;}
                return false;
            });

            targetEvents.sort((a, b) => a.timestamp - b.timestamp);

            const lines: string[] = [];
            let hasParent = false;

            for (const node of targetEvents) {
                if (node.level >= 1) {
                    lines.push(node.summary);
                    hasParent = true;
                } else if (node.is_archived) {
                    if (hasParent) {
                        lines.push(`  ${node.summary}`);
                    } else {
                        lines.push(node.summary);
                    }
                } else {
                    lines.push(node.summary);
                }
            }

            if (lines.length === 0) {return '';}
            return `<summary>\n${lines.join('\n\n')}\n</summary>`;
        } catch (error) {
            console.error('[MemoryStore] Failed to get event summaries:', error);
            return '';
        }
    },

    countEventTokens: async () => {
        const db = getCurrentDb();
        if (!db) {return { totalTokens: 0, eventCount: 0, activeEventCount: 0 };}

        try {
            const events = await db.events.toArray();
            if (events.length === 0) {return { totalTokens: 0, eventCount: 0, activeEventCount: 0 };}

            // Trim 触发口径：仅统计新的、未归档的 lv0 细节事件
            const activeEvents = events.filter(e => e.level === 0 && !e.is_archived);
            const allSummaries = activeEvents.map(e => e.summary).join('\n\n');
            const totalTokens = await WorldInfoService.countTokens(allSummaries);

            return {
                activeEventCount: activeEvents.length,
                eventCount: events.length,
                totalTokens
            };
        } catch (error) {
            console.error('[MemoryStore] Failed to count event tokens:', error);
            return { activeEventCount: 0, eventCount: 0, totalTokens: 0 };
        }
    },

    archiveEvents: async (eventIds: string[]) => {
        if (eventIds.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}
        try {
            await db.events.where('id').anyOf(eventIds).modify({ is_archived: true });
            console.log(`[MemoryStore] Archived ${eventIds.length} events`);
        } catch (error) {
            console.error('[MemoryStore] Failed to archive events:', error);
        }
    },

    markEventsAsEmbedded: async (eventIds: string[]) => {
        if (eventIds.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}
        try {
            await db.events.where('id').anyOf(eventIds).modify({ is_embedded: true });
            console.log(`[MemoryStore] Marked ${eventIds.length} events as embedded`);
        } catch (error) {
            console.error('[MemoryStore] Failed to mark events as embedded:', error);
        }
    },

    getEventsToMerge: async (keepRecentCount = 3) => {
        const db = getCurrentDb();
        if (!db) {return [];}

        try {
            const events = await db.events.orderBy('timestamp').toArray();
            // V1.4.2: 增加 !e.is_locked 过滤点，锁定事件不参与精简合并
            const eligibleEvents = events.filter(e => e.level === 0 && !e.is_archived && !e.is_locked);

            if (eligibleEvents.length <= keepRecentCount) {return [];}
            return eligibleEvents.slice(0, eligibleEvents.length - keepRecentCount);
        } catch (error) {
            console.error('[MemoryStore] Failed to get events to merge:', error);
            return [];
        }
    },

    deleteEvents: async (eventIds: string[]) => {
        if (eventIds.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}

        try {
            await db.events.bulkDelete(eventIds);
            console.log(`[MemoryStore] Deleted ${eventIds.length} events`);
        } catch (error) {
            console.error('[MemoryStore] Failed to delete events:', error);
            throw error;
        }
    },

    updateEvent: async (eventId: string, updates: Partial<EventNode>) => {
        if (!eventId) {return;}
        const db = getCurrentDb();
        if (!db) {return;}

        try {
            const { id: _id, timestamp: _ts, ...safeUpdates } = updates as any;
            await db.transaction('rw', db.events, async () => {
                const current = await db.events.get(eventId);
                if (!current) {return;}
                if (safeUpdates.summary !== undefined && safeUpdates.summary !== current.summary && !Object.prototype.hasOwnProperty.call(safeUpdates, 'embedding')) {
                    safeUpdates.embedding = undefined; safeUpdates.is_embedded = false;
                }
                await db.events.update(eventId, safeUpdates);
            });
            console.log(`[MemoryStore] Updated event: ${eventId}`, safeUpdates);
        } catch (error) {
            console.error('[MemoryStore] Failed to update event:', error);
            throw error;
        }
    },

    updateEvents: async (updatesList) => {
        if (updatesList.length === 0) {return;}
        const db = getCurrentDb();
        if (!db) {return;}

        try {
            await db.transaction('rw', db.events, async () => {
                for (const { id, updates } of updatesList) {
                    const { id: _id, timestamp: _ts, ...safeUpdates } = updates as any;
                    const current = await db.events.get(id);
                    if (!current) {continue;}
                    if (safeUpdates.summary !== undefined && safeUpdates.summary !== current.summary && !Object.prototype.hasOwnProperty.call(safeUpdates, 'embedding')) {
                        safeUpdates.embedding = undefined; safeUpdates.is_embedded = false;
                    }
                    await db.events.update(id, safeUpdates);
                }
            });
            console.log(`[MemoryStore] Batch updated ${updatesList.length} events`);
        } catch (error) {
            console.error('[MemoryStore] Failed to batch update events:', error);
            throw error;
        }
    },

    toggleEventLock: async (eventId: string) => {
        if (!eventId) {return false;}
        const db = getCurrentDb();
        if (!db) {return false;}

        try {
            const existing = await db.events.get(eventId);
            if (!existing) {return false;}

            const newLockState = !existing.is_locked;
            await db.events.update(eventId, { is_locked: newLockState });
            console.log(`[MemoryStore] Toggled event lock: ${eventId} -> ${newLockState}`);
            return newLockState;
        } catch (error) {
            console.error('[MemoryStore] Failed to toggle event lock:', error);
            return false;
        }
    },

    getAllEvents: async () => {
        const db = getCurrentDb();
        if (!db) {return [];}

        try {
            return await db.events.orderBy('timestamp').toArray();
        } catch (error) {
            console.error('[MemoryStore] Failed to get all events:', error);
            return [];
        }
    },

    getArchivedEventSummaries: async () => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            const archivedEvents = events.filter(e => e.is_archived === true);

            if (archivedEvents.length === 0) {return '';}
            archivedEvents.sort((a, b) => a.timestamp - b.timestamp);

            const summaries = archivedEvents.map(e => e.summary).join('\n\n');
            return `<archived_summary>\n${summaries}\n</archived_summary>`;
        } catch (error) {
            console.error('[MemoryStore] Failed to get archived event summaries:', error);
            return '';
        }
    },

    // ==================== Agentic RAG 数据源 ====================

    getAgenticIndex: async (options = {}) => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const { corpus } = await recallCorpusCache.read(db);
            const config = { ...SettingsManager.get('apiSettings')?.recallConfig?.agenticIndex, ...options.config };
            return (await buildAgenticDirectory(corpus.events, { ...options, config, cacheKey: corpus.contentSignature })).text;
        } catch (error) {
            console.error('[MemoryStore] Failed to build agentic index:', error);
            return '';
        }
    },

    getPureActiveEvents: async (excludedIds = []) => {
        const db = tryGetCurrentDb();
        if (!db) {return '';}

        try {
            const events = await db.events.toArray();
            // 纯蓝灯：未归档事件（包含 Level>=1 大纲和 Level 0 详情）
            const excluded = new Set(excludedIds);
            const activeEvents = events.filter(e => !e.is_archived && (e.is_locked || !excluded.has(e.id)));

            if (activeEvents.length === 0) {return '';}
            activeEvents.sort((a, b) => a.timestamp - b.timestamp);

            const summaries = activeEvents.map(e => e.summary).join('\n\n');
            return `<active_events>\n${summaries}\n</active_events>`;
        } catch (error) {
            console.error('[MemoryStore] Failed to get pure active events:', error);
            return '';
        }
    }
});
