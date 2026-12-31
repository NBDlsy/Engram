/**
 * Injector Service V0.8
 *
 * 监听生成事件进行预处理和 RAG 注入
 * V0.8: 使用 GENERATION_AFTER_COMMANDS 事件，阻塞生成直到预处理完成
 *
 * 参考别人的剧情推进实现：
 * - 监听 GENERATION_AFTER_COMMANDS 事件
 * - 修改 chat 中最后一条用户消息的内容
 * - 酒馆会 await 事件处理器，确保预处理完成后再继续
 */

import { SettingsManager } from '@/config/settings';
import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import { LogModule, Logger } from '@/core/logger';
import { getEventSource } from '@/data/EventIdentity';
import { EventBus, MacroService, TavernEventType, getCurrentChatId, getSTContext, type STMessage } from '@/integrations/tavern';
import { preprocessor } from '@/modules/preprocessing';
import { retriever, type RetrievalResult } from '@/modules/rag/retrieval/Retriever';
import { regexProcessor } from "@/modules/workflow/steps/processing/RegexProcessor";
import { storyContextService } from '@/modules/memory/StoryContextService';
import { recallCorpusCache } from '@/modules/rag/retrieval/RecallCorpusCache';
import { recallDecisionDisplay, type RecallDecisionReceipt } from '@/ui/services/RecallDecisionDisplay';
interface GenerationAfterCommandsParams {
    automatic_trigger?: boolean;
    force_name2?: boolean;
    quiet_prompt?: string;
    quietToLoud?: boolean;
    skipWIAN?: boolean;
    force_chid?: number;
    signal?: AbortSignal;
    quietImage?: string;
    _engram_processed?: boolean; // 我们添加的标记，防止重复处理
    _engram_internal?: boolean; // 内部请求标记
}

/** 展示实际注入的摘要和最终排序分数，模型原始决策另行保留。 */
function appliedRecallReceipt(result: RetrievalResult): Pick<RecallDecisionReceipt, 'events' | 'appliedDecision'> {
    const candidates = new Map((result.candidates || []).map(candidate => [candidate.id, candidate]));
    const recalls = result.nodes.map(node => {
        const candidate = candidates.get(node.id);
        const baseScores = [candidate?.embeddingScore, candidate?.keywordScore]
            .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
        const score = typeof candidate?.hybridScore === 'number' && Number.isFinite(candidate.hybridScore)
            ? candidate.hybridScore : baseScores.length ? Math.max(...baseScores) : undefined;
        // 保存本地评分依据，区别基础相关性与类脑处理后的排序分；旧回执可缺省。
        const scoreDetails = result.agenticDecisionAccepted ? {} : Object.fromEntries([
            ['keywordScore', candidate?.keywordScore], ['embeddingScore', candidate?.embeddingScore],
            ['rerankScore', candidate?.rerankScore], ['brainIntensity', candidate?._brainIntensity],
        ].filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])));
        const title = typeof node.structured_kv?.event === 'string' ? node.structured_kv.event.trim() : '';
        return { id: node.id,
            ...(title ? { title } : {}),
            ...(typeof node.summary === 'string' ? { summary: node.summary } : {}),
            ...(typeof score === 'number' && Number.isFinite(score) ? { score } : {}),
            ...(Object.keys(scoreDetails).length ? { scoreDetails } : {}),
            reason: typeof candidate?.reason === 'string' ? candidate.reason : '' };
    });
    return { events: recalls.length, appliedDecision: JSON.stringify({ recalls }) };
}

/** 只保存当前轮已成功应用的结果，不依赖重试时会被重建的参数或消息对象。 */
interface SuccessfulRecall {
    chatId: string;
    messageIndex: number;
    text: string;
    sendDate?: STMessage['send_date'];
    historySignature: string;
    eventIds?: string[];
    entityIds?: string[];
    receipt?: RecallDecisionReceipt;
}

class Injector {
    private isInitialized = false;
    private isProcessing = false; // 防止重入
    private processingTask: { cancel: () => void } | null = null;
    private generationEpoch = 0;
    private successfulRecall: SuccessfulRecall | null = null;

