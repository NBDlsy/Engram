import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';
import type { ChatDataDump } from './db';
import { importStoredChatData } from './db';
import { EntityType } from './types/graph';
import { needsLegacyConfirmation } from './sync/SyncFile';

const vector = z.array(z.number());
const eventSchema = z.looseObject({
    id: z.string().min(1), summary: z.string(), timestamp: z.number(),
    level: z.number().int().nonnegative().default(0), significance_score: z.number().default(0.5),
    is_archived: z.boolean().default(false), is_embedded: z.boolean().default(false),
    is_locked: z.boolean().optional(), embedding: vector.optional(),
    source_range: z.looseObject({ start_index: z.number().int(), end_index: z.number().int() }),
    structured_kv: z.looseObject({
        event: z.string().default(''), time_anchor: z.string().default(''),
        role: z.array(z.string()).default([]), logic: z.array(z.string()).default([]),
        location: z.union([z.array(z.string()), z.string().transform(value => value ? [value] : [])]).default([]),
        causality: z.string().default(''),
    }),
});
const entitySchema = z.looseObject({
    id: z.string().min(1), name: z.string().min(1),
    type: z.enum(EntityType).default(EntityType.Unknown),
    aliases: z.array(z.string()).default([]), description: z.string().default(''),
    profile: z.record(z.string(), z.unknown()).default({}), last_updated_at: z.number().default(0),
    embedding: vector.optional(), is_embedded: z.boolean().optional(),
    is_archived: z.boolean().optional(), is_locked: z.boolean().optional(),
});
const dumpSchema = z.looseObject({
    events: z.array(eventSchema), entities: z.array(entitySchema),
    meta: z.record(z.string(), z.unknown()).default({}),
});

export interface PreparedDatabaseImport {
    fileName: string;
    sourceChatId: string;
    data: ChatDataDump;
}

export interface DatabaseImportError {
    fileName: string;
    message: string;
}

function parseDatabaseJson(text: string, fileName: string): PreparedDatabaseImport {
    const parsed = dumpSchema.safeParse(JSON.parse(text.replace(/^\uFEFF/, '')));
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`数据库格式无效：${issue.path.join('.')} ${issue.message}`);
    }
    const data = parsed.data as ChatDataDump;
    for (const [label, rows] of [['事件', data.events], ['实体', data.entities]] as const) {
        if (new Set(rows.map(row => row.id)).size !== rows.length) {throw new Error(`${label}存在重复 ID`);}
    }
    const meta = data.meta;
    if (meta.chatId !== undefined && typeof meta.chatId !== 'string') {throw new Error('meta.chatId 必须为字符串');}
    if (meta.scope_state !== undefined && (!meta.scope_state || typeof meta.scope_state !== 'object' || Array.isArray(meta.scope_state))) {
        throw new Error('scope_state 必须为对象');
    }
    if (meta.scope_state?.chatId !== undefined && typeof meta.scope_state.chatId !== 'string') {throw new Error('scope_state.chatId 必须为字符串');}
    const sourceChatId = meta.chatId || meta.scope_state?.chatId || fileName.split(/[\\/]/).at(-1)!.replace(/\.json$/i, '');
    needsLegacyConfirmation(sourceChatId, meta, true);
    return { data, fileName, sourceChatId };
}

export async function prepareDatabaseImports(files: File[]): Promise<{
    entries: PreparedDatabaseImport[];
    errors: DatabaseImportError[];
}> {
    const entries: PreparedDatabaseImport[] = [];
    const errors: DatabaseImportError[] = [];
    const parse = (text: string, fileName: string) => {
        try {entries.push(parseDatabaseJson(text, fileName));}
        catch (error) {errors.push({ fileName, message: String(error) });}
    };
    for (const file of files) {
        try {
            if (/\.json$/i.test(file.name)) {
                parse(await file.text(), file.name);
            } else if (/\.zip$/i.test(file.name)) {
                const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
                    filter: entry => /\.json$/i.test(entry.name),
                });
                if (Object.keys(archive).length === 0) {throw new Error('ZIP 中没有 JSON 数据库文件');}
                for (const [name, bytes] of Object.entries(archive)) {parse(strFromU8(bytes), `${file.name}/${name}`);}
            } else {
                throw new Error('请选择 JSON 或 ZIP 文件');
            }
        } catch (error) {errors.push({ fileName: file.name, message: String(error) });}
    }
    return { entries, errors };
}

export async function importPreparedDatabases(
    entries: PreparedDatabaseImport[],
    onProgress?: (completed: number, total: number) => void,
): Promise<{ imported: { fileName: string; chatId: string }[]; errors: DatabaseImportError[] }> {
    const imported: { fileName: string; chatId: string }[] = [];
    const errors: DatabaseImportError[] = [];
    for (const [index, entry] of entries.entries()) {
        try {
            const chatId = await importStoredChatData(entry.data, entry.sourceChatId);
            imported.push({ fileName: entry.fileName, chatId });
        } catch (error) {errors.push({ fileName: entry.fileName, message: String(error) });}
        onProgress?.(index + 1, entries.length);
    }
    return { imported, errors };
}
