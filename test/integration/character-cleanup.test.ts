import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as database from '@/data/db';
import { chatManager } from '@/data/ChatManager';
import { syncService } from '@/data/sync/SyncService';
import { CharacterDeleteService } from '@/data/cleanup/CharacterCleanup';
import { WorldInfoService } from '@/integrations/tavern/worldbook';

let sequence = 0;
let ids: string[];
let context: any;
beforeEach(async () => {
    vi.restoreAllMocks();
    ids = [`Alice - ${++sequence}`, `Alice Smith - ${sequence}`, `Alice-old-${sequence}`, `renamed-${sequence}`];
    context = {
        chatId: ids[0], characterId: 0,
        characters: [{ name: 'Alice', avatar: 'alice.png' }],
        extensionSettings: { engram: { linkedDeletion: {
            enabled: true, deleteIndexedDB: true, deleteWorldbook: false, showConfirmation: false,
        } } },
    };
    vi.mocked(window.SillyTavern.getContext).mockReturnValue(context);
    vi.spyOn(WorldInfoService, 'getWorldbookNames').mockResolvedValue([]);
    vi.spyOn(database, 'listAllChatIds').mockResolvedValue(ids);
    vi.spyOn(database, 'deleteDatabase').mockResolvedValue();
    vi.spyOn(syncService, 'purge').mockResolvedValue();
    await chatManager.saveCharacterName();
    await database.getDbForChat(ids[1]).meta.put({ key: 'character_avatar', value: 'alice-smith.png' });
    await database.getDbForChat(ids[3]).meta.put({ key: 'character_avatar', value: 'alice.png' });
});
afterEach(() => vi.restoreAllMocks());

it('按角色标识清理，保留同名前缀、同名不同卡以及归属未知旧库', async () => {
    await (CharacterDeleteService as any).onCharacterDeleted({ id: 0, character: { name: 'Alice', avatar: 'alice.png' } });
    expect(vi.mocked(database.deleteDatabase).mock.calls.map(([id]) => id)).toEqual([ids[0], ids[3]]);
    expect(vi.mocked(syncService.purge).mock.calls.map(([id]) => id)).toEqual([ids[0], ids[3]]);
});

it('缺少稳定角色标识时不按名字猜测并删除', async () => {
    await (CharacterDeleteService as any).onCharacterDeleted({ id: 0, character: { name: 'Alice' } });
    expect(database.deleteDatabase).not.toHaveBeenCalled();
    expect(syncService.purge).not.toHaveBeenCalled();
});

it('保存角色归属时不会将群聊或其他角色已有数据库重新绑定', async () => {
    context.characters[0].avatar = 'other.png';
    await chatManager.saveCharacterName();
    expect((await database.getDbForChat(ids[0]).meta.get('character_avatar'))?.value).toBe('alice.png');
    context.chatId = ids[2];
    context.groupId = 'group';
    await chatManager.saveCharacterName();
    expect(await database.getDbForChat(ids[2]).meta.get('character_avatar')).toBeUndefined();
});