    /**
     * Initialize the Injector
     */
    public init() {
        if (this.isInitialized) {return;}
        recallDecisionDisplay.init();

        Logger.info(LogModule.RAG_INJECT, '开始初始化 V0.8 预处理注入器...');
        console.log('[Injector] Starting initialization...');

        // V0.8: 使用 GENERATION_AFTER_COMMANDS 事件
        // 这个事件在命令处理后、生成开始前触发，酒馆会 await 处理器
        EventBus.on(
            TavernEventType.GENERATION_AFTER_COMMANDS,
            async (type: any, params: any, dryRun: any) => {
                console.log('[Injector] 🎯 GENERATION_AFTER_COMMANDS triggered', { dryRun, type });
                Logger.debug(LogModule.RAG_INJECT, '捕获 GENERATION_AFTER_COMMANDS', { type });

                // 重要！必须 await 处理，才能阻塞酒馆的生成流程
                await this.handleGenerationAfterCommands(type, params, dryRun);
            }
        );

        // 聊天切换时重置状态
        EventBus.on(TavernEventType.CHAT_CHANGED, () => {
            this.processingTask?.cancel();
            this.generationEpoch++;
            Logger.debug(LogModule.RAG_INJECT, '捕获到 CHAT_CHANGED 事件');
            this.isProcessing = false;
            this.successfulRecall = null;
            storyContextService.clear(); recallCorpusCache.invalidate();
            MacroService.clearCache();
            MacroService.refreshCache([], []).catch(error => {
                Logger.warn(LogModule.RAG_INJECT, '聊天切换时刷新缓存失败', error);
            });
        });

        // V0.9.5: 监听消息编辑事件，用户编辑自己的消息后标记缓存失效
        EventBus.on(TavernEventType.MESSAGE_EDITED, (...args: unknown[]) => {
            const msgIndex = args[0] as number;
            const context = getSTContext();
            const msg = context?.chat?.[msgIndex];
            if (msg?.is_user) {
                delete (msg as any)._engram_processed;
                if (this.successfulRecall && msgIndex <= this.successfulRecall.messageIndex) {
                    this.successfulRecall = null;
                }
                Logger.info(LogModule.RAG_INJECT, '用户消息被编辑，标记召回缓存失效', { msgIndex });
            }
        });
        EventBus.on(TavernEventType.MESSAGE_DELETED, async (...args: unknown[]) => {
            // 模型重试删除助手回复时保留本轮召回；删除用户问题或前文才失效。
            this.processingTask?.cancel();
            this.generationEpoch++;
            this.isProcessing = false;
            const cached = this.successfulRecall;
            const chat = getSTContext()?.chat || [];
            const message = cached && chat[cached.messageIndex];
            const deletedIndex = Number(args[0]);
            if (cached && message?.is_user
                && (!Number.isInteger(deletedIndex) || deletedIndex > cached.messageIndex)
                && this.matchesSuccessfulRecall(chat, cached.messageIndex, message.mes, message.send_date)) {
                return;
            }
            this.successfulRecall = null;
            await MacroService.refreshEngramCache([], []);
        });
        const refreshStory = async () => {
            if (SettingsManager.get('apiSettings')?.recallConfig?.storyContext?.enabled === false) {return;}
            await MacroService.refreshEngramCache();
        };
        for (const event of [TavernEventType.CHARACTER_MESSAGE_RENDERED, TavernEventType.GENERATION_ENDED,
            TavernEventType.MESSAGE_EDITED, TavernEventType.MESSAGE_SWIPED]) {
            EventBus.on(event, refreshStory);
        }

        this.isInitialized = true;
        Logger.success(LogModule.RAG_INJECT, 'V0.8 Injector 初始化完成');
        console.log('[Injector] ✅ V0.8 Initialized - Listening for GENERATION_AFTER_COMMANDS');
    }

    private recallHistorySignature(chat: STMessage[], messageIndex: number): string {
        // 不包含 extra、处理标记和本轮助手回复，重建消息对象不会改变召回上下文。
        return getEventSource('chat', [0, messageIndex], JSON.stringify(chat.slice(0, messageIndex)
            .map(message => [message.name, message.is_user, message.is_system, message.mes, message.send_date]))).fingerprint;
    }

    private matchesSuccessfulRecall(chat: STMessage[], messageIndex: number, text: string, sendDate?: STMessage['send_date']): boolean {
        const cached = this.successfulRecall;
        return !!cached && cached.chatId === getCurrentChatId() && cached.messageIndex === messageIndex
            && cached.text === text && (cached.sendDate === undefined || cached.sendDate === sendDate)
            && cached.historySignature === this.recallHistorySignature(chat, messageIndex);
    }

