import type { EntityNode, EventNode } from '@/data/types/graph';
import { extractRecallTerms, getEntityAliases, matchKey, isGenericRecallTerm } from './EntityScanner';

export interface StoryMessage { text: string; name?: string; isUser?: boolean; isSystem?: boolean; floor: number }
export interface StoryEvidence { floor: number; text: string; eventIds: string[]; kind?: 'memory' }
export interface StoryClock {
    anchor: string;
    offset: number;
    style: 'relative' | 'ordinal' | 'calendar';
    calendar?: string;
    part?: string;
    evidence: StoryEvidence;
}
export interface StoryScene { location?: string; actors: string[]; focus?: string; references: Record<string, string>; evidence?: StoryEvidence; day?: string }
export interface StoryObligation {
    id: string;
    subject: string;
    actor?: string;
    action: string;
    objects?: string[];
    terms: string[];
    due?: string;
    status: 'pending' | 'fulfilled' | 'cancelled' | 'uncertain';
    created: StoryEvidence;
    updated: StoryEvidence;
    eventIds: string[];
}
export interface StoryState {
    version: 1;
    chatId: string;
    signature: string;
    throughFloor: number;
    clock?: StoryClock;
    scene: StoryScene;
    obligations: StoryObligation[];
    transitions: { kind: 'time' | 'scene' | 'obligation'; detail: string; evidence: StoryEvidence }[];
    staleEventIds?: string[];
}

export interface StoryReplayCheckpoint { state: StoryState; seededEventIds: string[] }
export interface StoryReplayOptions {
    resume?: StoryReplayCheckpoint;
    onCheckpoint?: (checkpoint: StoryReplayCheckpoint) => void;
}

const HISTORY = /回忆|忆起|想起|曾经|当年|当时|往事|梦见|梦中|假如|假设|如果|昨日|昨天|去年/;
const FUTURE = /明天|后天|明日|将要|打算|准备|计划|希望|以后|下次|未来|就会|将会|(?:想要|想|会|要|将)(?:在|到|去|走进|进入|来到|到达|抵达|回到|转场|归还|交还|还给|完成|赴约|见面|交付)/;
const UNCERTAIN = /可能|也许|似乎|据说|听说|不确定|尚不清楚|猜测/;
const NEGATED = /还没|尚未|没有|没能|并未|未曾|未完成|没有兑现|没(?:有)?(?:归还|还给|赴约|交付)/;
const ACTIONS: Record<string, RegExp> = {
    return: /归还|交还|还给|还清/, meet: /见面|会面|赴约|碰面/,
    deliver: /交付|交给|送达|送交/, find: /寻找|找到|找回|取回/,
    help: /帮助|协助|救援|救出/, finish: /完成|兑现|履行/
};
const GENERIC = new Set(['明天', '后天', '约定', '承诺', '计划', '任务', '准备', '归还', '交还', '还给', '见面', '完成', '已经', '今天', '下次', '事情', '自己', '明日', '兑现', '履行']);
const clean = (text: string) => text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').replace(/<[^>]*>/g, '').replace(/[*`]/g, '').trim();
const question = (text: string) => /[?？]/.test(text);
const evidence = (floor: number, text: string, eventIds: string[] = []): StoryEvidence => ({ floor, text: text.slice(0, 180), eventIds });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const deniesTask = (prefix: string) => /没有|拒绝|取消|撤销|尚未|未曾|并未|不愿|不肯|不想|(?:不|未|没|不会)$/.test(prefix);

export function chineseNumber(value: string): number {
    if (/^\d+$/.test(value)) {return Number(value);}
    const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    let total = 0, digit = 0;
    for (const char of value) {
        if (char === '十' || char === '百') {total += (digit || 1) * (char === '十' ? 10 : 100); digit = 0;}
        else if (char in digits) {digit = digits[char];} else {return NaN;}
    }
    return total + digit;
}

