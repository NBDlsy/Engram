import { getCurrentChatId, getSTContext, type STMessage } from '@/integrations/tavern/core/context';
import { saveCurrentChat } from '@/integrations/tavern/chat/chat';
import { EventBus, TavernEventType } from '@/integrations/tavern/core/events';
import { Logger } from '@/core/logger';
import { SettingsManager } from '@/config/settings';
import { PersistentLogStore } from '@/core/logger/PersistentLogStore';
import { getEventSource } from '@/data/EventIdentity';
import { DEFAULT_RECALL_CONFIG, getDefaultAPISettings } from '@/config/types/defaults';
import { DEFAULT_RECALL_RECEIPT_WIDTH, MIN_RECALL_RECEIPT_WIDTH, MAX_RECALL_RECEIPT_WIDTH,
    normalizeRecallReceiptWidth } from '@/config/types/rag';
import { truncateRecallText } from '@/modules/rag/retrieval/QueryBuilder';
import './RecallDecisionDisplay.css';

export interface RecallDecisionReceipt {
    /** 模型原始决策兼容数据；普通检索留空，不用于聊天面板展示。 */
    decision: string;
    /** 实际应用事件的展示快照；旧回执缺省时提示重新发送消息。 */
    appliedDecision?: string;
    status: 'applied' | 'fallback' | 'not_applied';
    events: number;
    detail: string;
}

export interface StoredRecallDecisionReceipt extends RecallDecisionReceipt {
    id: string;
    chatId: string;
    text: string;
    messageIndex: number;
    signature: string;
    timestamp: number;
}

interface DisplayRecord extends Omit<StoredRecallDecisionReceipt, 'id'> {
    id: number;
    key: string;
    displayFormatter?: typeof formatAsDisplayedMessage;
    regexFormatter?: typeof formatAsTavernRegexedString;
}

interface RecallDisplayRow {
    id: string;
    summary: string;
    summaryDetail: string;
    reason: string;
    matchReason: string;
    score?: number;
    scoreDetails?: {
        keywordScore?: number;
        embeddingScore?: number;
        rerankScore?: number;
        brainIntensity?: number;
    };
}

interface RecallDisplayView {
    text: string;
    recalls?: RecallDisplayRow[];
}

const MAX_RECEIPTS = 100;
export const RECALL_RECEIPT_EXTRA_KEY = 'engram_recall_receipt';

interface ReceiptMetadata {
    version: 1;
    chatId: string;
    receipt: StoredRecallDecisionReceipt | null;
}

/** 回执随消息 extra 保存到酒馆，本地库作为兼容副本；恢复时校验消息及前文。 */
export class RecallDecisionDisplay {
    private records = new Map<string, DisplayRecord>();
    private pending?: { chatId: string; text: string; messageIndex: number; signature: string;
        receipt: RecallDecisionReceipt; expires: number };
    private initialized = false;
    private nextId = 0;
    private lastTimestamp = 0;
    private observer?: MutationObserver;
    private observedChat: Element | null = null;
    private clearVersion = 0;
    private invalidatedFrom = new Map<string, number>();
    private invalidatedKeys = new Set<string>();
    private restoring = true;
    private signatures?: { chatId: string; inputs: string[]; hashes: string[] };
    private legacySignatures?: { chatId: string; inputs: string[]; hashes: string[] };
    private chatSaves = new Map<STMessage[], string>();
    private saving?: Promise<void>;

    constructor(private readonly storage = new PersistentLogStore<StoredRecallDecisionReceipt>('receipt', MAX_RECEIPTS)) {
        const version = this.clearVersion;
        void this.storage.load(isStoredReceipt).then(saved => {
            this.restoring = false;
            if (version !== this.clearVersion) {return;}
            const restored = new Map<string, DisplayRecord>();
            for (const entry of saved.reverse()) {
                this.lastTimestamp = Math.max(this.lastTimestamp, entry.timestamp);
                if (this.records.has(entry.id)) {continue;}
                const invalidated = this.invalidatedFrom.get(entry.chatId);
                if (this.invalidatedKeys.has(entry.id) || (invalidated !== undefined && entry.messageIndex >= invalidated)) {
                    void this.storage.remove(entry.id);
                    continue;
                }
                restored.set(entry.id, { ...entry, key: entry.id, id: ++this.nextId });
            }
            this.records = new Map([...restored, ...this.records]);
            this.invalidatedFrom.clear();
            this.invalidatedKeys.clear();
            this.trimRecords();
            this.render();
        });
    }

