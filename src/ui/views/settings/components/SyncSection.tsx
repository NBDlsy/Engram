import React, { useEffect, useState } from 'react';
import type { ChatSyncStatus } from '@/data/sync/SyncService';
import { useConfigStore } from "@/state/configStore";
import { Switch } from "@/ui/components/core/Switch";
import { LogModule, Logger } from "@/core/logger";

export const SyncSection: React.FC = () => {
    const { syncConfig, updateConfig } = useConfigStore();
    const [syncStatus, setSyncStatus] = useState<'idle' | 'check' | 'syncing' | 'success' | 'error'>('idle');
    const [syncMessage, setSyncMessage] = useState<string>('');
    const [lastSyncTime, setLastSyncTime] = useState<number>(0);
    const [chatStatus, setChatStatus] = useState<ChatSyncStatus | null>(null);

    useEffect(() => {
        let disposed = false;
        let timer: ReturnType<typeof setTimeout>;
        const refresh = async () => {
            try {
                const { getSTContext } = await import('@/integrations/tavern');
                const chatId = getSTContext()?.chatId;
                const { syncService } = await import('@/data/sync/SyncService');
                const status = chatId ? await syncService.getChatSyncStatus(chatId) : null;
                if (!disposed) {
                    setChatStatus(status);
                    setLastSyncTime(status?.lastSyncedAt || 0);
                }
            } catch (error) {
                Logger.debug(LogModule.DATA_SYNC, '读取同步状态失败', error);
            } finally {
                if (!disposed) {timer = setTimeout(refresh, 2000);}
            }
        };
        void refresh();
        return () => {disposed = true; clearTimeout(timer);};
    }, []);

    const handleConfigChange = (key: 'enabled' | 'autoSync') => (checked: boolean) => {
        updateConfig('syncConfig', previous => ({ ...previous, [key]: checked }));
    };

    const handleManualSync = async () => {
        try {
            setSyncStatus('check');
            setSyncMessage('检查中...');

            const { getSTContext } = await import('@/integrations/tavern');
            const context = getSTContext();
            if (!context?.chatId) {
                alert('请先打开一个聊天以进行同步测试');
                setSyncStatus('idle');
                setSyncMessage('');
                return;
            }

            const {chatId} = context;
            setSyncStatus('syncing');
            setSyncMessage('同步中...');

            const { syncService } = await import('@/data/sync/SyncService');

            // 使用 autoSync 智能同步
            const result = await syncService.autoSync(chatId);

            switch (result) {
                case 'downloaded': {
                    setSyncStatus('success');
                    setSyncMessage('已从服务端恢复');
                    break;
                }
                case 'uploaded': {
                    setSyncStatus('success');
                    setSyncMessage('已上传至服务端');
                    break;
                }
                case 'synced': {
                    setSyncStatus('success');
                    setSyncMessage('无需同步');
                    break;
                }
                case 'ignored': {
                    setSyncStatus('idle');
                    setSyncMessage('服务端无数据');
                    break;
                }
                case 'legacy_unverified': {
                    setSyncStatus('idle');
                    setSyncMessage('旧备份缺少聊天标识，请点击强制下载核对后恢复');
                    break;
                }
                case 'conflict': {
                    setSyncStatus('error');
                    setSyncMessage('存在同步冲突，已保留数据，请核对后选择上传或下载');
                    break;
                }
                case 'error':
                default: {
                    setSyncStatus('error');
                    setSyncMessage('同步失败');
                    break;
                }
            }

            if (result !== 'error' && result !== 'legacy_unverified' && result !== 'conflict') {
                setTimeout(() => {
                    setSyncStatus('idle');
                    setSyncMessage('');
                }, 3000);
            }
        } catch (error) {
            console.error(error);
            setSyncStatus('error');
            setSyncMessage('发生异常');
        }
    };

    return (
        <div className="min-w-0 bg-muted/30 border border-border rounded-lg p-4 mt-4 [overflow-wrap:anywhere]">
            <div className="flex items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="p-2 rounded-lg bg-primary/10 text-primary flex-shrink-0">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                            <path d="M3 3v5h5" />
                            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                            <path d="M16 16h5v5" />
                        </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex flex-col gap-1">
                            <h4 className="font-medium text-heading">多端数据同步 (Beta)</h4>
                            {syncStatus !== 'idle' && (
                                <span className={`text-xs ${syncStatus === 'error' ? 'text-red-500' :
                                    (syncStatus === 'success' ? 'text-green-500' : 'text-blue-500 animate-pulse')
                                    }`}>
                                    {syncMessage}
                                </span>
                            )}
                        </div>
                        <p className="text-sm text-muted-foreground line-clamp-2">
                            利用酒馆文件读写接口存储与同步
                        </p>
                    </div>
                </div>
                <Switch
                    checked={syncConfig?.enabled ?? false}
                    onChange={handleConfigChange('enabled')}
                    className="shrink-0"
                />
            </div>

            {syncConfig?.enabled && (
                <div className="min-w-0 sm:pl-14 space-y-3 border-t border-border pt-3">
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                            <span className="text-sm text-muted-foreground">自动同步</span>
                            <p className="text-xs text-muted-foreground/60">合并间隔内的修改，无变动时不上传</p>
                        </div>
                        <Switch
                            checked={syncConfig.autoSync ?? true}
                            onChange={handleConfigChange('autoSync')}
                            className="shrink-0 scale-90"
                        />
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <label htmlFor="engram-sync-interval" className="text-sm text-muted-foreground">自动上传间隔</label>
                        <select
                            id="engram-sync-interval"
                            value={syncConfig.uploadInterval ?? 60}
                            disabled={!syncConfig.autoSync}
                            onChange={event => updateConfig('syncConfig', previous => ({ ...previous, uploadInterval: Number(event.target.value) }))}
                            className="w-full min-w-0 max-w-full sm:w-auto px-2 py-2 text-xs rounded-md bg-background border border-border disabled:opacity-50"
                        >
                            <option value={30}>30 秒</option>
                            <option value={60}>1 分钟（推荐）</option>
                            <option value={300}>5 分钟</option>
                        </select>
                    </div>

                    <p className="text-xs text-muted-foreground/60" role="status" aria-label="当前聊天同步状态">
                        {chatStatus?.uploading ? '正在上传' : chatStatus?.failed ? '上传未完成，修改已保存在本地；自动同步开启后将重试' :
                            chatStatus?.pending ? '本地有修改待同步，可点击立即同步' : chatStatus?.lastSyncedAt ? '当前修改已同步' : '暂无同步记录'}
                    </p>

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <div className="min-w-0 flex-1">
                            <span className="text-sm text-muted-foreground">上次同步</span>
                            <p className="text-xs text-muted-foreground/60">
                                {lastSyncTime > 0 ? new Date(lastSyncTime).toLocaleString() : '暂无记录'}
                            </p>
                        </div>
                        <button
                            onClick={handleManualSync}
                            disabled={syncStatus === 'check' || syncStatus === 'syncing'}
                            className="min-w-0 min-h-9 sm:shrink-0 whitespace-normal px-3 py-2 text-xs font-medium rounded-md bg-background border border-border hover:bg-muted transition-colors disabled:opacity-50"
                        >
                            立即同步
                        </button>
                    </div>

                    <ul className="mt-2 text-xs text-muted-foreground/60 p-2 bg-background/50 rounded list-disc list-inside">
                        <li>同步数据保存在酒馆用户文件目录，每个聊天使用独立文件</li>
                        <li>立即同步会上传本地更新或恢复服务端更新</li>
                        <li>同时修改多台设备的数据会提示冲突，请核对后选择恢复方式</li>
                        <li>请定期备份重要数据</li>
                    </ul>
                </div>
            )}
            
            {/* 强制操作区 - 仅用于调试或手动恢复 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3 pt-3 border-t border-border/50">
                <button
                    disabled={syncStatus === 'check' || syncStatus === 'syncing'}
                    onClick={async () => {
                        try {
                            setSyncStatus('syncing');
                            setSyncMessage('强制上传中...');
                            const { getSTContext } = await import('@/integrations/tavern');
                            const chatId = getSTContext()?.chatId;
                            if (!chatId) {throw new Error('未连接到聊天');}

                            const { syncService } = await import('@/data/sync/SyncService');
                            const success = await syncService.upload(chatId);

                            if (success) {
                                setSyncStatus('success');
                                setSyncMessage('上传成功');
                                setLastSyncTime(Date.now());
                            } else {
                                throw new Error('上传失败');
                            }
                        } catch (error) {
                            Logger.error(LogModule.DATA_SYNC, 'Manual upload failed', error);
                            setSyncStatus('error');
                            setSyncMessage('上传错误: ' + String(error));
                        }
                    }}
                    className="min-w-0 min-h-9 whitespace-normal px-2 py-2 text-xs font-medium rounded bg-background border border-border hover:bg-blue-500/10 text-muted-foreground hover:text-blue-500 transition-colors"
                >
                    强制上传 (覆盖服务端)
                </button>
                <button
                    disabled={syncStatus === 'check' || syncStatus === 'syncing'}
                    onClick={async () => {
                        try {
                            setSyncStatus('syncing');
                            setSyncMessage('强制下载中...');
                            const { getSTContext } = await import('@/integrations/tavern');
                            const chatId = getSTContext()?.chatId;
                            if (!chatId) {throw new Error('未连接到聊天');}

                            const { syncService } = await import('@/data/sync/SyncService');
                            const result = await syncService.download(chatId, preview => window.confirm(
                                `发现旧版备份，但无法确认它属于当前聊天。\n\n文件：${preview.fileName}\n事件：${preview.eventCount}，实体：${preview.entityCount}\n内容预览：\n${preview.summaryPreview || '（无事件摘要）'}\n\n确认这是「${chatId}」的备份并覆盖本地记忆吗？`
                            ));

                            if (result === 'cancelled') {
                                setSyncStatus('idle');
                                setSyncMessage('已取消恢复');
                                return;
                            }
                            if (result === 'conflict') {
                                setSyncStatus('error');
                                setSyncMessage('下载期间本地记忆已更新，已保留本地数据');
                                return;
                            }

                            if (result === 'success') {
                                setSyncStatus('success');
                                setSyncMessage('下载并导入成功');
                                setLastSyncTime(Date.now());
                            } else {
                                throw new Error(result === 'no_data' ? '服务端无数据' : '下载失败');
                            }
                        } catch (error) {
                            Logger.error(LogModule.DATA_SYNC, 'Manual download failed', error);
                            setSyncStatus('error');
                            setSyncMessage('下载错误: ' + String(error));
                        }
                    }}
                    className="min-w-0 min-h-9 whitespace-normal px-2 py-2 text-xs font-medium rounded bg-background border border-border hover:bg-orange-500/10 text-muted-foreground hover:text-orange-500 transition-colors"
                >
                    强制下载 (覆盖本地)
                </button>
            </div>
        </div>
    );
};
