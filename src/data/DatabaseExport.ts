import { strToU8, Zip, ZipPassThrough } from 'fflate';
import { exportStoredChatData } from './db';
import { getSyncFileName } from './sync/SyncFile';

export interface DatabaseExportFile {
    blob: Blob;
    fileName: string;
}

function getExportFileName(chatId: string): string {
    const label = Array.from(chatId).slice(0, 40)
        .map(character => character.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(character) ? '_' : character)
        .join('') || 'chat';
    // 保留可读聊天名；复用同步文件的哈希，避免中文、特殊字符及大小写名称碰撞。
    return getSyncFileName(chatId).replace('Engram_sync2_', () => `Engram_${label}_`);
}

export async function createDatabaseJsonExport(chatId: string): Promise<DatabaseExportFile> {
    const data = await exportStoredChatData(chatId);
    return {
        blob: new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' }),
        fileName: getExportFileName(chatId),
    };
}

export async function createDatabasesZipExport(
    chatIds: string[],
    onProgress?: (completed: number, total: number) => void,
): Promise<DatabaseExportFile> {
    const ids = [...new Set(chatIds)];
    if (ids.length === 0) {throw new Error('请先选择要导出的数据库');}

    const parts: BlobPart[] = [];
    const zip = new Zip((error, data) => {
        if (error) {throw error;}
        parts.push(data.slice());
    });
    try {
        // 逐库读取并写入 ZIP，不同时保留所有数据库的对象快照。
        // 使用 ZIP 的存储模式，避免在主线程压缩大批向量数据。
        for (const [index, chatId] of ids.entries()) {
            const data = await exportStoredChatData(chatId);
            const entry = new ZipPassThrough(getExportFileName(chatId));
            zip.add(entry);
            entry.push(strToU8(JSON.stringify(data, null, 2)), true);
            onProgress?.(index + 1, ids.length);
        }
        zip.end();
        return {
            blob: new Blob(parts, { type: 'application/zip' }),
            fileName: `Engram_databases_${new Date().toISOString().replaceAll(/[:.]/g, '-')}.zip`,
        };
    } catch (error) {
        zip.terminate();
        throw error;
    }
}
