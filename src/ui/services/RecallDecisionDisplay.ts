import { getCurrentChatId, getSTContext, type STMessage } from '@/integrations/tavern/core/context';
import { EventBus, TavernEventType } from '@/integrations/tavern/core/events';
import { Logger } from '@/core/logger';
import { SettingsManager } from '@/config/settings';
import './RecallDecisionDisplay.css';

export interface RecallDecisionReceipt {
    decision: string;
    status: 'applied' | 'fallback' | 'not_applied';
    events: number;
    detail: string;
}

interface DisplayRecord extends RecallDecisionReceipt {
    id: number;
    chatId: string;
    text: string;
    displayFormatter?: typeof formatAsDisplayedMessage;
    regexFormatter?: typeof formatAsTavernRegexedString;
}

/** 聊天中的召回处理回执：只保存本次页面会话的展示数据，不改写消息正文。 */
class RecallDecisionDisplay {
    private records = new Map<STMessage, DisplayRecord>();
    private pending?: { chatId: string; text: string; receipt: RecallDecisionReceipt; expires: number };
    private initialized = false;
    private nextId = 0;
    private observer?: MutationObserver;
    private observedChat: Element | null = null;

    init(): void {
        if (this.initialized) {return;}
        this.initialized = true;
        for (const event of [TavernEventType.USER_MESSAGE_RENDERED, TavernEventType.MESSAGE_UPDATED,
            TavernEventType.GENERATION_ENDED, TavernEventType.MESSAGE_DELETED, TavernEventType.MESSAGE_SWIPED]) {
            EventBus.on(event, () => this.render());
        }
        EventBus.on(TavernEventType.MESSAGE_EDITED, index => {
            const message = getSTContext()?.chat[Number(index)];
            if (message) {this.records.delete(message);}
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
        SettingsManager.subscribe(() => {
            const next = this.isEnabled();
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

    record(chatId: string, message: STMessage, receipt: RecallDecisionReceipt): void {
        if (!this.isEnabled()) {this.render(); return;}
        if (getCurrentChatId() !== chatId || !message.is_user || !getSTContext()?.chat.includes(message)) {return;}
        this.records.delete(message);
        this.records.set(message, { ...receipt, id: ++this.nextId, chatId, text: message.mes });
        // 与现有模型日志保持相近规模，避免历史决策在页面内无限积累。
        while (this.records.size > 100) {this.records.delete(this.records.keys().next().value!);}
        this.render();
    }

    recordPending(chatId: string, text: string, receipt: RecallDecisionReceipt): void {
        if (!this.isEnabled()) {this.pending = undefined; return;}
        if (getCurrentChatId() !== chatId) {return;}
        this.pending = { chatId, text, receipt, expires: Date.now() + 60_000 };
        this.render();
    }

    clearMessage(message: STMessage): void {
        this.records.delete(message);
        this.pending = undefined;
        this.render();
    }

    clear(): void {
        this.records.clear();
        this.pending = undefined;
        this.removeDisplays();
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
            // 保留折叠和文本排版；模型决策中的标签不能作为脚本或事件执行。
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
            Logger.warn('RecallDecisionDisplay', '酒馆显示正则处理失败，保留决策原文', error);
            return;
        }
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

        const pending = this.pending;
        if (pending && (pending.chatId !== chatId || pending.expires < Date.now())) {this.pending = undefined;}
        const lastMessage = context.chat.at(-1);
        if (this.pending && lastMessage?.is_user && lastMessage.mes === this.pending.text) {
            this.pending = undefined;
            this.record(chatId, lastMessage, pending!.receipt);
            return;
        }

        for (const root of document.querySelectorAll?.('#chat .mes[mesid]') || []) {
            const index = Number(root.getAttribute('mesid'));
            const message = context.chat[index];
            const record = message && this.records.get(message);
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

            const decision = /<recall_decision\b/i.test(record.decision)
                ? record.decision : `<recall_decision>\n${record.decision}\n</recall_decision>`;
            const native = this.nativeContent(decision, index, context.chat.length - index - 1);
            // 已有正则提供折叠框时直接使用，避免再嵌套一层折叠。
            const nativeFold = Boolean(native?.querySelector('details'));
            const receipt = document.createElement('div');
            receipt.className = 'engram-recall-decision';
            receipt.dataset.receiptId = String(record.id);
            receipt.dataset.status = record.status;
            receipt.dataset.testid = 'agentic-recall-receipt';
            const heading = document.createElement('div');
            heading.className = 'engram-recall-status';
            const status = record.status === 'applied' ? '已应用' : record.status === 'fallback' ? '未采用，已兜底' : '未应用';
            const count = record.status === 'applied' && record.events === 0
                ? ' · 空决策（0 条事件）'
                : record.status !== 'not_applied' ? ` · ${record.events} 条事件` : '';
            heading.textContent = `Agentic 召回 · ${status}${count}`;
            // 具体失败或未采用原因保留为提示，不再重复占用一行正文。
            heading.title = record.detail;
            const pre = document.createElement('pre');
            // 用 textContent 展示标签和 JSON，防止模型输出被浏览器当作 HTML 执行。
            pre.textContent = decision;
            receipt.append(heading);
            if (nativeFold) {
                receipt.append(native!);
            } else {
                const fold = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = '回忆录';
                fold.append(summary, native || pre);
                receipt.append(fold);
            }
            record.displayFormatter = helper?.formatAsDisplayedMessage;
            record.regexFormatter = helper?.formatAsTavernRegexedString;
            // 放在正文节点外，原始消息文本及后续提示词保持不变。
            textElement.after(receipt);
        }
    }
}

export const recallDecisionDisplay = new RecallDecisionDisplay();