    private async applyRecallResult(result: RetrievalResult, isCurrent: () => boolean): Promise<boolean> {
        if (!isCurrent()) {return false;}
        const nodes = result.nodes || [];
        const entities = result.recalledEntities || [];
        await MacroService.refreshCacheWithNodes(nodes, entities, isCurrent);
        if (!isCurrent()) {return false;}
        if (nodes.length > 0 || entities.length > 0) {
            SettingsManager.incrementStatistic('totalRagInjections', 1);
        }
        return true;
    }

    /**
     * 处理 GENERATION_AFTER_COMMANDS 事件
     * 注意：这个函数必须是 async 并被 await，才能阻塞酒馆生成
     */
    private async handleGenerationAfterCommands(
        type: string,
        params: GenerationAfterCommandsParams,
        dryRun: boolean
    ): Promise<void> {
        const epoch = this.generationEpoch;
        const isRetry = type === 'regenerate' || type === 'swipe';
        try {
            // DryRun 模式是预览/计算 token，不需要预处理
            if (dryRun) {
                Logger.debug(LogModule.RAG_INJECT, 'dryRun 模式，跳过');
                return;
            }

            // V0.9.5: 改进的跳过逻辑
            // Quiet/impersonate 始终跳过
            if (type === 'quiet' || type === 'impersonate') {
                Logger.debug(LogModule.RAG_INJECT, `跳过 ${type} 类型生成`);
                return;
            }

            // 防止重入（同一次生成可能触发多次）
            if (this.isProcessing) {
                Logger.debug(LogModule.RAG_INJECT, '正在处理中，跳过重复调用');
                return;
            }

            // V1.5 取消不安全的全局内部锁，改为精准载荷匹配
            // 如果事件带有 `_engram_internal` (理想状态)
            if (params._engram_internal) {
                Logger.debug(LogModule.RAG_INJECT, '检测到内部请求，跳过预处理');
                return;
            }

            // JS-Slash-Runner 等拦截原生请求后，会手动发一个硬编码的空参数 `{}` 事件。
            // 真实的 SilyTavern 会带有一大堆参数，例如 { automatic_trigger, quiet_prompt, signal, 等... }
            if (type === 'normal' && Object.keys(params).length === 0) {
                Logger.debug(LogModule.RAG_INJECT, '检测到第三方扩展发出的格式化空载荷假事件，直接跳过处理');
                return;
            }

            const chatId = getCurrentChatId();
            if (!chatId) {
                Logger.warn(LogModule.RAG_INJECT, '无有效聊天 ID');
                return;
            }

            // 获取 SillyTavern 上下文
            const context = getSTContext();
            if (!context || !context.chat || context.chat.length === 0) {
                Logger.warn(LogModule.RAG_INJECT, '无法获取聊天上下文');
                return;
            }

            // 找到最后一条用户消息
            // 如果最新消息不是用户消息（例如是系统消息、Thinking消息等），则跳过处理，
            // 严禁往前查找，否则会导致注入到上一轮对话中。
            const {chat} = context;
            const chatLength = chat.length;
            let lastMessageIndex = chatLength - 1;
            // 重新生成替换已有助手回复；缓存失效时以最近的用户问题重新检索。
            if (isRetry) {
                while (lastMessageIndex >= 0 && !chat[lastMessageIndex].is_user) {lastMessageIndex--;}
            }
            const lastMessage = chat[lastMessageIndex];

            // 严格校验：最新消息是否为用户消息
            let userInput = '';
            let targetSource: 'chat' | 'textarea' = 'chat';

            if (lastMessage && lastMessage.is_user) {
                userInput = lastMessage.mes;
            } else {
                // [Strategy 2] Fallback: 尝试读取输入框
                const textarea = document.querySelector('#send_textarea') as HTMLTextAreaElement;
                if (textarea && textarea.value && textarea.value.trim().length > 0) {
                    userInput = textarea.value;
                    targetSource = 'textarea';
                    lastMessageIndex = chatLength;
                    Logger.info(LogModule.RAG_INJECT, '最新消息未入列，使用 Textarea 作为输入源 (Strategy 2)', {
                        preview: userInput.slice(0, 50)
                    });
                } else {
                    Logger.debug(LogModule.RAG_INJECT, '最新消息不是用户消息且输入框为空，跳过预处理', {
                        index: lastMessageIndex,
                        isUser: lastMessage?.is_user
                    });
                    return;
                }
            }

            if (!userInput || userInput.trim().length === 0) {
                Logger.debug(LogModule.RAG_INJECT, '用户输入为空，跳过');
                return;
            }

            let task: { cancel: () => void } | undefined;
            const isCurrent = () => {
                if (epoch !== this.generationEpoch || getCurrentChatId() !== chatId || params.signal?.aborted) {return false;}
                if (task && this.processingTask !== task) {return false;}
                if (targetSource === 'chat') {
                    return getSTContext()?.chat === chat && chat.length === chatLength
                        && chat[lastMessageIndex] === lastMessage && lastMessage.mes === userInput;
                }
                return (document.querySelector('#send_textarea') as HTMLTextAreaElement | null)?.value === userInput;
            };

            // 无论 normal、regenerate 还是 swipe，只要本轮问题和前文未变就复用成功结果。
            // 只刷新宏注入，不再执行预处理、向量检索、重排或类脑轮次更新。
            if (this.matchesSuccessfulRecall(chat, lastMessageIndex, userInput,
                targetSource === 'chat' ? lastMessage.send_date : undefined)) {
                const cached = this.successfulRecall!;
                MacroService.setUserInput(userInput);
                const storyOptions = isRetry ? { throughFloor: lastMessageIndex + 1, persist: false } : undefined;
                await MacroService.refreshEngramCache(cached.eventIds, cached.entityIds, storyOptions, isCurrent);
                if (!isCurrent()) {return;}
                params._engram_processed = true;
                if (targetSource === 'chat') {
                    (lastMessage as any)._engram_processed = true;
                    if (cached.receipt) {recallDecisionDisplay.record(chatId, lastMessage, cached.receipt);}
                } else if (cached.receipt) {
                    recallDecisionDisplay.recordPending(chatId, userInput, cached.receipt);
                }
                Logger.debug(LogModule.RAG_INJECT, `${type} 复用本轮成功召回，仅重试模型生成`);
                return;
            }
            this.successfulRecall = null;
            const wasProcessed = Boolean((lastMessage as any)?._engram_processed);

            // 获取配置
            let apiSettings, recallConfig, preprocessorConfig;
            try {
                apiSettings = SettingsManager.get('apiSettings');
                recallConfig = apiSettings?.recallConfig || DEFAULT_RECALL_CONFIG;

                if (!preprocessor) {
                    throw new Error('Preprocessor service is undefined');
                }
                preprocessorConfig = preprocessor.getConfig();
            } catch (configError) {
                Logger.error(LogModule.RAG_INJECT, '配置获取失败', configError);
                throw configError;
            }

            // 合并日志：仅记录关键信息
            Logger.debug(LogModule.RAG_INJECT, '秋青子开始处理召回', {
                inputLength: userInput.length,
                preprocess: recallConfig.usePreprocessing && preprocessorConfig.enabled,
                recall: recallConfig.enabled,
            });
            // V1.4.1 BUILD: 0717

            // 检查自动触发 (仅当预处理启用时检查 preprocessor 配置，否则视为纯 RAG)
            // V1.4.1: 放宽限制，支持 0 消耗关键词召回独立工作
            const isKeywordOnly = recallConfig.useKeywordRecall && !recallConfig.enabled;
            const shouldTriggerRecall = recallConfig.enabled || isKeywordOnly;
            if (recallConfig.storyContext?.enabled !== false) {
                MacroService.setUserInput(userInput);
                await MacroService.refreshEngramCache(undefined, undefined,
                    isRetry ? { throughFloor: lastMessageIndex + 1, persist: false } : undefined, isCurrent);
                if (!isCurrent()) {return;}
            }

            if (recallConfig.usePreprocessing && preprocessorConfig.enabled && !preprocessorConfig.autoTrigger) {
                Logger.debug(LogModule.RAG_INJECT, '预处理 autoTrigger 未开启');
                // 如果召回也没开启（且不是关键词模式），直接返回
                if (!shouldTriggerRecall) {return;}
            }

            if (!shouldTriggerRecall && !(recallConfig.usePreprocessing && preprocessorConfig.enabled)) {
                Logger.debug(LogModule.RAG_INJECT, '所有功能均未开启，跳过');
                return;
            }

            // 开始处理
            if (this.isProcessing || !isCurrent()) {return;}
            this.isProcessing = true;
            params._engram_processed = true; // 标记 Params 已处理
            if (targetSource === 'chat') {
                // @ts-expect-error
                lastMessage._engram_processed = true; // 标记消息对象已处理 (参考脚本.js)
            }
            // 开始处理（不再重复记录，上面已经有 info 了）

            let finalOutput = userInput;
            const queries: string[] = [];
            let preprocessResult: import('@/modules/preprocessing/types').PreprocessingResult | null = null;
            let decisionReceipt: RecallDecisionReceipt | undefined;
            let appliedResult: RetrievalResult | undefined;
            let completed = false;
            const cancel = () => {
                if (this.processingTask !== task) {return;}
                if (!completed) {
                    delete params._engram_processed;
                    if (targetSource === 'chat') {delete (lastMessage as any)._engram_processed;}
                }
                this.processingTask = null;
                this.isProcessing = false;
            };
            task = { cancel };
            this.processingTask = task;
            params.signal?.addEventListener('abort', cancel, { once: true });

            try {
                if (targetSource === 'chat') {recallDecisionDisplay.clearMessage(lastMessage);}
                // 1. 预处理 (如果启用 且 自动触发开启)
                if (recallConfig.usePreprocessing && preprocessorConfig.enabled && preprocessorConfig.autoTrigger
                    && !(isRetry && wasProcessed)) {
                    try {
                        // 设置用户输入到宏缓存
                        MacroService.setUserInput(userInput);
                        await MacroService.refreshCache();
                        if (!isCurrent()) {return;}

                        preprocessResult = await preprocessor.process(userInput);
                        if (!isCurrent()) {return;}
                        if (!preprocessResult.success && preprocessResult.error === '用户取消') {return;}

                        const decision = preprocessResult.recallDecision
                            ?? regexProcessor.captureTag(preprocessResult.rawOutput || '', 'recall_decision');
                        if (preprocessResult.success && decision) {
                            decisionReceipt = {
                                decision,
                                status: 'not_applied',
                                events: 0,
                                detail: !Array.isArray(preprocessResult.agenticRecalls) ? '召回决策格式无效，未作为 Agentic 决策应用。'
                                    : !recallConfig.useAgenticRAG ? '召回决策已解析，但 Agentic 召回未启用。'
                                    : '召回决策已解析，尚未应用。',
                            };
                        }

                        if (preprocessResult.success && preprocessResult.output) {
                            const cleanedOutput = regexProcessor.process(preprocessResult.output, 'output');
                            Logger.success(LogModule.RAG_INJECT, '预处理完成', {
                                outputLength: preprocessResult.output.length,
                            });
                            // 根据模板的注入模式决定如何组合
                            const template = SettingsManager.getPromptTemplateById(preprocessorConfig.templateId);
                            const mode = template?.injectionMode || 'replace';

                            if (cleanedOutput.trim()) {
                                if (mode === 'append') {
                                    finalOutput = `${userInput}\n\n${cleanedOutput}`;
                                } else if (mode === 'prepend') {
                                    finalOutput = `${cleanedOutput}\n\n${userInput}`;
                                } else {
                                    finalOutput = cleanedOutput;
                                }
                            }

                        } else if (preprocessResult.success && Array.isArray(preprocessResult.agenticRecalls)) {
                            Logger.debug(LogModule.RAG_INJECT, '已获得 Agentic 决策，保留原始用户输入');
                        } else {
                            Logger.warn(LogModule.RAG_INJECT, '预处理未返回有效结果，使用原始输入');
                        }
                        if (preprocessResult.success && preprocessResult.query) {
                            queries.push(preprocessResult.query);
                        }
                    } catch (error) {
                        Logger.warn(LogModule.RAG_INJECT, '⚠️ 预处理失败，降级为普通模式', error);
                        // 降级：不中断，继续后续 RAG
                    }
                }

                // 2. RAG 召回 (如果启用)
                if (!isCurrent()) {return;}
                if (shouldTriggerRecall) {
                    // 回执跟随实际召回，不依赖预处理是否返回模型决策。
                    decisionReceipt ??= { decision: '', status: 'not_applied', events: 0,
                        detail: '本轮召回尚未应用。' };
                    try {
                        let ragHandled = false;
                        let keywordFallback = recallConfig.useAgenticRAG && preprocessResult?.success === true
                            && (!Array.isArray(preprocessResult.agenticRecalls) || preprocessResult.agenticRecalls.length === 0);
                        if (keywordFallback) {
                            if (decisionReceipt) {decisionReceipt.detail = 'Agentic 未产生可用事件决策，执行关键词兜底。';}
                            Logger.info(LogModule.RAG_INJECT, 'Agentic 未产生可用事件决策，执行关键词兜底');
                        }

                        // 只有实际召回事件才算应用；空决策必须先执行关键词兜底。
                        if (recallConfig.useAgenticRAG && preprocessResult?.success
                            && Array.isArray(preprocessResult.agenticRecalls) && preprocessResult.agenticRecalls.length > 0) {
                            try {
                                const agenticResult = await retriever.agenticSearch(
                                    preprocessResult.agenticRecalls, { query: userInput }
                                );
                                if (!isCurrent()) {return;}
                                const accepted = agenticResult.agenticDecisionAccepted ?? agenticResult.nodes.length > 0;
                                if (accepted && agenticResult.nodes.length > 0) {
                                    if (!await this.applyRecallResult(agenticResult, isCurrent)) {return;}
                                    appliedResult = agenticResult;
                                    ragHandled = true;
                                    if (decisionReceipt) {
                                        decisionReceipt.status = 'applied';
                                        Object.assign(decisionReceipt, appliedRecallReceipt(agenticResult));
                                        decisionReceipt.detail = `本轮决策已应用，注入 ${agenticResult.nodes.length} 条事件。`;
                                        const limited = agenticResult.selectionStats?.filteredCounts['超过最终事件数量'] || 0;
                                        if (limited) {decisionReceipt.detail += `按最终事件上限过滤 ${limited} 条。`;}
                                    }
                                    Logger.info(LogModule.RAG_INJECT, 'Agentic 召回决策已应用', {
                                        events: agenticResult.nodes.length,
                                        entities: agenticResult.recalledEntities?.length || 0
                                    });
                                } else {
                                    keywordFallback = true;
                                    if (decisionReceipt) {decisionReceipt.detail = '决策中的事件 ID 无效，未采用该决策。';}
                                    Logger.warn(LogModule.RAG_INJECT, 'Agentic ID 无效，尝试传统检索');
                                }
                            } catch (error) {
                                keywordFallback = true;
                                if (decisionReceipt) {decisionReceipt.detail = 'Agentic 召回失败，未采用该决策。';}
                                Logger.warn(LogModule.RAG_INJECT, 'Agentic 召回失败，尝试传统检索', error);
                            }
                        }

                        if (!isCurrent()) {return;}
                        if (!ragHandled && (recallConfig.enabled || recallConfig.useKeywordRecall)) {
                            let enhancedQueries = queries.length > 0 ? queries : undefined;
                            let recallResult = keywordFallback
                                ? await retriever.search(userInput, enhancedQueries, { keywordFallback: true, mode: 'keyword' })
                                : await retriever.search(userInput, enhancedQueries);
                            if (!isCurrent()) {return;}
                            let retryDetail = '';
                            if (recallResult.nodes.length === 0 && recallConfig.useAgenticRAG
                                && recallConfig.usePreprocessing && preprocessorConfig.enabled && preprocessorConfig.autoTrigger
                                && !(isRetry && wasProcessed)) {
                                retryDetail = recallResult.failureReason
                                    ? '关键词兜底检索失败，已追加一次召回复查。'
                                    : '关键词兜底未命中，已追加一次召回复查。';
                                Logger.info(LogModule.RAG_INJECT, retryDetail);
                                // 首次检索可能已处理实体或被最终预算淘汰的事件；复查不重复推进类脑。
                                const retryOptions = recallResult.brainRoundApplied ? { skipBrainUpdate: true } : {};
                                try {
                                    const retried = await preprocessor.process(userInput, { recallRetry: {
                                        previousDecision: decisionReceipt.decision,
                                        query: enhancedQueries?.join(' ') || userInput
                                    } });
                                    if (!isCurrent()) {return;}
                                    if (!retried.success && retried.error === '用户取消') {return;}
                                    if (retried.success) {
                                        const decision = retried.recallDecision
                                            ?? regexProcessor.captureTag(retried.rawOutput || '', 'recall_decision');
                                        if (decision) {decisionReceipt.decision = decision;}
                                        if (Array.isArray(retried.agenticRecalls) && retried.agenticRecalls.length > 0) {
                                            const result = await retriever.agenticSearch(retried.agenticRecalls,
                                                { query: userInput, ...retryOptions });
                                            if (!isCurrent()) {return;}
                                            if ((result.agenticDecisionAccepted ?? result.nodes.length > 0) && result.nodes.length > 0) {
                                                recallResult = result;
                                                ragHandled = true;
                                            }
                                        }
                                        const query = retried.query?.trim();
                                        if (!ragHandled && query && query !== userInput.trim() && !queries.includes(query)) {
                                            enhancedQueries = [...queries, query];
                                            recallResult = await retriever.search(userInput, enhancedQueries,
                                                { keywordFallback: true, mode: 'keyword', ...retryOptions });
                                            if (!isCurrent()) {return;}
                                        }
                                    }
                                } catch (error) {
                                    if (!isCurrent()) {return;}
                                    Logger.warn(LogModule.RAG_INJECT, '关键词兜底后的召回复查失败，保留本地结果', error);
                                }
                                if (!ragHandled) {keywordFallback = true;}
                            }
                            if (!await this.applyRecallResult(recallResult, isCurrent)) {return;}
                            appliedResult = recallResult;
                            if (decisionReceipt) {
                                decisionReceipt.status = recallResult.failureReason ? 'not_applied'
                                    : ragHandled ? 'applied'
                                        : keywordFallback || decisionReceipt.decision ? 'fallback' : 'applied';
                                Object.assign(decisionReceipt, appliedRecallReceipt(recallResult));
                                decisionReceipt.detail = retryDetail + (recallResult.failureReason
                                    ? `${keywordFallback ? '关键词兜底检索' : '普通检索'}失败：${recallResult.failureReason}`
                                    : ragHandled
                                    ? `召回复查命中，注入 ${recallResult.nodes.length} 条事件。`
                                    : keywordFallback
                                    ? `Agentic 未召回事件，已执行关键词兜底，${recallResult.nodes.length
                                        ? `注入 ${recallResult.nodes.length} 条事件。` : '未命中相关事件。'}`
                                    : decisionReceipt.decision
                                        ? `本轮决策未采用，已使用普通检索，注入 ${recallResult.nodes.length} 条事件。`
                                        : `本轮已执行普通检索，${recallResult.nodes.length
                                            ? `注入 ${recallResult.nodes.length} 条事件。` : '未命中相关事件。'}`);
                                const limited = recallResult.selectionStats?.filteredCounts['超过最终事件数量'] || 0;
                                if (ragHandled && limited) {decisionReceipt.detail += `按最终事件上限过滤 ${limited} 条。`;}
                                if (!recallResult.failureReason && recallResult.nodes.length === 0) {
                                    if (recallResult.skippedReason) {decisionReceipt.detail += recallResult.skippedReason + '。';}
                                    const filtered = Object.entries(recallResult.selectionStats?.filteredCounts || {})
                                        .filter(([, count]) => count > 0).map(([reason, count]) => `${reason} ${count} 条`);
                                    if (filtered.length) {decisionReceipt.detail += `筛选原因：${filtered.join('；')}。`;}
                                    else if (recallResult.keywordIndexStats) {
                                        const { totalEvents, candidateEvents } = recallResult.keywordIndexStats;
                                        decisionReceipt.detail += totalEvents === 0
                                            ? '当前聊天没有可召回的归档事件；未归档常驻事件不在此列表。'
                                            : candidateEvents === 0
                                                ? `已检查 ${totalEvents} 条归档事件，当前输入和增强关键词没有命中。`
                                                : `关键词索引命中 ${candidateEvents} 条候选，但未形成有效事件结果。`;
                                    }
                                }
                            }
                            if (recallResult.failureReason) {
                                Logger.warn(LogModule.RAG_INJECT, '传统召回失败，未应用检索结果', { error: recallResult.failureReason });
                            } else {
                                Logger.info(LogModule.RAG_INJECT, recallResult.nodes.length ? '传统召回结果已应用' : '传统检索已完成，未召回事件', {
                                    events: recallResult.nodes.length,
                                    entities: recallResult.recalledEntities?.length || 0
                                });
                            }
                        }
                    } catch (error) {
                        if (decisionReceipt) {
                            decisionReceipt.status = 'not_applied';
                            decisionReceipt.detail = '本轮检索失败，召回决策未应用。';
                        }
                        Logger.error(LogModule.RAG_INJECT, 'RAG 召回失败', error);
                    }
                }

                if (!isCurrent()) {return;}
                // 生成部分已按输出规则清洗；保留原始用户输入。

                // 3. 更新用户消息 (如果内容发生了变化)
                if (finalOutput !== userInput) {
                    if (targetSource === 'chat') {
                        // 策略1：直接修改消息对象
                        lastMessage.mes = finalOutput;

                        // 触发消息更新事件刷新 UI
                        try {
                            const {eventSource} = context;
                            const eventTypes = context.event_types;
                            if (eventSource && eventTypes?.MESSAGE_UPDATED) {
                                eventSource.emit(eventTypes.MESSAGE_UPDATED, lastMessageIndex);
                                Logger.debug(LogModule.RAG_INJECT, '已触发 MESSAGE_UPDATED 事件');
                            }
                        } catch (error) {
                            Logger.warn(LogModule.RAG_INJECT, '触发 MESSAGE_UPDATED 失败', error);
                        }

                        // 同步清空输入框 (仅当输入框内容仍为旧内容时)
                        try {
                            const textarea = document.querySelector('#send_textarea') as HTMLTextAreaElement;
                            if (textarea && textarea.value === userInput) {
                                textarea.value = '';
                                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                            }
                        } catch {}

                    } else if (targetSource === 'textarea') {
                        // 策略2：修改输入框内容，并尝试修改 params.prompt
                        Logger.debug(LogModule.RAG_INJECT, '回写到 Textarea');
                        try {
                            const textarea = document.querySelector('#send_textarea') as HTMLTextAreaElement;
                            if (textarea) {
                                textarea.value = finalOutput;
                                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                            }
                            // 尝试修改本次生成的 prompt (如果 params 可写)
                            if (params) {
                                // @ts-expect-error
                                params.prompt = finalOutput;
                            }
                        } catch (error) {
                            Logger.warn(LogModule.RAG_INJECT, '回写 Textarea 失败', error);
                        }
                    }
                }
                if (decisionReceipt) {
                    if (preprocessResult?.agenticRetried) {
                        decisionReceipt.detail = '本轮已自动复查一次。' + decisionReceipt.detail;
                    }
                    if (targetSource === 'chat') {
                        recallDecisionDisplay.record(chatId, lastMessage, decisionReceipt);
                    } else {
                        recallDecisionDisplay.recordPending(chatId, finalOutput, decisionReceipt);
                    }
                }
                // 失败不能缓存成成功的空召回，否则重试只会复用失败回执而不再检索。
                completed = shouldTriggerRecall ? appliedResult !== undefined && !appliedResult.failureReason
                    : preprocessResult?.success === true;
                if (completed) {
                    this.successfulRecall = {
                        chatId, messageIndex: lastMessageIndex, text: finalOutput,
                        sendDate: targetSource === 'chat' ? lastMessage.send_date : undefined,
                        historySignature: this.recallHistorySignature(chat, lastMessageIndex),
                        eventIds: appliedResult?.nodes.map(node => node.id),
                        entityIds: appliedResult ? (appliedResult.recalledEntities || []).map(entity => entity.id) : undefined,
                        receipt: decisionReceipt,
                    };
                }

            } finally {
                params.signal?.removeEventListener('abort', cancel);
                if (!completed) {
                    cancel();
                } else {
                    // 仅成功任务延迟解锁；旧任务不能解除重试任务的锁。
                    setTimeout(() => {
                        if (epoch === this.generationEpoch && this.processingTask === task) {
                            this.processingTask = null;
                            this.isProcessing = false;
                        }
                    }, 1000);
                }
            }

        } catch (error: any) {
            if (epoch === this.generationEpoch) {this.isProcessing = false;}
            Logger.error(LogModule.RAG_INJECT, 'handleGenerationAfterCommands 失败', {
                message: error?.message || error,
                stack: error?.stack
            });
            console.error('[Injector] Error:', error);
        }
    }

}

export const injector = new Injector();