    init(): void {
        if (this.initialized) {return;}
        this.initialized = true;
        for (const event of [TavernEventType.USER_MESSAGE_RENDERED, TavernEventType.MESSAGE_UPDATED,
            TavernEventType.GENERATION_ENDED, TavernEventType.MESSAGE_SWIPED]) {
            EventBus.on(event, () => this.render());
        }
        EventBus.on(TavernEventType.MESSAGE_EDITED, index => {
            this.invalidateFrom(Number(index));
            this.pending = undefined;
            this.render();
        });
        EventBus.on(TavernEventType.MESSAGE_DELETED, index => {
            // 酒馆可能只给出删除后的长度；无法确认时保守清除当前聊天的回执。
            this.invalidateFrom(Number.isInteger(Number(index)) ? Number(index) : 0);
            this.pending = undefined;
            this.render();
        });
        EventBus.on(TavernEventType.CHAT_CHANGED, () => {
            this.pending = undefined;
            this.removeDisplays();
            this.render();
        });
        EventBus.on(TavernEventType.GENERATION_STOPPED, () => { this.pending = undefined; });
        EventBus.on('settings_updated', () => {
            this.removeDisplays();
            this.render();
        });
        let enabled = this.isEnabled();
        let width = this.getWidth();
        SettingsManager.subscribe(() => {
            const next = this.isEnabled();
            const nextWidth = this.getWidth();
            if (nextWidth !== width) {
                width = nextWidth;
                this.applyWidth(width);
            }
            if (next !== enabled) {
                enabled = next;
                this.render();
            }
        });
        this.render();
    }

    private isEnabled(): boolean {
        return SettingsManager.get('apiSettings')?.recallConfig?.showRecallReceipt !== false;
    }

    private getWidth(): number {
        return normalizeRecallReceiptWidth(SettingsManager.get('apiSettings')?.recallConfig?.recallReceiptWidth);
    }

    /** 输入配置时立即预览；持久化仍由配置界面的防抖保存负责。 */
    previewWidth(width: number): void {
        this.applyWidth(normalizeRecallReceiptWidth(width));
    }

    private setReceiptWidth(receipt: HTMLElement, width: number): void {
        receipt.style.setProperty('--engram-recall-width', `${width}px`);
        // 组件自身的尺寸用行内样式应用，避免旧样式或宿主固定宽度阻止调整。
        receipt.style.setProperty('width', `min(100%, ${width}px)`, 'important');
        receipt.style.setProperty('max-width', '100%', 'important');
        receipt.style.setProperty('min-width', '0', 'important');
        receipt.style.setProperty('box-sizing', 'border-box', 'important');
        receipt.querySelector('.engram-recall-resize-handle')?.setAttribute('aria-valuenow', String(Math.round(width)));
    }

    private applyWidth(width: number): void {
        for (const element of document.querySelectorAll?.('#chat .engram-recall-decision') || []) {
            this.setReceiptWidth(element as HTMLElement, width);
        }
    }

    private saveWidth(width: number): void {
        const normalized = normalizeRecallReceiptWidth(width);
        this.applyWidth(normalized);
        if (normalized === this.getWidth()) {return;}
        const api = SettingsManager.get('apiSettings') || getDefaultAPISettings();
        SettingsManager.set('apiSettings', { ...api,
            recallConfig: { ...(api.recallConfig || DEFAULT_RECALL_CONFIG), recallReceiptWidth: normalized } });
    }

