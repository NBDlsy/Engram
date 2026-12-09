import React, { useEffect, useRef, useState } from 'react';
import { Database, Download, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { DatabaseStats } from '@/data/db';
import { listAllChatIds, getDatabaseStats, deleteDatabase } from '@/data/db';
import { getCurrentChatId } from '@/integrations/tavern';
import { createDatabaseJsonExport, createDatabasesZipExport } from '@/data/DatabaseExport';
import { notificationService } from '@/ui/services/NotificationService';
import { importPreparedDatabases, prepareDatabaseImports } from '@/data/DatabaseImport';
import type { DatabaseImportError, PreparedDatabaseImport } from '@/data/DatabaseImport';
import { DatabaseImportModal } from './DatabaseImportModal';

export const GlobalDatabaseList: React.FC = () => {
    const [dbs, setDbs] = useState<DatabaseStats[]>([]);
    const [loading, setLoading] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [operationProgress, setOperationProgress] = useState<string | null>(null);
    const [importPreview, setImportPreview] = useState<{ entries: PreparedDatabaseImport[]; errors: DatabaseImportError[] } | null>(null);
    const [selectedImports, setSelectedImports] = useState<Set<number>>(new Set());
    const [importFeedback, setImportFeedback] = useState<{ count: number; errors: DatabaseImportError[] } | null>(null);
    const singleImportRef = useRef<HTMLInputElement>(null);
    const batchImportRef = useRef<HTMLInputElement>(null);
    const currentChatId = getCurrentChatId();

    const fetchDatabases = async () => {
        setLoading(true);
        try {
            const chatIds = await listAllChatIds();
            const statsPromises = chatIds.map(id => getDatabaseStats(id));
            const stats = await Promise.all(statsPromises);
            
            // 按照更新时间排序 (最近更新的在前面)
            stats.sort((a, b) => b.lastUpdateTime - a.lastUpdateTime);
            setDbs(stats);
            setSelectedIds(previous => new Set([...previous].filter(id => chatIds.includes(id))));
        } catch (error) {
            console.error('Failed to fetch databases', error);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchDatabases();
    }, []);

    const handleSelect = (chatId: string, checked: boolean) => {
        setSelectedIds(previous => {
            const next = new Set(previous);
            if (checked) {next.add(chatId);} else {next.delete(chatId);}
            return next;
        });
    };

    const handleExport = async (chatIds: string[], batch: boolean) => {
        if (chatIds.length === 0 || loading) {return;}
        setLoading(true);
        setOperationProgress(`正在导出 0/${chatIds.length}`);
        try {
            const file = batch
                ? await createDatabasesZipExport(chatIds, (completed, total) => setOperationProgress(`正在导出 ${completed}/${total}`))
                : await createDatabaseJsonExport(chatIds[0]);
            const url = URL.createObjectURL(file.blob);
            const link = document.createElement('a');
            try {
                link.href = url;
                link.download = file.fileName;
                document.body.append(link);
                link.click();
            } finally {
                link.remove();
                // 下载请求异步处理，给浏览器时间读取 Blob 后再释放 URL。
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
            }
            notificationService.success(`已生成 ${chatIds.length} 个数据库的${batch ? ' ZIP 文件' : ' JSON 文件'}，请查看浏览器下载`, '数据库导出');
        } catch (error) {
            notificationService.error(`导出失败：${String(error)}。请刷新数据库列表后重试。`, '数据库导出');
        } finally {
            setLoading(false);
            setOperationProgress(null);
        }
    };

    const handleImportFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (loading || files.length === 0) {return;}
        setLoading(true);
        setOperationProgress('正在读取导入文件...');
        setImportFeedback(null);
        try {
            const preview = await prepareDatabaseImports(files);
            setImportPreview(preview);
            setSelectedImports(new Set(preview.entries.map((_, index) => index)));
        } catch (error) {
            notificationService.error(`读取导入文件失败：${String(error)}`, '数据库导入');
        } finally {
            setLoading(false);
            setOperationProgress(null);
        }
    };

    const handleImportExecute = async () => {
        if (loading || !importPreview || selectedImports.size === 0) {return;}
        const selected = importPreview.entries.filter((_, index) => selectedImports.has(index));
        setLoading(true);
        setOperationProgress(`正在导入 0/${selected.length}`);
        try {
            const result = await importPreparedDatabases(selected, (completed, total) => setOperationProgress(`正在导入 ${completed}/${total}`));
            const errors = [...importPreview.errors, ...result.errors];
            setImportFeedback({ count: result.imported.length, errors });
            setImportPreview(null);
            if (result.imported.length > 0) {notificationService.success(`已导入 ${result.imported.length} 个数据库，可在合并导入中选择`, '数据库导入');}
            if (errors.length > 0) {notificationService.warning(`${errors.length} 项未导入，请查看错误详情`, '数据库导入');}
            await fetchDatabases();
        } catch (error) {
            notificationService.error(`导入失败：${String(error)}`, '数据库导入');
        } finally {
            setLoading(false);
            setOperationProgress(null);
        }
    };

    const handleDelete = async (chatId: string) => {
        if (chatId === currentChatId) {
            alert('不能在此处直接删除当前正在使用的聊天数据库！请通过上方【手动维护】进行删除。');
            return;
        }

        if (confirm(`确定要删除聊天 ${chatId} 的数据库吗？\n警告：此操作不可逆！`)) {
            try {
                setLoading(true);
                await deleteDatabase(chatId);
                await fetchDatabases();
            } catch (error) {
                alert(`删除失败: ${error}`);
                setLoading(false);
            }
        }
    };

    const handleDeleteAll = async () => {
        if (confirm('⚠️ 危险操作确认 ⚠️\n您确定要删除【所有】不处于活动状态的聊天数据库吗？这将会清空本地所有记忆！')) {
            if (confirm('再次确认：这相当于清空 Engram 的整个本地知识库！(当前打开的聊天不会被删除)')) {
                try {
                    setLoading(true);
                    for (const db of dbs) {
                        if (db.chatId !== currentChatId) {
                            await deleteDatabase(db.chatId);
                        }
                    }
                    alert('清理完成！');
                    await fetchDatabases();
                } catch (error) {
                    alert(`清理出错: ${error}`);
                    setLoading(false);
                }
            }
        }
    };

    const formatTime = (ts: number) => {
        if (!ts) {return '未知';}
        return new Date(ts).toLocaleString();
    };

    return (
        <div className="min-w-0 bg-muted/30 border border-border rounded-lg p-4 space-y-4 [overflow-wrap:anywhere]">
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="p-2 rounded-lg bg-primary/10 text-primary flex-shrink-0">
                        <Database size={20} />
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex flex-col gap-1">
                            <h4 className="font-medium text-heading">全局数据库管理</h4>
                            {loading && <span className="text-xs text-primary animate-pulse" role="status">{operationProgress || '处理中...'}</span>}
                        </div>
                        <p className="text-sm text-meta line-clamp-2">
                            查看、导入、导出和清理本地所有聊天的记忆数据库
                        </p>
                    </div>
                </div>
                
                <div className="flex flex-wrap gap-2">
                    <button 
                        onClick={fetchDatabases}
                        disabled={loading}
                        className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors disabled:opacity-50"
                        title="刷新列表"
                    >
                        <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
                    </button>
                    <button 
                        onClick={handleDeleteAll}
                        disabled={loading || dbs.length === 0 || (dbs.length === 1 && dbs[0].chatId === currentChatId)}
                        className="px-3 py-1.5 text-xs font-medium rounded-md bg-background border border-border hover:bg-red-500/10 text-red-500 transition-colors disabled:opacity-50"
                    >
                        清理全部多余库
                    </button>
                </div>
            </div>

            <div className="sm:pl-14 space-y-3">
                <input ref={singleImportRef} type="file" accept=".json,application/json" hidden aria-label="单库 JSON 导入文件" onChange={handleImportFiles} />
                <input ref={batchImportRef} type="file" accept=".json,.zip,application/json,application/zip" multiple hidden aria-label="批量数据库导入文件" onChange={handleImportFiles} />
                <div className="flex flex-wrap items-center gap-2">
                    <button onClick={() => singleImportRef.current?.click()} disabled={loading} aria-label="导入单库 JSON"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-background border border-border hover:bg-muted transition-colors disabled:opacity-50">
                        <Upload size={14} />导入 JSON
                    </button>
                    <button onClick={() => batchImportRef.current?.click()} disabled={loading} aria-label="批量导入数据库"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-background border border-border hover:bg-muted transition-colors disabled:opacity-50">
                        <Upload size={14} />批量导入
                    </button>
                </div>
                <p className="text-xs text-muted-foreground">支持单个或多个 JSON，也可导入批量导出的 ZIP。同名库另存副本。</p>
                {importFeedback && (
                    <div className="text-xs space-y-1" role="status">
                        <div>已导入 {importFeedback.count} 个数据库，失败 {importFeedback.errors.length} 项</div>
                        {importFeedback.errors.map((error, index) => <div key={index} className="text-destructive break-all">{error.fileName}：{error.message}</div>)}
                    </div>
                )}
                <p className="text-xs text-muted-foreground">
                    单库导出为 JSON；勾选多个库后可批量导出 ZIP，内含每个库的独立 JSON 文件（含向量数据）。
                </p>
                <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <input
                            type="checkbox"
                            checked={dbs.length > 0 && selectedIds.size === dbs.length}
                            disabled={loading || dbs.length === 0}
                            onChange={event => setSelectedIds(event.target.checked ? new Set(dbs.map(db => db.chatId)) : new Set())}
                            aria-label="全选数据库"
                        />
                        全选（已选 {selectedIds.size}/{dbs.length}）
                    </label>
                    <button
                        onClick={() => handleExport(dbs.filter(db => selectedIds.has(db.chatId)).map(db => db.chatId), true)}
                        aria-label="批量导出选中数据库"
                        disabled={loading || selectedIds.size === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-background border border-border hover:bg-muted transition-colors disabled:opacity-50"
                    >
                        <Download size={14} />
                        导出选中（{selectedIds.size}）
                    </button>
                </div>
                {dbs.length === 0 && !loading ? (
                    <div className="text-sm text-muted-foreground/60 py-2">暂无本地数据库</div>
                ) : (
                    <div className="space-y-2 max-h-60 overflow-y-auto custom-scrollbar pr-2">
                        {dbs.map((db) => {
                            const isCurrent = db.chatId === currentChatId;
                            return (
                                <div key={db.chatId} className={`grid grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 p-2 rounded border ${isCurrent ? 'bg-primary/5 border-primary/20' : 'bg-background border-border'} text-sm`}>
                                    <input
                                        type="checkbox"
                                        checked={selectedIds.has(db.chatId)}
                                        disabled={loading}
                                        onChange={event => handleSelect(db.chatId, event.target.checked)}
                                        aria-label={`选择数据库 ${db.chatId}`}
                                        className="mt-1 shrink-0"
                                    />
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                            <span title={db.chatId} className={`min-w-0 max-w-full line-clamp-2 font-medium break-all ${isCurrent ? 'text-primary' : 'text-foreground'}`}>
                                                {db.chatId}
                                            </span>
                                            {isCurrent && <span className="shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-primary/20 text-primary">当前活动</span>}
                                        </div>
                                        <div className="text-xs text-muted-foreground mt-0.5">
                                            修改时间: {formatTime(db.lastUpdateTime)}
                                        </div>
                                    </div>
                                    <div className="col-start-2 sm:col-auto flex flex-wrap items-center justify-end gap-1 min-w-0">
                                        <button
                                            onClick={() => handleExport([db.chatId], false)}
                                            disabled={loading}
                                            className="inline-flex items-center gap-1 p-1.5 rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-50 shrink-0"
                                            title="导出此库为 JSON"
                                            aria-label={`导出数据库 ${db.chatId}`}
                                        >
                                            <Download size={16} />
                                            <span className="text-xs">导出</span>
                                        </button>
                                        <button
                                            onClick={() => handleDelete(db.chatId)}
                                            disabled={isCurrent || loading}
                                            className={`p-1.5 rounded transition-colors ${
                                                isCurrent
                                                ? 'text-muted-foreground/30 cursor-not-allowed'
                                                : 'text-muted-foreground hover:bg-red-500/10 hover:text-red-500'
                                            }`}
                                            title={isCurrent ? "无法在此删除当前活动的库" : "删除此库"}
                                        >
                                            <Trash2 size={16} />
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
            {importPreview && (
                <DatabaseImportModal entries={importPreview.entries} errors={importPreview.errors} selected={selectedImports}
                    existingChatIds={dbs.map(db => db.chatId)} loading={loading} progress={operationProgress}
                    onClose={() => setImportPreview(null)} onImport={handleImportExecute}
                    onSelectAll={checked => setSelectedImports(checked ? new Set(importPreview.entries.map((_, index) => index)) : new Set())}
                    onSelect={(index, checked) => setSelectedImports(previous => {
                        const next = new Set(previous);
                        if (checked) {next.add(index);} else {next.delete(index);}
                        return next;
                    })} />
            )}
        </div>
    );
};
