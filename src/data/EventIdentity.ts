import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { EventNode } from './types/graph';

const normalizeText = (text: unknown): string => String(text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();

/** 输入文本与楼层共同标识一次提取；文本被编辑后允许重新提取。 */
export function getEventSource(kind: 'chat' | 'import', range: [number, number], text: string): NonNullable<EventNode['source']> {
    return { kind, fingerprint: bytesToHex(sha256(JSON.stringify([kind, range, text]))) };
}

/** 保守匹配：不做语义近似，不跨来源楼层、抽象层级或导入文档合并。 */
export function getEventContentKey(event: Pick<EventNode, 'summary' | 'structured_kv' | 'level' | 'source_range' | 'source'>): string | null {
    const range = event.source_range;
    if (typeof event.summary !== 'string' || !event.summary.trim() || !range || !Number.isFinite(range.start_index) ||
        !Number.isFinite(range.end_index) || range.start_index < 0 || range.end_index < range.start_index) {return null;}
    const kv = event.structured_kv;
    const strings = (value: unknown): string[] => Array.isArray(value)
        ? value.map(item => normalizeText(String(item))).sort()
        : value == null ? [] : [normalizeText(String(value))];
    return JSON.stringify([
        event.source?.kind ?? 'chat',
        event.source?.kind === 'import' ? event.source.fingerprint : '',
        event.level, range.start_index, range.end_index, normalizeText(event.summary),
        kv ? [normalizeText(kv.event || ''), normalizeText(kv.time_anchor || ''), strings(kv.role),
            strings(kv.location), strings(kv.logic), normalizeText(kv.causality || '')] : null,
    ]);
}

/** 只返回可供用户核对的多余副本；优先保留锁定、活跃、已嵌入、较早的记录。 */
export function findDuplicateEventIds(events: EventNode[]): string[] {
    const groups = new Map<string, EventNode[]>();
    for (const event of events) {
        if (event.level !== 0) {continue;}
        const key = getEventContentKey(event);
        if (!key) {continue;}
        const group = groups.get(key) ?? [];
        group.push(event);
        groups.set(key, group);
    }
    const referencedIds = new Set(events.map(event => event.parent_id).filter(Boolean));
    const duplicates: string[] = [];
    for (const group of groups.values()) {
        group.sort((a, b) => Number(Boolean(b.is_locked)) - Number(Boolean(a.is_locked)) ||
            Number(Boolean(a.is_archived)) - Number(Boolean(b.is_archived)) ||
            Number(Boolean(b.embedding?.length)) - Number(Boolean(a.embedding?.length)) ||
            a.timestamp - b.timestamp || a.id.localeCompare(b.id));
        duplicates.push(...group.slice(1).filter(event => !event.is_locked && !referencedIds.has(event.id)).map(event => event.id));
    }
    return duplicates;
}
