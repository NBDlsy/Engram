import React from 'react';
import { Upload } from 'lucide-react';
import type { DatabaseImportError, PreparedDatabaseImport } from '@/data/DatabaseImport';
import { SimpleModal } from '@/ui/components/feedback/SimpleModal';

interface DatabaseImportModalProps {
    entries: PreparedDatabaseImport[];
    errors: DatabaseImportError[];
    selected: Set<number>;
    existingChatIds: string[];
    loading: boolean;
    progress: string | null;
    onSelect: (index: number, checked: boolean) => void;
    onSelectAll: (checked: boolean) => void;
    onClose: () => void;
    onImport: () => void;
}

export const DatabaseImportModal: React.FC<DatabaseImportModalProps> = (props) => (
    <SimpleModal
        isOpen
        onClose={() => {if (!props.loading) {props.onClose();}}}
        title="导入数据库文件"
        icon={<Upload size={16} />}
        maxWidth="max-w-xl"
        footer={
            <div className="flex flex-wrap items-center justify-end gap-3">
                {props.loading && <span className="text-xs text-muted-foreground" role="status">{props.progress}</span>}
                <button onClick={props.onClose} disabled={props.loading} className="px-3 py-1.5 text-xs rounded hover:bg-muted disabled:opacity-50">取消</button>
                <button onClick={props.onImport} disabled={props.loading || props.selected.size === 0} aria-label="确认导入数据库"
                    className="px-3 py-1.5 text-xs rounded bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50">
                    导入选中（{props.selected.size}）
                </button>
            </div>
        }
    >
        <div className="p-4 space-y-4">
            <p className="text-xs text-muted-foreground leading-relaxed">
                按备份中的聊天标识恢复为本地数据库；已有同名库时另存为副本。导入后可在「记忆编辑 → 合并导入」中选择该库并入当前聊天。
            </p>
            <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" aria-label="全选导入数据库" disabled={props.loading || props.entries.length === 0}
                    checked={props.entries.length > 0 && props.selected.size === props.entries.length}
                    onChange={event => props.onSelectAll(event.target.checked)} />
                可导入 {props.entries.length} 个库，校验失败 {props.errors.length} 项
            </label>
            {props.entries.map((entry, index) => (
                <label key={index} className="flex items-start gap-2 p-3 border border-border rounded">
                    <input type="checkbox" className="mt-1 shrink-0" disabled={props.loading} checked={props.selected.has(index)}
                        aria-label={`选择导入数据库 ${index + 1}`} onChange={event => props.onSelect(index, event.target.checked)} />
                    <div className="min-w-0 text-xs space-y-1">
                        <div className="font-medium break-all">{entry.sourceChatId}</div>
                        <div className="text-muted-foreground break-all">{entry.fileName}</div>
                        <div className="text-muted-foreground">事件 {entry.data.events.length} 条，实体 {entry.data.entities.length} 条</div>
                        {props.existingChatIds.includes(entry.sourceChatId) && <div className="text-primary">已有同名库，将另存副本</div>}
                    </div>
                </label>
            ))}
            {props.errors.map((error, index) => (
                <div key={index} className="text-xs text-destructive break-all" role="alert">{error.fileName}：{error.message}</div>
            ))}
        </div>
    </SimpleModal>
);