function calendar(text: string): string | undefined {
    const match = text.match(/(?<!\d)(\d{4})(?:年|[-/])(\d{1,2})(?:月|[-/])(\d{1,2})(?:日)?/);
    if (!match || /历$/.test(text.slice(0, match.index).trim())) {return undefined;}
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
        ? date.toISOString().slice(0, 10) : undefined;
}
function addDays(date: string, days: number): string {
    const value = new Date(date + 'T00:00:00Z'); value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
}
export function formatStoryClock(clock?: StoryClock): string {
    if (!clock) {return '未知';}
    const label = clock.calendar || (clock.style === 'ordinal' ? `${clock.anchor}第${clock.offset + 1}天`
        : clock.offset === 0 ? /历.*年.*月.*日$/.test(clock.anchor) ? clock.anchor : `${clock.anchor}当日`
            : `${clock.anchor}后第${clock.offset}天`);
    return label + (clock.part ? ` ${clock.part}` : '');
}

function location(raw: string, entities: EntityNode[]): string | undefined {
    const text = raw.replace(/^[：:\s]+|[，。！？;；].*$/g, '').trim().replace(/^了\s*/, '');
    const candidates = new Set(entities.filter(entity => entity.type === 'loc')
        .filter(entity => [entity.name, ...getEntityAliases(entity)].some(key => text.startsWith(key)))
        .map(entity => entity.name));
    if (candidates.size === 1) {return [...candidates][0];}
    if (/^(?:清晨|早晨|上午|中午|下午|傍晚|晚上|深夜|凌晨|夜晚)$/.test(text)) {return undefined;}
    if (candidates.size > 1 || text.length > 16 || /准备|计划|开始|继续|说|问|想|发现|遇到|寻找|状态|阶段|模式|生活|话题/.test(text)) {return undefined;}
    return text.length >= 2 ? text.replace(/了$/, '') : undefined;
}
function actor(text: string, message: StoryMessage, entities: EntityNode[]): string | undefined {
    const promise = text.match(/答应|承诺|计划|打算|任务[：:]/);
    const before = promise ? text.slice(Math.max(0, promise.index! - 60), promise.index)
        : text.split(/约定|准备|归还|交还|还给|见面|交付|完成|兑现/)[0];
    const named = entities.filter(entity => entity.type === 'char' && matchKey(before, entity.name, true));
    if (named.length === 1) {return named[0].name;}
    return /我/.test(before) && message.name ? message.name : undefined;
}
function action(text: string): string {
    return Object.keys(ACTIONS).find(key => ACTIONS[key].test(text)) || 'finish';
}
function taskObjects(text: string): string[] {
    const before = text.match(/(?:把|将)([^，。;；]{2,40}?)(?:归还|交还|还给)/);
    const after = text.match(/(?:归还|交还|还给)(?:了)?\s*([^，。;；]{2,40})/);
    const raw = (before?.[1] || after?.[1] || '').split(/给|的约定|的承诺|的任务/)[0];
    return raw.split(/[和、及]/).map(item => item.trim().replace(/^(?:一(?:枚|个|只|块|件)|这(?:枚|个|件)|那(?:枚|个|件))/, '')
        .replace(/[了”」"']+$/, '')).filter(item => item.length >= 2);
}
function taskTerms(text: string, names: Set<string>): string[] {
    return extractRecallTerms(text).filter(term => !GENERIC.has(term) && !names.has(term) && !/^\d/.test(term));
}
function sharesTask(text: string, obligation: StoryObligation): boolean {
    if (obligation.objects?.length) {
        const observed = taskObjects(text);
        if (observed.length ? !obligation.objects.every(object => observed.includes(object))
            : !obligation.objects.every(object => matchKey(text, object, true))) {return false;}
    }
    return obligation.terms.some(term => matchKey(text, term, true))
        && (ACTIONS[obligation.action].test(text) || /约定|承诺|任务/.test(text));
}

/** 从消息顺序重放明确事实；不修改历史事件，不使用计算机日期补剧情日期。 */
export function deriveStoryState(chatId: string, messages: StoryMessage[], entities: EntityNode[], events: EventNode[] = [],
    trustedEventIds = new Set<string>(), replay: StoryReplayOptions = {}): StoryState {
    const throughFloor = messages.at(-1)?.floor || 0;
    const resume = replay.resume?.state.chatId === chatId && replay.resume.state.throughFloor <= throughFloor ? replay.resume : undefined;
    const resumedFloor = resume?.state.throughFloor || 0;
    const state: StoryState = resume ? structuredClone(resume.state) : { version: 1, chatId, signature: '', throughFloor,
        scene: { actors: [], references: {} }, obligations: [], transitions: [] };
    state.throughFloor = throughFloor; state.signature = ''; delete state.staleEventIds;
    const obligations = new Map(state.obligations.map(item => [item.id, item]));
    const seededEventIds = new Set(resume?.seededEventIds || []);
    const checkpoint = (floor: number, final = false) => {
        // 检查点只保存在内存；限制重复保存的大事项集合。
        if (!replay.onCheckpoint || (!final && (floor % 32 !== 0 || obligations.size > 256))) {return;}
        replay.onCheckpoint({ state: structuredClone({ ...state, throughFloor: floor, obligations: [...obligations.values()] }), seededEventIds: [...seededEventIds] });
    };
    const nameTerms = new Set(entities.flatMap(entity => extractRecallTerms(entity.name)));
    const nameOwners = new Map<string, Set<string>>();
    const primary = new Set(entities.filter(entity => entity.type === 'char').map(entity => entity.name.toLowerCase()));
    const entitiesById = new Map(entities.map(entity => [entity.id, entity]));
    for (const entity of entities.filter(entity => entity.type === 'char')) {
        for (const name of [entity.name, ...getEntityAliases(entity).filter(alias => !primary.has(alias.toLowerCase()) && !isGenericRecallTerm(alias))]) {
            if (name.length < 2 || name.startsWith('/')) {continue;}
            const key = name.toLowerCase(); if (!nameOwners.has(key)) {nameOwners.set(key, new Set());}
            nameOwners.get(key)!.add(entity.id);
        }
    }
    const uniqueNames = [...nameOwners].filter(([, owners]) => owners.size === 1).map(([name]) => name).sort((a, b) => b.length - a.length);
    const presence = uniqueNames.length ? new RegExp(`(?<![a-z0-9_])(${uniqueNames.map(escape).join('|')})(?![a-z0-9_])[^，。]{0,3}?(说|问|回答|点头|微笑|走进|来到|站在|坐在|同行|陪着|离开|退出|走了)`, 'giu') : undefined;
    const applyPresence = (clause: string, speechOnly: boolean) => {
        if (!presence) {return;}
        presence.lastIndex = 0;
        for (const hit of clause.matchAll(presence)) {
            if (speechOnly && (!/^(?:说|问|回答)$/.test(hit[2])
                || FUTURE.test(clause.slice(0, hit.index)) || HISTORY.test(clause.slice(0, hit.index) + hit[0])
                || UNCERTAIN.test(clause.slice(0, hit.index) + hit[0]))) {continue;}
            const name = entitiesById.get([...nameOwners.get(hit[1].toLowerCase())!][0])!.name;
            if (/离开|退出|走了/.test(hit[2])) {state.scene.actors = state.scene.actors.filter(actor => actor !== name);}
            else if (!state.scene.actors.includes(name)) {state.scene.actors.push(name);}
        }
    };
    const evidenceEvents = events.filter(event => trustedEventIds.has(event.id) && event.source_range)
        .sort((a, b) => a.source_range.start_index - b.source_range.start_index);
    const activeEvidence = new Map<string, EventNode>();
    let evidenceIndex = 0;
    const firstFloor = messages.find(message => !message.isSystem)?.floor || 1;
    const transition = (kind: 'time' | 'scene' | 'obligation', detail: string, proof: StoryEvidence) => {
        state.transitions.push({ kind, detail, evidence: proof });
        if (state.transitions.length > 24) {state.transitions.shift();}
    };
    const eventIdsAt = (_floor: number, text: string) => {
        if (!activeEvidence.size) {return [];}
        const terms = taskTerms(text, nameTerms);
        return [...activeEvidence.values()].filter(event => terms.some(term => matchKey(event.summary, term, true))).map(event => event.id);
    };
    const addTask = (subject: string, message: StoryMessage, status: StoryObligation['status'], ids: string[] = []) => {
        subject = subject.trim().replace(/[”」"']+$/, '');
        if (/^(?:当日|当天|后第|后的第|时间|日期)/.test(subject)
            || (!Object.values(ACTIONS).some(pattern => pattern.test(subject)) && !/调查|修复|购买|参加|出发|前往|拜访|保护|探索/.test(subject))) {return;}
        const who = actor(message.text, message, entities);
        const terms = taskTerms(subject, new Set(extractRecallTerms(who || '')));
        if (!terms.length || subject.length < 2) {return;}
        const kind = action(subject);
        const objects = kind === 'return' ? taskObjects(subject) : [];
        const delayMatch = subject.match(/([零〇一二两三四五六七八九十百\d]+)天后/);
        const delay = /后天/.test(subject) ? 2 : /明天|明日/.test(subject) ? 1 : delayMatch ? chineseNumber(delayMatch[1]) : undefined;
        const fromEvent = status === 'uncertain' && ids.length > 0;
        const due = calendar(subject) || (!fromEvent && delay ? state.clock?.calendar ? addDays(state.clock.calendar, delay)
            : state.clock ? formatStoryClock({ ...state.clock, offset: state.clock.offset + delay, part: undefined })
                : `第${message.floor}楼约定后第${delay}天` : undefined);
        const matches = [...obligations.values()].filter(item => item.action === kind && item.actor === who
            && (objects.length && item.objects?.length ? JSON.stringify(item.objects) === JSON.stringify(objects)
                : item.terms.some(term => terms.includes(term))));
        const existing = fromEvent ? matches.find(item => item.eventIds.some(id => ids.includes(id))) || matches.at(-1)
            : matches.findLast(item => item.status === 'pending' || item.status === 'uncertain');
        if (existing) {
            existing.eventIds = [...new Set([...existing.eventIds, ...ids])];
            if (existing.status === 'uncertain' && status === 'pending') {existing.status = status; existing.updated = evidence(message.floor, message.text, ids); existing.due = due;}
            else if (status === 'pending' && /改期|延期|推迟|重新约定|改到|改成/.test(message.text)) {
                existing.due = due || existing.due; existing.updated = evidence(message.floor, message.text, ids);
            }
            return;
        }
        const proof = evidence(message.floor, message.text, ids);
        if (fromEvent) {proof.kind = 'memory';}
        const id = ids[0] ? `event:${ids[0]}:${obligations.size}` : `floor:${message.floor}:${obligations.size}`;
        const item: StoryObligation = { id, subject, actor: who, action: kind, objects, terms, due, status,
            created: proof, updated: proof, eventIds: ids };
        obligations.set(id, item); transition('obligation', `${subject}：${status}`, proof);
    };
    // 没有可校验来源的旧事件只作为待确认事项，不能直接宣布完成或推进时间。
    const eventSeeds = events.filter(event => !(event.source?.kind === 'chat' && !trustedEventIds.has(event.id))
        && (event.source?.kind === 'import' || !event.source_range || event.source_range.end_index <= state.throughFloor))
        .sort((a, b) => (a.source?.kind === 'import' ? 0 : a.source_range?.end_index || 0)
            - (b.source?.kind === 'import' ? 0 : b.source_range?.end_index || 0) || a.id.localeCompare(b.id));
    const seedEvent = (event: EventNode) => {
        if (seededEventIds.has(event.id)) {return;}
        seededEventIds.add(event.id);
        const text = `${event.structured_kv?.causality || ''} ${event.summary || ''}`;
        const match = text.match(/(?:答应|承诺|计划|任务[：:])([^，。？！;；\n]{2,80})/)
            || text.match(/约定([^，。？！;；\n]{2,80})/);
        if (match && !deniesTask(text.slice(Math.max(0, match.index! - 8), match.index))) {
            const roles = event.structured_kv?.role || [];
            addTask(match[1], { floor: event.source_range?.start_index || 0, text, name: roles.length === 1 ? roles[0] : undefined },
                'uncertain', [event.id]);
        }
    };
    let seedIndex = 0;
    for (const message of messages) {
        if (message.floor <= resumedFloor) {continue;}
        if (message.isSystem) {checkpoint(message.floor); continue;}
        while (evidenceIndex < evidenceEvents.length && evidenceEvents[evidenceIndex].source_range.start_index <= message.floor) {
            const event = evidenceEvents[evidenceIndex++]; activeEvidence.set(event.id, event);
        }
        for (const [id, event] of activeEvidence) {if (event.source_range.end_index < message.floor) {activeEvidence.delete(id);}}
        while (seedIndex < eventSeeds.length && (eventSeeds[seedIndex].source?.kind === 'import' ? 0 : eventSeeds[seedIndex].source_range?.end_index || 0) <= message.floor) {
            seedEvent(eventSeeds[seedIndex++]);
        }
        const text = clean(message.text);
        let advanced = false;
        for (const raw of text.match(/[^。！？!?\n;；]+[。！？!?\n;；]?/g) || []) {
            const clause = raw.trim();
            if (!clause) {continue;}
            if (question(clause) || HISTORY.test(clause)) {applyPresence(clause, true); continue;}
            const proof = evidence(message.floor, clause, eventIdsAt(message.floor, clause));
            const future = FUTURE.test(clause);
            const uncertain = UNCERTAIN.test(clause);
            const timeClause = future ? clause.match(/^(?:时间|当前(?:剧情)?时间|日期)[：:]([^，。]{2,80})|^(?:第二天|次日|翌日|新的一天)[，,]/)?.[0] : clause;
            if (timeClause && !uncertain) {
                const declared = /(?:时间|日期)[：:]|今天(?:是|为)|现在(?:已经)?是|目前是/.test(timeClause)
                    || /^[【\[\s]*(?:在)?(?:\d{3,4}(?:年|[-/])|[^\s，:：。]{1,12}历)/.test(timeClause);
                const date = declared ? calendar(timeClause) : undefined;
                const customDate = declared ? timeClause.match(/[^\s，:：。]{1,12}历[零〇一二三四五六七八九十百\d]+年\d{1,2}月\d{1,2}日/)?.[0] : undefined;
                const relative = timeClause.match(/([^：:，。\n]{2,40}?)后第([零〇一二两三四五六七八九十百\d]+)天/);
                const origin = timeClause.match(/(?:时间|日期)[：:]\s*([^，。\n]{2,40}?)(?:当日|当天)/);
                const ordinal = timeClause.match(/^(?:时间|当前(?:剧情)?时间|日期)[：:]\s*第([零〇一二两三四五六七八九十百\d]+)天|^(?:剧情|故事)?第([零〇一二两三四五六七八九十百\d]+)天/);
                const advance = timeClause.match(/(?:又?过了|又过)([零〇一二两三四五六七八九十百\d]+)天|([零〇一二两三四五六七八九十百\d]+)天后|(?:第二天|次日|翌日|新的一天)/);
                const part = timeClause.match(/凌晨|清晨|早晨|上午|中午|下午|傍晚|晚上|夜晚|深夜/)?.[0];
                const previous = formatStoryClock(state.clock);
                if (date) {state.clock = { anchor: date, offset: 0, calendar: date, style: 'calendar', part, evidence: proof };}
                else if (customDate) {state.clock = { anchor: customDate, offset: 0, style: 'relative', part, evidence: proof };}
                else if (relative && (declared || (relative.index === 0 && !/写着|刻着|铭文|标签|记载|书上|纸上|信上|日记(?:里|中)/.test(relative[1])))) {
                    const offset = chineseNumber(relative[2]);
                    if (Number.isFinite(offset) && offset >= 0 && offset <= 36500) {
                        const anchor = relative[1].replace(/^(?:当前(?:剧情)?时间|时间|现在是|今天是|目前是)[：:\s]*/, '').trim();
                        state.clock = { anchor, offset, style: 'relative', part, evidence: proof };
                    }
                } else if (origin) {state.clock = { anchor: origin[1], offset: 0, style: 'relative', part, evidence: proof };}
                else if (ordinal && (ordinal[1] || !timeClause.startsWith('第二天'))) {
                    const day = chineseNumber(ordinal[1] || ordinal[2]);
                    if (day > 0 && day <= 36500) {state.clock = { anchor: '', offset: day - 1, style: 'ordinal', part, evidence: proof };}
                }
                else if (advance && (!advanced || /又过/.test(advance[0]))
                    && (advance.index === 0 || /(?:过了|又过)/.test(advance[0]) || /到了|推进到|来到|现在是|已经是/.test(timeClause.slice(0, advance.index)))
                    && !/讨论|谈及|提到|商量|约定|承诺/.test(timeClause.slice(0, advance.index))
                    && !(state.clock?.evidence.text.includes('第二天') && /第二天(?:的|上午|下午|晚上|早晨|清晨)/.test(clause))
                    && clause !== state.clock?.evidence.text) {
                    const days = advance[1] || advance[2] ? chineseNumber(advance[1] || advance[2]) : 1;
                    if (Number.isFinite(days) && days > 0 && days <= 36500) {
                        const prior = state.clock || { anchor: `第${firstFloor}楼场景`, offset: 0, style: 'relative' as const, evidence: proof };
                        state.clock = { ...prior, offset: prior.offset + days,
                            calendar: prior.calendar ? addDays(prior.calendar, days) : undefined, part, evidence: proof };
                        advanced = true;
                    }
                } else if (part && state.clock) {state.clock = { ...state.clock, part, evidence: proof };}
                if (formatStoryClock(state.clock) !== previous) {transition('time', formatStoryClock(state.clock), proof);}
            }
            if (!future && !uncertain) {
                const ref = clause.match(/(老地方|老地点)(?:指的是|就是|是|指)\s*([^，。！？\n]{2,30})/);
                if (ref) {const target = location(ref[2], entities); if (target) {state.scene.references[ref[1]] = target;}}
                const place = clause.match(/(?:当前地点|当前场景|地点|场景)[：:]\s*([^，。！？\n]{2,30})/)
                    || clause.match(/(?:来到|到达|抵达|走进|进入|回到|转场到|转场至)([^，。！？\n]{2,30})/);
                if (place) {
                    const target = location(place[1], entities);
                    if (target) {
                        if (target !== state.scene.location) {state.scene.actors = []; state.scene.focus = undefined;}
                        state.scene.location = target; state.scene.evidence = proof; state.scene.day = formatStoryClock(state.clock);
                        transition('scene', target, proof);
                    }
                }
                const focus = clause.match(/正在(?:处理|讨论|调查|寻找|准备)\s*([^，。！？\n]{2,40})/);
                if (focus) {state.scene.focus = focus[1];}
            }
            applyPresence(clause, future || uncertain);
            const task = clause.match(/(?:答应|承诺|约定|计划|打算|任务[：:])([^，。？！;；\n]{2,80})/);
            const createsTask = task && !deniesTask(clause.slice(Math.max(0, task.index! - 8), task.index))
                && !/之前|以前|原先|早先|此前|前几天/.test(clause.slice(0, task.index))
                && !/^(?:已经|已取消|已完成|已兑现|取消了|完成了|兑现了)/.test(task[1]);
            if (createsTask) {
                addTask(task[1], { ...message, text: clause }, uncertain ? 'uncertain' : 'pending', proof.eventIds);
            }
            if (future || createsTask || !obligations.size) {continue;}
            const cancelled = /取消|作废|不再|放弃|撤销|不用|不必/.test(clause);
            const completed = !NEGATED.test(clause) && !/谈及|提到|讨论|商量|提醒|要求|询问|请求|应该|需要|必须|尝试|试图/.test(clause)
                && /(?:已经|已)[^，。]{0,12}?(?:归还|交还|还给|完成|兑现|履行|赴约|见面|交付|送达|找到|取回)|完成了|兑现了|履行了|归还了|交还了|还给了|如约|成功/.test(clause);
            const correction = NEGATED.test(clause) && /更正|实际|其实|事实上|误传|原来/.test(clause);
            if (!uncertain && !cancelled && !completed && !correction) {continue;}
            const who = actor(clause, message, entities);
            const matching = [...obligations.values()].filter(item => sharesTask(clause, item) && !(who && item.actor && who !== item.actor));
            const live = matching.filter(item => item.status === 'pending' || item.status === 'uncertain');
            for (const item of obligations.values()) {
                if (!matching.includes(item) || (live.length && !live.includes(item))) {continue;}
                if (cancelled && item.status === 'fulfilled') {continue;}
                const next = uncertain ? 'uncertain' : cancelled ? 'cancelled' : completed ? 'fulfilled' : correction ? 'pending' : undefined;
                if (!next || (next === 'uncertain' && (item.status === 'fulfilled' || item.status === 'cancelled'))) {continue;}
                if (item.status !== next) {
                    item.status = next; item.updated = proof; item.eventIds = [...new Set([...item.eventIds, ...proof.eventIds])];
                    transition('obligation', `${item.subject}：${next}`, proof);
                }
            }
        }
        checkpoint(message.floor);
    }
    while (seedIndex < eventSeeds.length && eventSeeds[seedIndex].source?.kind === 'import') {seedEvent(eventSeeds[seedIndex++]);}
    state.obligations = [...obligations.values()];
    checkpoint(throughFloor, true);
    return state;
}

export function relevantObligations(state: StoryState, query: string): StoryObligation[] {
    const terms = extractRecallTerms(query).filter(term => !GENERIC.has(term));
    const relevant = state.obligations.filter(item => item.terms.some(term => terms.includes(term))
        || (/约定|承诺|任务|待办|未完成|完成|兑现|取消|答应/.test(query) && item.actor && matchKey(query, item.actor, true)));
    if (relevant.length) {return relevant;}
    if (/待办|未完成|接下来|还需要|还要/.test(query) && !/是否|有没有|完成了吗|兑现了吗/.test(query)) {
        return state.obligations.filter(item => item.status === 'pending'
            && (!item.actor || !state.scene.actors.length || state.scene.actors.includes(item.actor)))
            .sort((a, b) => b.updated.floor - a.updated.floor).slice(0, 8);
    }
    return /约定|承诺|任务|待办|未完成|接下来|那件事/.test(query) && state.obligations.length === 1 ? state.obligations : [];
}

export function storyRetrievalContext(state: StoryState, query: string): string {
    const parts: string[] = [];
    if (/他|她/.test(query) && state.scene.actors.length === 1) {parts.push(state.scene.actors[0]);}
    if (/这里|此处/.test(query) && state.scene.day === formatStoryClock(state.clock) && state.scene.location) {parts.push(state.scene.location);}
    Object.entries(state.scene.references).forEach(([key, target]) => {if (query.includes(key)) {parts.push(target);}});
    if (/那件事|约定|承诺|未完成|待办/.test(query)) {relevantObligations(state, query).forEach(item => parts.push(item.subject));}
    return [...new Set(parts)].join('；');
}

export function formatStoryContext(state: StoryState, query = '', limit = 8): string {
    const relevant = relevantObligations(state, query);
    const items = (query.trim() ? relevant : state.obligations.filter(item => item.status !== 'uncertain'))
        .slice().sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.updated.floor - a.updated.floor).slice(0, limit);
    if (!state.clock && !state.scene.location && !state.scene.actors.length && !items.length && !state.staleEventIds?.length) {return '';}
    const labels = { pending: '待完成', fulfilled: '已完成', cancelled: '已取消', uncertain: '待确认' };
    const lines = ['<current_story_context>', '以下为有消息依据的剧情状态；未知信息不要补全，计划不代表时间已推进。',
        `剧情时间：${formatStoryClock(state.clock)}`];
    lines.push('状态只反映所列证据；本轮明确的新时间或事实优先，不把尚未识别到更新当成确定未完成。');
    if (state.obligations.length) {lines.push('事项原文的相对日期以创建消息为参照，以固定计划时间为准，不按本轮重新解释。');}
    if (state.staleEventIds?.length) {lines.push('部分历史摘要的来源消息已变化；保留的锁定或显式选择记录仅作历史版本参考，其当前状态需核对。');}
    if (state.clock) {lines.push(`时间依据：第${state.clock.evidence.floor}楼「${state.clock.evidence.text}」`);}
    if (state.scene.location) {lines.push(`最近确认地点：${state.scene.location}`);}
    if (state.scene.actors.length) {lines.push(`最近明确人物：${state.scene.actors.slice(-12).join('、')}${state.scene.actors.length > 12 ? `等 ${state.scene.actors.length} 人` : ''}${state.scene.actors.length > 1 ? '；指代需结合本轮确认' : ''}`);}
    for (const item of items) {
        const subject = item.due ? item.subject.replace(/^(?:明天|后天|明日|[零〇一二两三四五六七八九十百\d]+天后)\s*/, '') : item.subject;
        const source = item.updated.kind === 'memory' ? `历史档案 ${item.updated.eventIds.join('、')}` : `第${item.updated.floor}楼`;
        lines.push(`事项：${subject}；${labels[item.status]}${item.due ? `；固定计划时间：${item.due}` : ''}；依据${source}「${item.updated.text}」`);
    }
    lines.push('</current_story_context>');
    return lines.join('\n');
}