    private addWidthControl(receipt: HTMLElement): void {
        this.setReceiptWidth(receipt, this.getWidth());
        const handle = document.createElement('div');
        handle.className = 'engram-recall-resize-handle';
        handle.tabIndex = 0;
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-label', '调整召回面板宽度');
        handle.setAttribute('aria-orientation', 'vertical');
        handle.setAttribute('aria-valuemin', String(MIN_RECALL_RECEIPT_WIDTH));
        handle.setAttribute('aria-valuemax', String(MAX_RECALL_RECEIPT_WIDTH));
        handle.setAttribute('aria-valuenow', String(this.getWidth()));
        handle.title = '拖动调整宽度；左右键微调；双击或 Home 恢复默认';
        const grip = document.createElement('span');
        grip.setAttribute('aria-hidden', 'true');
        handle.append(grip);
        receipt.append(handle);
        const availableWidth = () => {
            const parent = receipt.parentElement;
            if (!parent) {return window.innerWidth;}
            const style = getComputedStyle(parent);
            return Math.max(1, parent.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
        };
        const boundedWidth = (value: number) => Math.min(availableWidth(), normalizeRecallReceiptWidth(value));
        let drag: { pointer: number; x: number; width: number; changed: boolean } | undefined;
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || !event.isPrimary || drag) {return;}
            event.preventDefault();
            event.stopPropagation();
            drag = { pointer: event.pointerId, x: event.clientX, width: receipt.getBoundingClientRect().width, changed: false };
            receipt.classList.add('engram-recall-resizing');
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (!drag || event.pointerId !== drag.pointer) {return;}
            event.preventDefault();
            const delta = event.clientX - drag.x;
            if (Math.abs(delta) >= 1) {drag.changed = true;}
            this.applyWidth(boundedWidth(drag.width + delta));
        });
        handle.addEventListener('pointerup', event => {
            if (!drag || event.pointerId !== drag.pointer) {return;}
            const changed = drag.changed;
            drag = undefined;
            receipt.classList.remove('engram-recall-resizing');
            // 单击或触摸未拖动时不把手机上的收窄宽度误保存为首选值。
            if (changed) {this.saveWidth(receipt.getBoundingClientRect().width);}
            else {this.applyWidth(this.getWidth());}
        });
        const cancel = () => {
            if (!drag) {return;}
            drag = undefined;
            receipt.classList.remove('engram-recall-resizing');
            this.applyWidth(this.getWidth());
        };
        handle.addEventListener('pointercancel', cancel);
        handle.addEventListener('lostpointercapture', cancel);
        handle.addEventListener('dblclick', event => {
            event.preventDefault();
            this.saveWidth(DEFAULT_RECALL_RECEIPT_WIDTH);
        });
        handle.addEventListener('keydown', event => {
            const delta = event.shiftKey ? 50 : 10;
            const current = receipt.getBoundingClientRect().width;
            const width = event.key === 'ArrowLeft' ? boundedWidth(current - delta)
                : event.key === 'ArrowRight' ? boundedWidth(current + delta)
                    : event.key === 'Home' ? DEFAULT_RECALL_RECEIPT_WIDTH
                        : event.key === 'End' ? boundedWidth(availableWidth()) : undefined;
            if (width === undefined) {return;}
            event.preventDefault();
            this.saveWidth(width);
        });
    }

    record(chatId: string, message: STMessage, receipt: RecallDecisionReceipt): void {
        if (!this.isEnabled()) {this.render(); return;}
        const chat = getSTContext()?.chat;
        const index = chat?.indexOf(message) ?? -1;
        if (getCurrentChatId() !== chatId || !message.is_user || !chat || index < 0) {return;}
        const signature = this.messageSignatures(chatId, chat)[index];
        const key = receiptKey(chatId, index, signature);
        this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);
        const saved: StoredRecallDecisionReceipt = { ...receipt, id: key, chatId, text: message.mes,
            messageIndex: index, signature, timestamp: this.lastTimestamp };
        this.setMessageReceipt(message, chatId, saved);
        this.records.delete(key);
        this.records.set(key, { ...saved, key, id: ++this.nextId });
        this.trimRecords();
        void this.storage.save(saved, true);
        this.render();
    }

    recordPending(chatId: string, text: string, receipt: RecallDecisionReceipt): void {
        if (!this.isEnabled()) {this.pending = undefined; return;}
        const context = getSTContext();
        if (context?.chatId !== chatId) {return;}
        this.pending = { chatId, text, messageIndex: context.chat.length,
            signature: this.messageSignatures(chatId, context.chat).at(-1) || '',
            receipt, expires: Date.now() + 60_000 };
        this.render();
    }

    clearMessage(message: STMessage): void {
        const chatId = getCurrentChatId();
        const chat = getSTContext()?.chat;
        const index = chat?.indexOf(message) ?? -1;
        if (chatId && chat && index >= 0) {
            // 重新处理只清除同一版本的消息；编辑和删除由事件处理范围失效。
            const keys = new Set([receiptKey(chatId, index, this.messageSignatures(chatId, chat)[index]),
                receiptKey(chatId, index, this.messageSignatures(chatId, chat, true)[index])]);
            for (const key of keys) {
                if (this.restoring) {this.invalidatedKeys.add(key);}
                this.records.delete(key);
                void this.storage.remove(key);
            }
            this.setMessageReceipt(message, chatId, null);
        }
        this.pending = undefined;
        this.render();
    }

    clear(): void {
        this.clearVersion++;
        this.records.clear();
        this.invalidatedFrom.clear();
        this.invalidatedKeys.clear();
        this.signatures = undefined;
        this.legacySignatures = undefined;
        this.pending = undefined;
        void this.storage.clear();
        const context = getSTContext();
        if (context?.chatId) {
            for (const message of context.chat) {
                const metadata = message.extra?.[RECALL_RECEIPT_EXTRA_KEY] as ReceiptMetadata | undefined;
                if (metadata?.version === 1 && metadata.chatId === context.chatId && metadata.receipt !== null) {
                    this.setMessageReceipt(message, context.chatId, null);
                }
            }
        }
        this.removeDisplays();
    }

    private setMessageReceipt(message: STMessage, chatId: string, receipt: StoredRecallDecisionReceipt | null): void {
        const context = getSTContext();
        if (context?.chatId !== chatId || !context.chat.includes(message)) {return;}
        // 空回执标记防止其他设备的旧本地副本在清除、编辑或重试后复活。
        message.extra = { ...message.extra, [RECALL_RECEIPT_EXTRA_KEY]: { version: 1, chatId, receipt } satisfies ReceiptMetadata };
        this.chatSaves.set(context.chat, chatId);
        if (this.saving) {return;}
        this.saving = Promise.resolve().then(async () => {
            while (this.chatSaves.size) {
                const [chat, id] = this.chatSaves.entries().next().value!;
                this.chatSaves.delete(chat);
                await saveCurrentChat(id, chat);
            }
        }).finally(() => {this.saving = undefined;});
    }

    private restoreChatReceipts(chatId: string, chat: STMessage[], signatures: string[], legacySignatures: string[]): void {
        const valid: StoredRecallDecisionReceipt[] = [];
        for (const [index, message] of chat.entries()) {
            if (!message.is_user) {continue;}
            const key = receiptKey(chatId, index, signatures[index]);
            const legacyKey = receiptKey(chatId, index, legacySignatures[index]);
            const local = this.records.get(key) || this.records.get(legacyKey);
            const value = message.extra?.[RECALL_RECEIPT_EXTRA_KEY];
            let saved: StoredRecallDecisionReceipt;
            if (value !== undefined) {
                const metadata = value as ReceiptMetadata | null;
                // 其他聊天或未来版本的字段不改写，也不以本地旧记录覆盖。
                if (metadata?.version !== 1 || metadata.chatId !== chatId) {continue;}
                if (!isStoredReceipt(metadata.receipt) || (metadata.receipt.id !== key && metadata.receipt.id !== legacyKey)
                    || metadata.receipt.text !== message.mes) {
                    if (local) {this.records.delete(local.key); void this.storage.remove(local.key);}
                    if (metadata.receipt !== null) {this.setMessageReceipt(message, chatId, null);}
                    continue;
                }
                saved = metadata.receipt;
            } else {
                if (!local) {continue;}
                // 仅迁移当前聊天中通过消息与前文校验的旧浏览器回执。
                saved = { id: local.key, chatId, messageIndex: index, signature: local.signature, text: local.text,
                    timestamp: local.timestamp, decision: local.decision, appliedDecision: local.appliedDecision,
                    status: local.status, events: local.events, detail: local.detail };
            }
            const migrate = saved.id !== key;
            if (migrate) {
                // 旧签名仍需验证正文与前文；验证通过后迁入不受隐藏标记影响的绑定。
                this.records.delete(saved.id);
                void this.storage.remove(saved.id);
                saved = { ...saved, id: key, signature: signatures[index] };
            }
            if (value === undefined || migrate) {this.setMessageReceipt(message, chatId, saved);}
            this.lastTimestamp = Math.max(this.lastTimestamp, saved.timestamp);
            valid.push(saved);
        }
        valid.sort((a, b) => b.timestamp - a.timestamp || b.messageIndex - a.messageIndex);
        // 先确定保留范围，再写本地库，避免刚恢复的旧条目挤掉最新条目。
        for (const saved of valid.slice(0, MAX_RECEIPTS).reverse()) {
            const local = this.records.get(saved.id);
            if (!local || local.timestamp !== saved.timestamp || local.decision !== saved.decision
                || local.appliedDecision !== saved.appliedDecision || local.status !== saved.status
                || local.events !== saved.events || local.detail !== saved.detail) {
                this.records.delete(saved.id);
                this.records.set(saved.id, { ...saved, key: saved.id, id: ++this.nextId });
                void this.storage.save(saved, true);
            }
        }
        for (const saved of valid.slice(MAX_RECEIPTS)) {
            this.records.delete(saved.id);
            void this.storage.remove(saved.id);
            this.setMessageReceipt(chat[saved.messageIndex], chatId, null);
        }
        this.trimRecords();
    }

    private trimRecords(): void {
        while (this.records.size > MAX_RECEIPTS) {this.records.delete(this.records.keys().next().value!);}
    }

    private invalidateFrom(index: number): void {
        const chatId = getCurrentChatId();
        if (!chatId || !Number.isInteger(index) || index < 0) {return;}
        if (this.restoring) {
            this.invalidatedFrom.set(chatId, Math.min(index, this.invalidatedFrom.get(chatId) ?? index));
        }
        for (const [key, record] of this.records) {
            if (record.chatId === chatId && record.messageIndex >= index) {
                this.records.delete(key);
                void this.storage.remove(key);
            }
        }
        const chat = getSTContext()?.chat;
        if (chat) {
            for (const message of chat.slice(index)) {
                const metadata = message.extra?.[RECALL_RECEIPT_EXTRA_KEY] as ReceiptMetadata | undefined;
                if (metadata?.version === 1 && metadata.chatId === chatId && metadata.receipt !== null) {
                    this.setMessageReceipt(message, chatId, null);
                }
            }
        }
    }

    private messageSignatures(chatId: string, chat: STMessage[], legacy = false): string[] {
        const previous = legacy ? this.legacySignatures : this.signatures;
        const inputs: string[] = [], hashes: string[] = [];
        let reusable = previous?.chatId === chatId;
        for (const [index, message] of chat.entries()) {
            // 酒馆自动隐藏会切换 is_system；历史回执只绑定实际正文与身份，隐藏不代表编辑。
            // 保留原有 false 槽位，使此前未隐藏消息的回执签名保持兼容。
            const input = JSON.stringify([message.mes, message.is_user, legacy && Boolean(message.is_system),
                message.name, message.send_date ?? null]);
            inputs.push(input);
            reusable = reusable && previous?.inputs[index] === input;
            hashes.push(reusable ? previous!.hashes[index] : getEventSource('chat', [0, index + 1],
                JSON.stringify([hashes.at(-1) || '', input])).fingerprint);
        }
        if (legacy) {this.legacySignatures = { chatId, inputs, hashes };}
        else {this.signatures = { chatId, inputs, hashes };}
        return hashes;
    }

    private removeDisplays(): void {
        document.querySelectorAll?.('#chat .engram-recall-decision').forEach(element => element.remove());
    }

    private nativeContent(decision: string, index: number, depth: number): HTMLElement | undefined {
        const helper = window.TavernHelper;
        if (typeof helper?.formatAsDisplayedMessage !== 'function'
            && typeof helper?.formatAsTavernRegexedString !== 'function') {return;}
        try {
            // 原生显示接口依据消息楼层选择 user_input / display，沿用用户已有正则。
            const html = typeof helper.formatAsDisplayedMessage === 'function'
                ? helper.formatAsDisplayedMessage(decision, { message_id: index })
                : helper.formatAsTavernRegexedString(decision, 'user_input', 'display', { depth });
            if (typeof html !== 'string' || html === decision) {return;}

            const template = document.createElement('template');
            template.innerHTML = html;
            const content = document.createElement('div');
            content.className = 'engram-native-recall-content';
            // 保留折叠和文本排版；召回结果中的标签不能作为脚本或事件执行。
            const allowed = new Set(['DETAILS', 'SUMMARY', 'DIV', 'SPAN', 'P', 'PRE', 'CODE', 'BR',
                'STRONG', 'EM', 'B', 'I', 'SMALL', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'HR',
                'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'H1', 'H2', 'H3', 'H4']);
            const dropped = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'IMG', 'SVG',
                'MATH', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'VIDEO', 'AUDIO']);
            const styles = ['color', 'background-color', 'border', 'border-radius', 'padding', 'margin',
                'font-size', 'font-weight', 'line-height', 'text-align', 'white-space', 'overflow-wrap',
                'word-break', 'max-height', 'max-width', 'overflow', 'overflow-x', 'overflow-y'];
            const copy = (node: Node, parent: Node, inCode = false): void => {
                if (node.nodeType === 3) {parent.appendChild(document.createTextNode(node.textContent || '')); return;}
                if (node.nodeType !== 1) {return;}
                const source = node as HTMLElement;
                if (inCode && source.tagName === 'RECALL_DECISION') {
                    parent.appendChild(document.createTextNode(decision));
                    return;
                }
                if (dropped.has(source.tagName)) {return;}
                const target = allowed.has(source.tagName) ? document.createElement(source.tagName.toLowerCase()) : parent;
                if (target !== parent) {
                    const element = target as HTMLElement;
                    element.className = source.className;
                    if (source.tagName === 'DETAILS' && source.hasAttribute('open')) {element.setAttribute('open', '');}
                    for (const style of styles) {
                        const value = source.style.getPropertyValue(style);
                        if (value && !/url\s*\(|expression\s*\(/i.test(value)) {
                            element.style.setProperty(style, value, source.style.getPropertyPriority(style));
                        }
                    }
                    parent.appendChild(target);
                }
                source.childNodes.forEach(child => copy(child, target, inCode || source.tagName === 'PRE' || source.tagName === 'CODE'));
            };
            template.content.childNodes.forEach(node => copy(node, content));
            return content;
        } catch (error) {
            Logger.warn('RecallDecisionDisplay', '酒馆显示正则处理失败，使用默认召回结果排版', error);
            return;
        }
    }

    /** 沿用现有显示正则和折叠排版，展示最终召回列表。 */
    private decisionContent(view: RecallDisplayView, index: number, depth: number): HTMLElement {
        const native = this.nativeContent(view.text, index, depth);
        if (view.recalls !== undefined) {
            const nativeFold = native?.querySelector('details');
            const fold = nativeFold || document.createElement('details');
            const summary = [...fold.children].find(child => child.tagName === 'SUMMARY') || document.createElement('summary');
            if (!summary.textContent?.trim()) {summary.textContent = '回忆录';}
            const list = document.createElement('ol');
            list.className = 'engram-recall-list';
            for (const [index, recall] of view.recalls.entries()) {
                const row = document.createElement('li');
                row.className = 'engram-recall-item';
                row.dataset.recallId = recall.id;
                row.title = [recall.id, recall.summaryDetail || recall.summary,
                    recall.matchReason ? `匹配依据：${recall.matchReason}` : '',
                    recallScoreTooltip(recall)].filter(Boolean).join('\n');
                const number = document.createElement('span');
                number.className = 'engram-recall-number';
                number.textContent = String(index + 1);
                number.setAttribute('aria-hidden', 'true');
                const text = document.createElement('span');
                text.className = 'engram-recall-text';
                const overview = document.createElement('span');
                overview.className = 'engram-recall-summary';
                overview.textContent = recall.summary || recall.reason || recall.id;
                text.append(overview);
                if (recall.summary && recall.reason) {
                    const reason = document.createElement('span');
                    reason.className = 'engram-recall-reason';
                    reason.textContent = ` · ${recall.reason}`;
                    text.append(reason);
                }
                row.append(number, text);
                if (recall.score !== undefined) {
                    row.dataset.recallScore = String(recall.score);
                    const score = document.createElement('span');
                    score.className = 'engram-recall-score';
                    score.textContent = recall.score.toFixed(3);
                    score.title = recallScoreTooltip(recall);
                    row.prepend(score);
                }
                list.append(row);
            }
            if (view.recalls.length) {
                fold.replaceChildren(summary, list);
            } else {
                const empty = document.createElement('p');
                empty.className = 'engram-recall-empty';
                empty.textContent = '未召回相关事件';
                fold.replaceChildren(summary, empty);
            }
            if (native && nativeFold) {
                // 保留用户折叠框及外层样式，清除旁边可能重复输出的 JSON 和额外区域。
                let kept: Element = fold;
                while (kept.parentElement && native.contains(kept.parentElement)) {
                    const parent = kept.parentElement;
                    parent.replaceChildren(kept);
                    kept = parent;
                    if (parent === native) {break;}
                }
                return native;
            }
            return fold;
        }
        if (native?.querySelector('details')) {return native;}
        const fold = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = '回忆录';
        const pre = document.createElement('pre');
        pre.textContent = view.text;
        fold.append(summary, native || pre);
        return fold;
    }

    render(): void {
        if (!this.isEnabled()) {
            this.pending = undefined;
            this.observer?.disconnect();
            this.observedChat = null;
            this.removeDisplays();
            return;
        }
        const context = getSTContext();
        const chatId = getCurrentChatId();
        const chatElement = document.querySelector('#chat');
        if (chatElement !== this.observedChat && typeof MutationObserver === 'function') {
            this.observer?.disconnect();
            this.observedChat = chatElement;
            if (chatElement) {
                // 只观察消息列表的增删，不监听流式正文或回执内部变动。
                this.observer = new MutationObserver(() => this.render());
                this.observer.observe(chatElement, { childList: true });
            }
        }
        if (!context || !chatId) {this.removeDisplays(); return;}
        const signatures = this.messageSignatures(chatId, context.chat);
        const legacySignatures = this.messageSignatures(chatId, context.chat, true);
        // 也校验没有触发编辑事件的内容变化；尚未载入的楼层不提前清理。
        for (const [key, record] of this.records) {
            const message = context.chat[record.messageIndex];
            if (record.chatId === chatId && message
                && (!message.is_user || record.text !== message.mes
                    || (key !== receiptKey(chatId, record.messageIndex, signatures[record.messageIndex])
                        && key !== receiptKey(chatId, record.messageIndex, legacySignatures[record.messageIndex])))) {
                this.records.delete(key);
                void this.storage.remove(key);
            }
        }
        this.restoreChatReceipts(chatId, context.chat, signatures, legacySignatures);

        const pending = this.pending;
        if (pending && (pending.chatId !== chatId || pending.expires < Date.now()
            || context.chat.length < pending.messageIndex
            || (signatures[pending.messageIndex - 1] || '') !== pending.signature)) {this.pending = undefined;}
        // 酒馆在入列前会执行输入正则和宏替换；按预留楼层与前文绑定本轮，允许随后追加助手消息。
        const pendingMessage = pending && context.chat[pending.messageIndex];
        if (this.pending && pendingMessage) {
            this.pending = undefined;
            if (pendingMessage.is_user) {
                this.record(chatId, pendingMessage, pending!.receipt);
                return;
            }
        }

        for (const root of document.querySelectorAll?.('#chat .mes[mesid]') || []) {
            const index = Number(root.getAttribute('mesid'));
            const message = context.chat[index];
            const key: string | undefined = message ? receiptKey(chatId, index, signatures[index]) : undefined;
            const record: DisplayRecord | undefined = key ? this.records.get(key) : undefined;
            const existing = root.querySelector('.engram-recall-decision');
            if (!message?.is_user || !record || record.chatId !== chatId || record.text !== message.mes) {
                existing?.remove();
                continue;
            }
            const helper = window.TavernHelper;
            if (existing?.getAttribute('data-receipt-id') === String(record.id)
                && record.displayFormatter === helper?.formatAsDisplayedMessage
                && record.regexFormatter === helper?.formatAsTavernRegexedString) {continue;}
            existing?.remove();
            const textElement = root.querySelector('.mes_text');
            if (!textElement) {continue;}

            const receipt = document.createElement('div');
            receipt.className = 'engram-recall-decision';
            receipt.dataset.receiptId = String(record.id);
            receipt.dataset.status = record.status;
            receipt.dataset.testid = 'agentic-recall-receipt';
            const heading = document.createElement('div');
            heading.className = 'engram-recall-status';
            const agentic = Boolean(record.decision.trim()) || record.status === 'fallback';
            const status = record.status === 'applied'
                ? !agentic && record.events === 0 ? '未命中' : '已应用'
                : record.status === 'fallback' ? '未采用，已兜底' : '未应用';
            const count = agentic && record.status === 'applied' && record.events === 0
                ? ' · 空决策（0 条事件）'
                : record.status !== 'not_applied' ? ` · ${record.events} 条事件` : '';
            heading.textContent = `${agentic ? 'Agentic 召回' : '记忆召回'} · ${status}${count}`;
            // 具体失败或未采用原因保留为提示，不再重复占用一行正文。
            heading.title = record.detail;
            receipt.append(heading);
            if (record.appliedDecision !== undefined) {
                const view = recallDecisionView(record.appliedDecision,
                    !record.decision.trim() || record.status === 'fallback');
                const displayed = this.decisionContent(view, index, context.chat.length - index - 1);
                displayed.dataset.testid = 'agentic-recall-result';
                receipt.append(displayed);
            } else if (record.status !== 'not_applied') {
                const notice = document.createElement('div');
                notice.className = 'engram-recall-source';
                notice.dataset.testid = 'agentic-recall-legacy';
                notice.textContent = '旧回执未保存最终召回列表，请重新发送消息查看。';
                receipt.append(notice);
            }
            record.displayFormatter = helper?.formatAsDisplayedMessage;
            record.regexFormatter = helper?.formatAsTavernRegexedString;
            this.addWidthControl(receipt);
            // 放在正文节点外，原始消息文本及后续提示词保持不变。
            textElement.after(receipt);
        }
    }
}

function recallDecisionView(decision: string, localRetrieval: boolean): RecallDisplayView {
    const tagged = decision.trim().match(/^<recall_decision\b[^>]*>([\s\S]*?)<\/recall_decision>$/i);
    try {
        const parsed = JSON.parse(tagged ? tagged[1] : decision);
        const summaryDetails: string[] = [];
        const matchReasons: string[] = [];
        if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.recalls)) {
            parsed.recalls = parsed.recalls.map((recall: any, index: number) => {
                if (!recall || typeof recall !== 'object' || Array.isArray(recall)) {return recall;}
                const { title, ...displayed } = recall;
                const summary: string = typeof recall.summary === 'string' ? recall.summary : '';
                summaryDetails[index] = truncateRecallText(summary, 2000);
                matchReasons[index] = truncateRecallText(typeof recall.reason === 'string' ? recall.reason : '', 1000);
                const firstLine = summary.split(/\r?\n/).find(line => line.trim())?.trim() || '';
                // 兼容旧回执的烧录标题：事件标题 (因果 | 逻辑):，只生成短概述。
                const legacyTitle = /:\s*$/.test(firstLine) && /[\r\n]/.test(summary)
                    ? firstLine.replace(/:\s*$/, '').replace(/\s+\([^()]*\)\s*$/, '')
                    : firstLine.replace(/^\([^()]*\)\s*/, '');
                const brief = truncateRecallText((typeof title === 'string' && title.trim() ? title : legacyTitle)
                    .replace(/\s+/g, ' ').trim(), 60);
                if (typeof recall.summary === 'string' || brief) {displayed.summary = brief;}
                if (typeof recall.reason === 'string') {
                    displayed.reason = truncateRecallText(recall.reason.replace(/\s+/g, ' ').trim(), 100);
                }
                if ((localRetrieval || Number.isFinite(recall.scoreDetails?.keywordScore)) && summary.trim()) {
                    const hasHeading = /[:：]\s*$/.test(firstLine) && /[\r\n]/.test(summary);
                    const body = (hasHeading ? summary.trim().slice(firstLine.length) : summary)
                        .replace(/^\([^()]*\)\s*/, '').replace(/\s+/g, ' ').trim();
                    if ((typeof title === 'string' && title.trim()) || hasHeading) {
                        // 本地匹配依据只能说明命中词；两行正文应展示实际事件经过。
                        displayed.reason = truncateRecallText(body, 200);
                    } else {
                        displayed.summary = truncateRecallText(body, 200);
                        displayed.reason = '';
                    }
                }
                return displayed;
            });
        }
        const recalls = Array.isArray(parsed?.recalls) && parsed.recalls.every((recall: any) =>
            recall && typeof recall === 'object' && !Array.isArray(recall) && typeof recall.id === 'string')
            ? parsed.recalls.map((recall: any, index: number): RecallDisplayRow => ({ id: recall.id,
                summary: typeof recall.summary === 'string' ? recall.summary : '',
                summaryDetail: summaryDetails[index] || '',
                reason: typeof recall.reason === 'string' ? recall.reason : '',
                matchReason: matchReasons[index] || '',
                ...(recall.scoreDetails && typeof recall.scoreDetails === 'object' && !Array.isArray(recall.scoreDetails)
                    ? { scoreDetails: Object.fromEntries(['keywordScore', 'embeddingScore', 'rerankScore', 'brainIntensity']
                        .filter(key => typeof recall.scoreDetails[key] === 'number' && Number.isFinite(recall.scoreDetails[key]))
                        .map(key => [key, recall.scoreDetails[key]])) } : {}),
                ...(typeof recall.score === 'number' && Number.isFinite(recall.score) ? { score: recall.score } : {}) }))
            : undefined;
        // 只缩短展示内容，实际回执、模型原文和注入摘要保持原样。
        return { text: `<recall_decision>\n${JSON.stringify(parsed)}\n</recall_decision>`, recalls };
    } catch {
        // 无法解析时保留已保存的结果文本。
    }
    return { text: /<recall_decision\b/i.test(decision) ? decision : `<recall_decision>\n${decision}\n</recall_decision>` };
}

