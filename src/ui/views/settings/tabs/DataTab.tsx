import React, { useEffect, useState } from 'react';
import { getSyncWarningThresholdMB } from '@/config/settings';
import { useConfigStore } from "@/state/configStore";
import { Switch } from "@/ui/components/core/Switch";
import { useMemoryStore } from "@/state/memoryStore";
import { getCurrentChatId } from "@/integrations/tavern";
import { RefreshCw, Trash2 } from 'lucide-react';
import { LogModule, Logger } from "@/core/logger";

// V1.4.6 Extracted imported components
import { SyncSection } from '../components/SyncSection';
import { GlobalDatabaseList } from '../components/GlobalDatabaseList';


export const DataTab: React.FC = () => {
    const memoryStore = useMemoryStore();
    const { linkedDeletion, syncConfig, updateConfig } = useConfigStore();
    const [, forceUpdate] = useState({});
    const warningThresholdMB = getSyncWarningThresholdMB(syncConfig?.warningThresholdMB);
    const [warningThresholdInput, setWarningThresholdInput] = useState(String(warningThresholdMB));
    const validWarningThreshold = warningThresholdInput.trim() !== '' &&
        Number.isFinite(Number(warningThresholdInput)) && Number(warningThresholdInput) > 0;

    useEffect(() => {
        setWarningThresholdInput(String(warningThresholdMB));
    }, [warningThresholdMB]);

    const handleLinkedDeletionChange = (key: keyof typeof linkedDeletion) => (checked: boolean) => {
        updateConfig('linkedDeletion', { ...linkedDeletion, [key]: checked } as any);
    };

    const handleReset = async () => {
        const chatId = getCurrentChatId();
        if (!chatId) {
            alert('未连接到聊天');
            return;
        }

        if (confirm('确定要清空当前聊天的 IndexedDB 数据吗？\n警告：这将删除所有记忆、实体和总结！数据库文件保留。')) {
            if (confirm('再次确认：此操作不可逆！')) {
                try {
                    await memoryStore.clearChatDatabase();
                    alert('重置成功');
                    forceUpdate({});
                } catch (error) {
                    alert('重置失败: ' + error);
                }
            }
        }
    };

    const handleDelete = async () => {
        const chatId = getCurrentChatId();
        if (!chatId) {
            alert('未连接到聊天');
            return;
        }

        if (confirm('确定要彻底删除当前聊天的数据库文件吗？\n警告：这将完全移除 Engram 为此聊天存储的所有数据！')) {
            if (confirm('再次确认：这相当于完全卸载此聊天的记忆模块！')) {
                try {
                    await memoryStore.deleteChatDatabase();
                    alert('删除成功');
                    forceUpdate({});
                } catch (error) {
                    alert('删除失败: ' + error);
                }
            }
        }
    };

    return (
        <div className="min-w-0 space-y-8 animate-in fade-in pb-8 [overflow-wrap:anywhere]">
            <section>
                <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wider mb-4">数据管理与维护</h3>

                <div className="bg-muted/30 border border-border rounded-lg p-4 space-y-4">
                    {/* 联动删除 */}
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className="p-2 rounded-lg bg-red-500/10 text-red-500 flex-shrink-0">
                                <Trash2 size={20} />
                            </div>
                            <div className="min-w-0 flex-1">
                                <h4 className="font-medium text-foreground truncate">联动删除</h4>
                                <p className="text-sm text-muted-foreground line-clamp-2">删除角色/聊天时，自动清理记忆库</p>
                            </div>
                        </div>
                        <Switch
                            checked={linkedDeletion?.enabled ?? false}
                            onChange={handleLinkedDeletionChange('enabled')}
                            className="shrink-0"
                        />
                    </div>

                    {(linkedDeletion?.enabled) && (
                        <div className="sm:pl-14 space-y-3 border-t border-border pt-3">
                            <div className="flex items-center justify-between gap-3">
                                <span className="text-sm text-muted-foreground">删除前确认</span>
                                <Switch
                                    checked={linkedDeletion.showConfirmation ?? true}
                                    onChange={handleLinkedDeletionChange('showConfirmation')}
                                    className="shrink-0 scale-90"
                                />
                            </div>
                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                    <span className="text-sm text-muted-foreground block">删除聊天时同步删除 Worldbook</span>
                                    <p className="text-xs text-muted-foreground/60">危险: 多聊天共享 Worldbook 时可能误删</p>
                                </div>
                                <Switch
                                    checked={linkedDeletion.deleteChatWorldbook ?? false}
                                    onChange={handleLinkedDeletionChange('deleteChatWorldbook')}
                                    className="shrink-0 scale-90"
                                />
                            </div>
                        </div>
                    )}
                </div>
                
                {/* 数据库全局管理 */}
                <div className="mt-4">
                    <GlobalDatabaseList />
                </div>

                <div className="bg-muted/30 border border-border rounded-lg p-4 mt-4 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className="p-2 rounded-lg bg-primary/10 text-primary flex-shrink-0">
                                <RefreshCw size={20} />
                            </div>
                            <div className="min-w-0 flex-1">
                                <h4 className="font-medium text-heading truncate">当前聊天维护</h4>
                                <p className="text-sm text-meta line-clamp-2">
                                    手动清空或删除【当前打开库】的数据库及数据
                                </p>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:pl-14 sm:flex sm:flex-wrap">
                        <button
                            onClick={handleReset}
                            className="min-w-0 min-h-9 whitespace-normal px-3 py-2 text-xs font-medium rounded-md bg-background border border-border hover:bg-muted text-yellow-600 transition-colors"
                        >
                            重置当前数据 (保留DB)
                        </button>
                        <button
                            onClick={handleDelete}
                            className="min-w-0 min-h-9 whitespace-normal px-3 py-2 text-xs font-medium rounded-md bg-background border border-border hover:bg-red-500/10 text-red-600 transition-colors"
                        >
                            删除当前库 (删库)
                        </button>
                    </div>
                </div>

                <div className="bg-muted/30 border border-border rounded-lg p-4 mt-4 space-y-3">
                    <h4 className="font-medium text-heading">数据提醒</h4>
                    <p id="engram-sync-warning-description" className="text-sm text-muted-foreground">
                        当前聊天的同步数据超过设定大小时提醒，不影响继续同步。默认 15 MB，修改后自动保存。
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <label htmlFor="engram-sync-warning-threshold" className="text-sm text-muted-foreground">提醒大小（MB）</label>
                        <input
                            id="engram-sync-warning-threshold"
                            type="number"
                            min="0"
                            step="any"
                            value={warningThresholdInput}
                            aria-describedby="engram-sync-warning-description engram-sync-warning-hint"
                            aria-invalid={!validWarningThreshold}
                            onChange={event => {
                                const value = event.target.value;
                                setWarningThresholdInput(value);
                                const threshold = Number(value);
                                if (value.trim() !== '' && Number.isFinite(threshold) && threshold > 0) {
                                    updateConfig('syncConfig', previous => ({ ...previous, warningThresholdMB: threshold }));
                                }
                            }}
                            onBlur={() => setWarningThresholdInput(String(warningThresholdMB))}
                            className="w-full min-w-0 max-w-full sm:w-28 px-3 py-2 text-sm rounded-md bg-background border border-border"
                        />
                    </div>
                    <p id="engram-sync-warning-hint" className={`text-xs ${validWarningThreshold ? 'text-muted-foreground/60' : 'text-red-500'}`}>
                        {validWarningThreshold ? '请输入大于 0 的数值，支持小数；再次打开时自动填入已保存的大小。' : '请输入大于 0 的有效数值；无效输入不会保存。'}
                    </p>
                </div>

                {/* Data Synchronization Section */}
                <SyncSection />
            </section>
        </div>
    );
};
