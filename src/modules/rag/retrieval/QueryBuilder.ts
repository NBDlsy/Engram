import type { EntityNode, EventNode } from '@/data/types/graph';
import { extractRecallTerms, getEntityAliases, isGenericRecallTerm, matchKey } from '@/modules/memory/EntityScanner';
import type { ScoredEvent } from './HybridScorer';

/** 本轮输入始终完整保留，增强词与背景分别限制长度。 */
export function truncateRecallText(
    text: string,
    limit: number,
    fromEnd = false
): string {
    const chars = [...text];
    if (chars.length <= limit) {
        return text;
    }
    if (limit <= 0) {
        return '';
    }
    return fromEnd
        ? '...' + chars.slice(-limit).join('')
        : chars.slice(0, limit).join('') + '...';
}

export function buildRecallQuery(
    currentInput: string,
    unifiedQueries?: string[],
    background?: string,
    backgroundLimit = 600,
    includeLabels = true
): string {
    const enhanced = [
        ...new Set(
            (unifiedQueries || []).filter(
                (query) =>
                    typeof query === 'string' &&
                    query.trim() &&
                    query !== currentInput
            )
        )
    ].join('\n');
    const context = background?.trim() || '';
    if (!enhanced && !context) {
        return currentInput;
    }

    const parts = currentInput
        ? [(includeLabels ? '[Current]\n' : '') + currentInput]
        : [];
    if (enhanced) {
        parts.push(
            (includeLabels ? '[Query]\n' : '') +
                truncateRecallText(enhanced, 500)
        );
    }
    if (context && context !== currentInput) {
        parts.push(
            (includeLabels ? '[Context]\n' : '') +
                truncateRecallText(context, backgroundLimit, true)
        );
    }
    return parts.join('\n\n');
}

/** 仅描述本轮可明确识别的人物，不从角色卡或消息署名推断正文说话者。 */
export interface RecallFocus {
    names: string[];
    source: 'current' | 'recent';
    context: string;
}

export function resolveRecallFocus(current: string, recent: string, events: EventNode[], entities: EntityNode[]): RecallFocus | undefined {
    const names = new Map<string, Set<string>>();
    const add = (name: string, canonical: string) => {
        const key = name.trim().toLowerCase();
        if ([...key].length < 2 || isGenericRecallTerm(key) || /^\/.*\/[gimsuy]*$/.test(key)) {return;}
        if (!names.has(key)) {names.set(key, new Set());}
        names.get(key)!.add(canonical.toLowerCase().trim());
    };
    for (const entity of entities) {
        if (entity.type !== 'char') {continue;}
        [entity.name, ...getEntityAliases(entity)].forEach(name => add(name, entity.name));
    }
    // 正文生成的人物可能没有实体档案，但已经出现在归档事件的 role 中。
    for (const event of events) {
        const roles = event.structured_kv?.role;
        for (const role of Array.isArray(roles) ? roles : []) {
            if (typeof role === 'string' && !names.has(role.toLowerCase().trim())) {add(role, role);}
        }
    }
    const named = (text: string) => {
        const found = new Set<string>();
        for (const [name, ids] of names) {
            if (ids.size === 1 && matchKey(text, name, true)) {found.add(ids.values().next().value!);}
        }
        return found;
    };
    const cleanRecent = recent.replace(/<(draft_notes|think|thinking)>[\s\S]*?<\/\1>/gi, '')
        // 外显状态块中的 {{char}} 不是正文互动对象；仅在焦点判断时忽略，不修改实际历史与时间状态。
        .replace(/^[\t ]*(?:审视剧情[：:]?[\t ]*|[-*][\t ]*(?:时间|场景|角色状态|衣着|情绪强度|姿势|距离)[：:][^\r\n]*)\r?$/gm, '').trim();
    const latest = cleanRecent.split(/\n\s*\n/).at(-1) || '';
    // 面向多人或全体的查询不缩成单人焦点。
    if (/大家|所有人|每个人|其他人|分别|全部|\b(?:all|everyone)\b/i.test(current)) {return undefined;}
    const currentRoles = named(current);
    const latestRoles = named(latest);
    const source = currentRoles.size ? 'current' : 'recent';
    const ambiguousCurrent = [...names].some(([name, ids]) => ids.size > 1 && matchKey(current, name, true));
    if (!currentRoles.size && (ambiguousCurrent || latestRoles.size !== 1
        || (/他|她|\b(?:he|she|they)\b/i.test(current) && named(cleanRecent).size > 1)
        || /离开|走远|不在场|已走|独自离去/.test(latest))) {return undefined;}
    const selected = currentRoles.size ? currentRoles : latestRoles;
    const focusNames = [...names].filter(([, ids]) => ids.size === 1 && selected.has(ids.values().next().value!)).map(([name]) => name);
    // 只有最近这一段确实围绕已知焦点时，才用它保留跨人物的具体剧情联系；不使用更早的话题。
    const context = latestRoles.size && [...latestRoles].every(role => selected.has(role)) ? latest : '';
    return { names: focusNames, source, context };
}

/** 只拦截另一人物的纯背景命中；共同人物、具体话题及保护记录仍使用原召回逻辑。 */
export function isUnrelatedBackgroundRecall(candidate: ScoredEvent, focus?: RecallFocus): boolean {
    const event = candidate.node;
    const evidence = candidate.keywordEvidence;
    const roles = Array.isArray(event?.structured_kv?.role) ? event.structured_kv.role : [];
    if (!focus || !event || !evidence || !roles.length || event.is_locked || event.is_archived === false) {return false;}
    if (roles.some(role => typeof role === 'string' && focus.names.includes(role.toLowerCase().trim()))) {return false;}
    const current = evidence.current;
    if (current.roles.length || current.locations.length || current.topics.length || current.summaryTerms.length
        || current.titleExact || current.timeAnchorMatch) {return false;}
    // 增强查询是预处理的显式检索线索，不能把既有复查流程的跨人物结果当作纯旧背景否决。
    const enhanced = evidence.enhanced;
    if (enhanced.roles.length || enhanced.locations.length || enhanced.topics.length || enhanced.summaryTerms.length
        || enhanced.titleExact || enhanced.timeAnchorMatch) {return false;}
    if (![evidence.recent, evidence.background].some(hit => hit.roles.length)) {return false;}
    if (focus.context) {
        const kv = event.structured_kv;
        const story = [kv?.event, ...(Array.isArray(kv?.logic) ? kv.logic : []), kv?.causality, event.summary]
            .filter(value => typeof value === 'string').join(' ');
        const terms = extractRecallTerms(focus.context).filter(term => !isGenericRecallTerm(term)
            && !focus.names.some(name => matchKey(name, term, true)));
        if (terms.some(term => matchKey(story, term, true)) || focus.names.some(name => matchKey(story, name, true))) {return false;}
    }
    return true;
}
