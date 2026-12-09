import { Logger } from '@/core/logger';
import type { EntityNode, EventNode } from '@/data/types/graph';

const MODULE = 'EntityScanner';

/**
 * 封装酒馆原生的正则解析方法
 */
function parseRegexFromString(input: string): RegExp | null {
    try {
        // @ts-expect-error - 尝试从全局获取，SillyTavern 导出了这个方法
        if (typeof window.parseRegexFromString === 'function') {
            // @ts-expect-error
            return window.parseRegexFromString(input);
        }
    } catch (error) {
        Logger.warn(MODULE, '无法获取酒馆原生 parseRegexFromString，降级为普通正则', error);
    }

    // 降级方案：简单的斜杠包裹正则解析
    const match = input.match(/^\/(.*)\/([gimsuy]*)$/);
    if (match) {
        try {
            return new RegExp(match[1], match[2] || 'i');
        } catch {
            return null;
        }
    }
    return null;
}

/**
 * 匹配函数，尽可能复刻酒馆的 matchKeys 逻辑
 */
export function matchKey(text: string, keyword: string, wholeWords = false): boolean {
    if (!keyword || !text) {return false;}

    // 1. 尝试正则匹配
    const regex = parseRegexFromString(keyword);
    if (regex) {
        regex.lastIndex = 0;
        return regex.test(text);
    }

    // 2. 降级为普通字符串包含匹配（忽略大小写）
    const haystack = text.toLowerCase();
    const needle = keyword.toLowerCase().trim();
    if (!needle) {return false;}
    if (wholeWords && /^[\w\s'-]+$/.test(needle)) {
        const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(^|[^a-z0-9_])${escaped}(?=$|[^a-z0-9_])`, 'i').test(text);
    }
    return haystack.includes(needle);
}

/** 保留原有正则触发规则，统一拆分旧数据中的逗号别名。 */
export function getEntityAliases(entity: Pick<EntityNode, 'aliases'>): string[] {
    return [...new Set((Array.isArray(entity.aliases) ? entity.aliases : [])
        .filter((alias): alias is string => typeof alias === 'string')
        .flatMap(alias => /^\/.*\/[gimsuy]*$/.test(alias)
            ? [alias] : alias.split(/[,，]/))
        .map(alias => alias.trim()).filter(Boolean))];
}
const GENERIC_RECALL_TERMS = new Set(['皇家', '帝国', '王国', '顾问', '国王', '王子', '公主', '队长', 'captain', 'king']);
export function isGenericRecallTerm(term: string): boolean {return GENERIC_RECALL_TERMS.has(term.toLowerCase().trim());}

const RECALL_STOP_WORDS = new Set([
    '这个', '那个', '这些', '那些', '什么', '怎么', '为什么', '是否', '可以', '还是',
    '然后', '已经', '现在', '之前', '之后', '一下', '一个', '我们', '你们', '他们',
    '她们', '自己', '事情', '请问', '告诉', '知道', '有关', 'the', 'and', 'that',
    'this', 'with', 'from', 'about', 'what', 'where', 'when', 'have', 'does', 'please'
]);
let recallSegmenter: Intl.Segmenter | undefined;
let segmenterConstructor: typeof Intl.Segmenter | undefined;

/** 使用浏览器原生分词；旧环境按英文词和中文双字片段退化，不增加依赖。 */
export function extractRecallTerms(text: string): string[] {
    if (!text) {return [];}
    let words: string[];
    if (typeof Intl.Segmenter === 'function') {
        if (!recallSegmenter || segmenterConstructor !== Intl.Segmenter) {
            recallSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' }); segmenterConstructor = Intl.Segmenter;
        }
        words = [...recallSegmenter.segment(text)].filter(part => part.isWordLike).map(part => part.segment);
    } else {
        words = (text.match(/[a-zA-Z0-9_'-]+|[\p{Script=Han}]+/gu) || []).flatMap(word => {
            if (!/\p{Script=Han}/u.test(word)) {return [word];}
            const chars = [...word];
            return chars.length <= 2 ? [word] : chars.slice(0, -1).map((char, i) => char + chars[i + 1]);
        });
    }
    return [...new Set(words.map(word => word.toLowerCase().trim())
        .filter(word => [...word].length >= 2 && !/^\d+$/.test(word) && !RECALL_STOP_WORDS.has(word)))];
}

/**
 * 扫描上下文中提及的实体
 */
export function scanEntities(text: string, entities: EntityNode[]): EntityNode[] {
    const hitEntities: EntityNode[] = [];

    for (const entity of entities) {
        let hit = false;

        // 检查主名
        if (matchKey(text, entity.name)) {
            hit = true;
        }

        // 检查别名/触发词
        if (!hit && Array.isArray(entity.aliases)) {
            for (const alias of getEntityAliases(entity)) {
                if (matchKey(text, alias)) {
                    hit = true;
                    break;
                }
            }
        }

        if (hit) {
            hitEntities.push(entity);
        }
    }

    return hitEntities;
}

/** 复用原有匹配规则，统计人物/地点的不同触发词命中数。 */
export function countEventKeywordMatches(text: string, event: EventNode): number {
    if (!text || !event) {return 0;}
    const keys = [
        ...(Array.isArray(event.structured_kv?.role) ? event.structured_kv.role : []),
        ...(Array.isArray(event.structured_kv?.location) ? event.structured_kv.location : []),
    ];
    return [...new Set(keys.filter(key => typeof key === 'string' && key.trim()))]
        .filter(key => matchKey(text, key)).length;
}

export function matchEvent(text: string, event: EventNode): boolean {
    return countEventKeywordMatches(text, event) > 0;
}

/**
 * 扫描上下文中提及的事件（基于角色和地点）
 */
export function scanEvents(text: string, events: EventNode[]): EventNode[] {
    const hitEvents: EventNode[] = [];

    for (const event of events) {
        if (matchEvent(text, event)) {
            hitEvents.push(event);
        }
    }

    return hitEvents;
}
