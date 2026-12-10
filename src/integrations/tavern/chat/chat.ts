import { Logger } from '@/core/logger';
import type { STMessage } from '../core/context';
import { getSTContext } from '../core/context';

const MODULE = 'TavernChat';

/** 保存当前聊天的消息元数据；异步等待期间切换聊天时不保存到其他聊天。 */
export async function saveCurrentChat(chatId: string, chat: STMessage[]): Promise<void> {
    const isCurrent = () => {
        const context = getSTContext();
        return context?.chatId === chatId && context.chat === chat;
    };
    if (!isCurrent()) {return;}
    try {
        const context = getSTContext()!;
        if (typeof context.saveChatConditional === 'function') {
            await context.saveChatConditional();
            return;
        }
        // 兼容未在 getContext 暴露保存接口的旧版酒馆，沿用现有动态导入方式。
        const scriptPath = '/script.js';
        const scriptModule = await import(/* @vite-ignore */ scriptPath);
        if (!isCurrent()) {return;}
        if (typeof scriptModule.saveChat !== 'function') {throw new Error('酒馆聊天保存接口不可用');}
        await scriptModule.saveChat();
    } catch (error) {
        Logger.warn(MODULE, '召回回执未保存到酒馆服务器，本浏览器仍保留本地副本', error);
    }
}

/**
 * 隐藏指定范围的消息
 * @param start 起始楼层
 * @param end 结束楼层
 */
export async function hideMessageRange(start: number, end: number, chatId = getSTContext()?.chatId): Promise<void> {
    try {
        if (!chatId || getSTContext()?.chatId !== chatId) {return;}
        const command = `/hide ${start}-${end}`;
        
        // 优先使用官方扩展支持的斜杠指令触发器（高兼容性）
        if (typeof window.TavernHelper?.triggerSlash === 'function') {
            window.TavernHelper.triggerSlash(command);
            Logger.debug(MODULE, `Slash command execution: ${command}`);
        } else {
            // 降级：如果不可用，尝试兼容之前的做法
            Logger.warn(MODULE, 'TavernHelper.triggerSlash is unavailable. Executing fallback hiding.');
            const importPath = '/scripts/chats.js';
            const chatsModule = await import(/* @vite-ignore */ importPath);
            if (getSTContext()?.chatId !== chatId) {return;}
            if (chatsModule && typeof chatsModule.hideChatMessageRange === 'function') {
                await chatsModule.hideChatMessageRange(start, end, false);
            }
        }

        // 统一在执行隐藏后尝试强制保存聊天状态，避免刷新后隐藏失效（SillyTavern 的常见坑）
        setTimeout(async () => {
            try {
                if (getSTContext()?.chatId !== chatId) {return;}
                const scriptPath = '/script.js';
                const scriptModule = await import(/* @vite-ignore */ scriptPath);
                if (getSTContext()?.chatId !== chatId) {return;}
                if (scriptModule && typeof scriptModule.saveChat === 'function') {
                    await scriptModule.saveChat();
                    Logger.debug(MODULE, `Chat explicitly saved after hiding range: ${start}-${end}`);
                }
            } catch (error) {
                Logger.warn(MODULE, 'Failed to explicitly save chat after hiding.', error);
            }
        }, 800);

    } catch (error) {
        Logger.error(MODULE, 'Failed to hide messages:', error);
    }
}

/**
 * 注入一条消息到聊天记录
 * @param role 角色 ('user' | 'char')
 * @param content 消息内容
 * @param name 发送者名称 (可选，默认使用当前角色或用户名)
 */
export async function injectMessage(role: 'user' | 'char', content: string, name?: string): Promise<void> {
    try {
        const ctx = getSTContext();
        if (!ctx) {throw new Error('ST Context unavailable');}

        const senderName = name || (role === 'user' ? ctx.name1 : ctx.name2);

        // 动态导入 chats.js 中的核心函数
        const chatsPath = '/scripts/chats.js';
        const scriptPath = '/script.js';

        // 1. 获取必要的模块
        const chatsModule = await import(/* @vite-ignore */ chatsPath);
        const scriptModule = await import(/* @vite-ignore */ scriptPath);

        if (!ctx.chat) {throw new Error('Chat array unavailable');}

        const newMessage: STMessage = {
            name: senderName,
            is_user: role === 'user',
            is_system: false,
            send_date: Date.now(),
            mes: content,
            force_avatar: role === 'char' ? scriptModule.characters[ctx.characterId]?.avatar : undefined
        };

        // 3. 推入聊天记录
        ctx.chat.push(newMessage);

        // 4. 保存并刷新
        if (scriptModule.saveChat) {
            await scriptModule.saveChat();
        }

        // 5. 刷新界面
        if (scriptModule.reloadCurrentChat) {
            await scriptModule.reloadCurrentChat();
        }

        Logger.info(MODULE, '已注入消息', { length: content.length, role });
    } catch (error) {
        Logger.error(MODULE, 'Failed to inject message:', error);
        throw error;
    }
}
