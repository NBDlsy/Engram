import { isEqual, isPlainObject } from 'lodash';

/** 把来源实际修改的字段合入最新目标；编辑列表时可按 ID 保留其他记录的新版本。 */
export function mergeSettingsChanges(previous: any, next: any, target: any, mergeLists = false): any {
    if (isEqual(previous, next)) {return target;}
    const keyed = (value: any): value is { id: string }[] => Array.isArray(value)
        && value.every(item => isPlainObject(item) && typeof item.id === 'string')
        && new Set(value.map(item => item.id)).size === value.length;
    if (mergeLists && keyed(previous) && keyed(next) && keyed(target)) {
        const before = new Map(previous.map(item => [item.id, item]));
        const after = new Map(next.map(item => [item.id, item]));
        const result = new Map(target.map(item => [item.id, item]));
        for (const id of before.keys()) {if (!after.has(id)) {result.delete(id);}}
        for (const [id, item] of after) {
            if (before.has(id) && !result.has(id)) {continue;}
            result.set(id, mergeSettingsChanges(before.get(id), item, result.get(id), true));
        }
        const reordered = !isEqual(previous.filter(item => after.has(item.id)).map(item => item.id),
            next.filter(item => before.has(item.id)).map(item => item.id));
        const order = reordered ? [...next, ...target] : [...target, ...next];
        return [...new Set(order.map(item => item.id))].filter(id => result.has(id)).map(id => result.get(id));
    }
    if (isPlainObject(next) && isPlainObject(target)) {
        const result = { ...target };
        const before = isPlainObject(previous) ? previous : {};
        for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
            if (!Object.prototype.hasOwnProperty.call(next, key)) {delete result[key];}
            else if (!isEqual(before[key], next[key])) {
                result[key] = mergeSettingsChanges(before[key], next[key], target[key], mergeLists);
            }
        }
        return result;
    }
    return structuredClone(next);
}