function recallScoreTooltip(recall: RecallDisplayRow): string {
    if (recall.score === undefined) {return '';}
    const labels = { keywordScore: '关键词基础分', embeddingScore: '向量基础分',
        rerankScore: '重排分', brainIntensity: '类脑强度' } as const;
    const details = Object.entries(labels).flatMap(([key, label]) => {
        const value = recall.scoreDetails?.[key as keyof typeof labels];
        return value !== undefined ? [`${label}：${value}`] : [];
    });
    return [`最终分数：${recall.score}`, ...details,
        ...(details.length ? ['最终分数用于排序，不是概率；相同匹配依据可以同分。'] : [])].join('\n');
}

function receiptKey(chatId: string, index: number, signature: string): string {
    return JSON.stringify([chatId, index, signature]);
}

function isStoredReceipt(value: unknown): value is StoredRecallDecisionReceipt {
    if (!value || typeof value !== 'object') {return false;}
    const entry = value as StoredRecallDecisionReceipt;
    return typeof entry.id === 'string' && typeof entry.chatId === 'string'
        && typeof entry.signature === 'string' && /^[a-f0-9]{64}$/.test(entry.signature)
        && Number.isInteger(entry.messageIndex) && entry.messageIndex >= 0
        && entry.id === receiptKey(entry.chatId, entry.messageIndex, entry.signature)
        && typeof entry.text === 'string' && typeof entry.decision === 'string' && typeof entry.detail === 'string'
        && (entry.appliedDecision === undefined || typeof entry.appliedDecision === 'string')
        && ['applied', 'fallback', 'not_applied'].includes(entry.status)
        && Number.isInteger(entry.events) && entry.events >= 0 && Number.isFinite(entry.timestamp);
}

export const recallDecisionDisplay = new RecallDecisionDisplay();
