
import type { RecallConfig, RerankConfig } from '@/config/types/rag';
import { DEFAULT_RECALL_RECEIPT_WIDTH, MIN_RECALL_RECEIPT_WIDTH, MAX_RECALL_RECEIPT_WIDTH, normalizeRecallReceiptWidth } from '@/config/types/rag';
import { DEFAULT_BRAIN_RECALL_CONFIG } from '@/config/types/defaults';
import { Switch } from '@/ui/components/core/Switch';
import { NumberField } from '@/ui/components/form/FormComponents';
import { recallDecisionDisplay } from '@/ui/services/RecallDecisionDisplay';
import { AlertTriangle, BrainCircuit, Database, Layers, Network, RotateCcw, Search, Sliders, Sparkles, Zap } from 'lucide-react';
import React from 'react';

interface RecallConfigFormProps {
    config: RecallConfig;
    onChange: (config: RecallConfig) => void;
    /** Rerank 配置（用于业务参数） */
    rerankConfig?: RerankConfig;
    onRerankChange?: (config: RerankConfig) => void;
}

export const RecallConfigForm: React.FC<RecallConfigFormProps> = ({ config, onChange, rerankConfig, onRerankChange }) => {

    // 更新配置的辅助函数
    const updateConfig = (updates: Partial<RecallConfig>) => {
        const newConfig = { ...config, ...updates };
        onChange(newConfig);
    };
    const keywordEnabled = config.useKeywordRecall !== false;
    const vectorEnabled = Boolean(config.enabled && config.useEmbedding);
    const canRerank = !config.useAgenticRAG && (config.useEmbedding || (keywordEnabled && config.enableEventKeyword !== false));

    return (
        <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-500">
            {/* 总开关 */}
            <div className="bg-secondary/20 p-4 rounded-lg border border-border/50">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className={`p-2 rounded-md ${config.enabled ? 'bg-primary/20 text-primary' : 'bg-muted text-muted-foreground'}`}>
                            <Network size={20} />
                        </div>
                        <div>
                            <div className="font-medium">启用 RAG 召回系统</div>
                            <div className="text-xs text-muted-foreground">即使未启用，配置也会被保存</div>
                        </div>
                    </div>
                    <Switch
                        checked={config.enabled}
                        onChange={(val) => updateConfig({ enabled: val })}
                    />
                </div>
            </div>

            <div className="p-4 rounded-lg border border-border/50 bg-card">
                <div className="flex items-center justify-between gap-4">
                    <div>
                        <label htmlFor="engram-recall-receipt-toggle" className="text-sm font-medium">显示召回回执</label>
                        <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                            在聊天中显示关键词、普通检索和 Agentic 的处理状态及最终召回列表，可沿用“回忆录”显示正则；关闭只隐藏展示，召回仍正常执行。
                        </p>
                    </div>
                    <Switch id="engram-recall-receipt-toggle" checked={config.showRecallReceipt ?? true}
                        onChange={showRecallReceipt => updateConfig({ showRecallReceipt })} />
                </div>
                <div className="mt-4 pt-3 border-t border-border/30" data-testid="recall-receipt-width-setting"
                    onBlur={() => {
                        const width = normalizeRecallReceiptWidth(config.recallReceiptWidth);
                        updateConfig({ recallReceiptWidth: width });
                        recallDecisionDisplay.previewWidth(width);
                    }}>
                    <NumberField label="召回面板宽度" suffix="px"
                        min={MIN_RECALL_RECEIPT_WIDTH} max={MAX_RECALL_RECEIPT_WIDTH} step={10}
                        value={Number.isFinite(config.recallReceiptWidth) ? config.recallReceiptWidth! : DEFAULT_RECALL_RECEIPT_WIDTH}
                        onChange={recallReceiptWidth => {
                            updateConfig({ recallReceiptWidth });
                            recallDecisionDisplay.previewWidth(recallReceiptWidth);
                        }}
                        description="默认 520px。也可直接拖动聊天卡片右边缘，松开后自动保存；超出消息区域时自动收窄。" />
                </div>
            </div>

            {/* 核心策略 */}
            <div className="space-y-4">
                <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wider px-1">
                    召回策略配置
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* 关键词召回 (0 消耗) */}
                    <div className={`p-4 rounded-lg border transition-all ${config.useKeywordRecall ? 'bg-primary/5 border-primary/30' : 'bg-card border-border/50 hover:border-border'}`}>
                        <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 text-sm font-medium">
                                <Search size={16} className={config.useKeywordRecall ? 'text-primary' : 'text-muted-foreground'} />
                                关键词召回 (Keyword)
                            </div>
                            <Switch
                                checked={config.useKeywordRecall ?? true}
                                onChange={(val) => updateConfig({ useKeywordRecall: val })}
                            />
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed italic">
                            本地匹配人物、地点和事件主题，<span className="text-amber-500/80 font-medium">检索不调用 API</span>。
                        </p>
                        {config.useKeywordRecall && (
                            <div className="mt-3 pt-3 border-t border-primary/10 grid grid-cols-2 gap-4">
                                <div className="flex items-center justify-between">
                                    <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-tight">检索实体</span>
                                    <Switch
                                        checked={config.enableEntityKeyword ?? true}
                                        onChange={(val) => updateConfig({ enableEntityKeyword: val })}
                                    />
                                </div>
                                <div className="flex items-center justify-between">
                                    <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-tight">检索事件</span>
                                    <Switch
                                        checked={config.enableEventKeyword ?? true}
                                        onChange={(val) => updateConfig({ enableEventKeyword: val })}
                                    />
                                </div>
                            </div>
                        )}
                        {config.useKeywordRecall && !config.useEmbedding && !config.useAgenticRAG && !config.enableEntityKeyword && !config.enableEventKeyword && (
                            <p className="text-[10px] text-yellow-500 mt-2 flex items-center gap-1">
                                <AlertTriangle size={10} /> 关键词已开启但无生效项目
                            </p>
                        )}
                        {config.useKeywordRecall && !config.useEmbedding && !config.useAgenticRAG && (config.enableEntityKeyword || config.enableEventKeyword) && (
                            <p className="text-[10px] text-primary mt-2 flex items-center gap-1">
                                <Zap size={10} /> 当前处于纯 0 消耗模式
                            </p>
                        )}
                    </div>

                    {/* Agentic RAG */}
                    <div className={`p-4 rounded-lg border transition-all overflow-hidden ${config.useAgenticRAG ? 'bg-primary/5 border-primary/30' : 'bg-card border-border/50 hover:border-border'}`}>
                        <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 text-sm font-medium">
                                <Zap size={16} className={config.useAgenticRAG ? 'text-primary' : 'text-muted-foreground'} />
                                Agentic RAG
                            </div>
                            <Switch
                                checked={config.useAgenticRAG}
                                onChange={(val) => updateConfig({ useAgenticRAG: val, useEmbedding: val ? false : config.useEmbedding })}
                            />
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed break-words">
                            LLM 裁判式召回：精准选出档案 ID，跳过向量检索。产生 Token 消耗。
                        </p>
                    </div>

                    {/* 向量检索 */}
                    <div className={`p-4 rounded-lg border transition-all ${config.useEmbedding ? 'bg-primary/5 border-primary/30' : 'bg-card border-border/50 hover:border-border'}`}>
                        <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 text-sm font-medium">
                                <Database size={16} className={config.useEmbedding ? 'text-primary' : 'text-muted-foreground'} />
                                向量检索 (Embedding)
                            </div>
                            <Switch
                                id="engram-vector-recall-toggle"
                                checked={config.useEmbedding}
                                onChange={(val) => updateConfig({ useAgenticRAG: val ? false : config.useAgenticRAG, useEmbedding: val })}
                            />
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            使用语义向量匹配历史事件，RAG 的核心能力。产生 Token 消耗。
                        </p>
                    </div>

                    {/* 预处理增强 */}
                    <div className={`p-4 rounded-lg border transition-all ${config.usePreprocessing ? 'bg-primary/5 border-primary/30' : 'bg-card border-border/50 hover:border-border'}`}>
                        <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 text-sm font-medium">
                                <BrainCircuit size={16} className={config.usePreprocessing ? 'text-primary' : 'text-muted-foreground'} />
                                LLM 预处理增强
                            </div>
                            <Switch
                                checked={config.usePreprocessing}
                                onChange={(val) => updateConfig({ usePreprocessing: val })}
                            />
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            使用 LLM 优化用户输入。产生 Token 消耗。
                        </p>
                    </div>

                    {/* Rerank 重排序 */}
                    <div className={`p-4 rounded-lg border transition-all ${config.useRerank ? 'bg-primary/5 border-primary/30' : 'bg-card border-border/50 hover:border-border'}`}>
                        <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 text-sm font-medium">
                                <Layers size={16} className={config.useRerank ? 'text-primary' : 'text-muted-foreground'} />
                                Rerank 重排序
                            </div>
                            <Switch
                                checked={config.useRerank}
                                disabled={!canRerank}
                                onChange={(val) => updateConfig({ useRerank: val })}
                            />
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            可选的相关性修正；关闭时仍使用完整的本地排序。调用重排 API。
                            {!canRerank && <span className="text-yellow-500 mt-1 text-[10px] flex items-center gap-1"><AlertTriangle size={10} /> 请启用向量或关键词事件检索；Agentic 使用模型裁决</span>}
                        </p>
                    </div>
                </div>
            </div>

            {/* 实体召回说明 */}
            <div className="bg-amber-500/5 border border-amber-500/20 p-3 rounded-md">
                <p className="text-[10px] text-amber-500/90 leading-relaxed flex items-start gap-1.5">
                    <Sparkles size={12} className="shrink-0 mt-0.5" />
                    <span>
                        💡 <strong>提示：</strong>实体按名称和别名匹配，可补充一层关系背景。直接命中优先于关联实体；关闭向量和重排也能使用。
                    </span>
                </p>
            </div>

            {/* 高级参数 */}
            <fieldset disabled={!vectorEnabled} data-testid="engram-vector-recall-parameters"
                className="min-w-0 grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-border/30 disabled:opacity-50">
                <NumberField
                    label="初筛数量 (Top-K)"
                    description="仅用于向量检索，保留达到相似度阈值的前 K 个事件"
                    min={1}
                    max={100}
                    value={config.embedding?.topK ?? 20}
                    onChange={(val) => updateConfig({
                        embedding: {
                            minScoreThreshold: config.embedding?.minScoreThreshold ?? 0.3,
                            topK: val
                        }
                    })}
                />

                <NumberField
                    label="相似度阈值"
                    description="仅过滤向量候选，不影响关键词召回 (0.0 - 1.0)"
                    min={0}
                    max={1}
                    step={0.05}
                    value={config.embedding?.minScoreThreshold ?? 0.3}
                    onChange={(val) => updateConfig({
                        embedding: {
                            minScoreThreshold: val,
                            topK: config.embedding?.topK ?? 20
                        }
                    })}
                />
            </fieldset>
            <p className="text-xs text-muted-foreground">开启 RAG 和向量检索后才能调整这两项。自动嵌入控制记忆向量的生成，关闭后仍可检索已有或手动生成的向量；查询仍需要向量模型。</p>

            <div className="space-y-4 pt-4 border-t border-border/30">
                <h3 className="text-sm font-medium">关键词候选与关系联想</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <NumberField label="关键词事件候选" description="本地排序后保留的事件 TopK" min={0} max={200}
                        value={config.keywordTopK?.events ?? 50}
                        onChange={val => updateConfig({ keywordTopK: { entities: config.keywordTopK?.entities ?? 30, events: val } })} />
                    <NumberField label="实体候选" description="直接命中与关联实体的共同上限" min={0} max={100}
                        value={config.keywordTopK?.entities ?? 30}
                        onChange={val => updateConfig({ keywordTopK: { events: config.keywordTopK?.events ?? 50, entities: val } })} />
                </div>
                <div className="flex items-center justify-between gap-3">
                    <span className="text-sm">补充一层关联实体</span>
                    <Switch checked={config.relationRecall?.enabled ?? true}
                        onChange={enabled => updateConfig({ relationRecall: { ...config.relationRecall, enabled } })} />
                </div>
                {config.relationRecall?.enabled !== false && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <NumberField label="每个实体的关联上限" description="优先选择与本轮关系需求有关的目标" min={0} max={10}
                            value={config.relationRecall?.perEntityLimit ?? 2}
                            onChange={perEntityLimit => updateConfig({ relationRecall: { ...config.relationRecall, perEntityLimit } })} />
                        <NumberField label="关联实体总上限" description="所有可靠命中共同补充的实体数量" min={0} max={30}
                            value={config.relationRecall?.totalLimit ?? 5}
                            onChange={totalLimit => updateConfig({ relationRecall: { ...config.relationRecall, totalLimit } })} />
                    </div>
                )}
            </div>

            <div className="space-y-4 pt-4 border-t border-border/30">
                <div className="flex items-center justify-between gap-3">
                    <label htmlFor="engram-final-recall-budget-toggle" className="text-sm font-medium">最终召回预算</label>
                    <Switch id="engram-final-recall-budget-toggle" checked={config.selection?.enabled !== false}
                        onChange={enabled => updateConfig({ selection: { ...config.selection, enabled } })} />
                </div>
                <p className="text-xs text-muted-foreground">控制额外召回的详情。Agentic 同样遵守最终事件上限，按模型评分保留；有效 Agentic 事件继续绕过类脑、相关性和 Token 淘汰。数量和 Token 填 0 表示不限制。</p>
                <p className="text-xs text-muted-foreground">关闭后保留上游检索与类脑结果，跳过本阶段的数量、Token、相关性阈值及重复内容筛选。</p>
                {config.selection?.enabled !== false && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <NumberField label="最终事件上限" description="额外事件数量；Agentic 也按此上限截断" min={0} max={100}
                        value={config.selection?.eventLimit ?? 12}
                        onChange={eventLimit => updateConfig({ selection: { ...config.selection, eventLimit } })} />
                    <NumberField label="最终实体上限" description="额外展示详细设定的实体数量" min={0} max={100}
                        value={config.selection?.entityLimit ?? 8}
                        onChange={entityLimit => updateConfig({ selection: { ...config.selection, entityLimit } })} />
                    <NumberField label="召回 Token 预算" description="事件和实体详情共用；无宿主计数时为估算" min={0} max={64000} step={500}
                        value={config.selection?.maxTokens ?? 4000}
                        onChange={maxTokens => updateConfig({ selection: { ...config.selection, maxTokens } })} />
                    <NumberField label="最终相关性阈值" description="过滤弱相关候选；Agentic 事件沿用模型选择" min={0} max={1} step={0.05}
                        value={config.selection?.minScore ?? 0.3}
                        onChange={minScore => updateConfig({ selection: { ...config.selection, minScore } })} />
                    {config.useRerank && (
                        <NumberField label="重排辅助权重" description="最多 0.3；填 0 保持本地排序" min={0} max={0.3} step={0.05}
                            value={config.rerankWeight ?? 0.15}
                            onChange={rerankWeight => updateConfig({ rerankWeight })} />
                    )}
                </div>
                )}
            </div>

            {/* 类脑召回系统 (V0.9.5 实验性) */}
            <div className="space-y-4 pt-4 border-t border-border/30">
                <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-medium">剧情时间与事项状态</h3>
                    <Switch checked={config.storyContext?.enabled ?? true}
                        onChange={enabled => updateConfig({ storyContext: { ...config.storyContext, enabled } })} />
                </div>
                <p className="text-xs text-muted-foreground">依据实际消息维护时间、场景和约定状态；未来计划不推进日期，编辑或换回复后重新校验。无需额外模型 API。</p>
                <NumberField label="状态事项展示上限" description="注入相关事项和消息依据的最大数量" min={0} max={30}
                    value={config.storyContext?.maxItems ?? 8}
                    onChange={maxItems => updateConfig({ storyContext: { ...config.storyContext, maxItems } })} />
                <div className="flex items-center justify-between gap-3">
                    <span className="text-sm">Agentic 完整目录模式</span>
                    <Switch checked={config.agenticIndex?.mode === 'full'}
                        onChange={full => updateConfig({ agenticIndex: { ...config.agenticIndex, mode: full ? 'full' : 'adaptive' } })} />
                </div>
                <p className="text-xs text-muted-foreground">关闭时所有模板均遵守目录数量和 Token 预算；支持协议的模板可明确补查一次，不支持的模板在当前目录中选择。只有手动开启才使用完整目录。</p>
                {config.agenticIndex?.mode !== 'full' && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <NumberField label="Agentic 目录记录上限" description="目录候选数量；0 表示不限制数量" min={0} max={2000}
                            value={config.agenticIndex?.maxRecords ?? 200}
                            onChange={maxRecords => updateConfig({ agenticIndex: { ...config.agenticIndex, maxRecords } })} />
                        <NumberField label="Agentic 目录 Token 预算" description="仅控制目录；0 表示不限制，非原生计数时为估算" min={0} max={64000} step={500}
                            value={config.agenticIndex?.maxTokens ?? 6000}
                            onChange={maxTokens => updateConfig({ agenticIndex: { ...config.agenticIndex, maxTokens } })} />
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-xs">允许一次显式补查</span>
                            <Switch checked={config.agenticIndex?.allowLookup ?? true}
                                onChange={allowLookup => updateConfig({ agenticIndex: { ...config.agenticIndex, allowLookup } })} />
                        </div>
                    </div>
                )}
            </div>

            <div
                className={`space-y-4 pt-4 border-t border-border/30 relative transition-all duration-300 ${config.brainRecall?.enabled
                    ? 'pl-4 border-l-2 border-l-primary'
                    : ''
                    }`}
            >

                <div className="relative">
                    <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <div
                                className={`p-1.5 rounded-md transition-colors ${config.brainRecall?.enabled
                                    ? 'bg-primary/20 text-primary'
                                    : 'bg-muted text-muted-foreground'
                                    }`}
                            >
                                <BrainCircuit size={16} />
                            </div>
                            <h3
                                className={`text-sm font-medium uppercase tracking-wider transition-all ${config.brainRecall?.enabled
                                    ? 'text-primary'
                                    : 'text-muted-foreground'
                                    }`}
                            >
                                类脑召回
                            </h3>
                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium border ${config.brainRecall?.enabled
                                ? 'bg-yellow-500/10 text-yellow-500 border-yellow-500/30'
                                : 'bg-muted text-muted-foreground border-transparent'
                                }`}>
                                实验性功能,不保证更好的召回效力
                            </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-2">
                        <button type="button" aria-label="恢复类脑默认参数"
                            title="恢复默认参数，保留类脑当前启用状态"
                            onClick={() => updateConfig({ brainRecall: { ...DEFAULT_BRAIN_RECALL_CONFIG, enabled: config.brainRecall?.enabled ?? false } })}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground">
                            <RotateCcw size={12} />恢复默认参数
                        </button>
                        <Switch id="engram-brain-recall-toggle"
                            checked={config.brainRecall?.enabled ?? false}
                            onChange={(val) => updateConfig({
                                brainRecall: { ...DEFAULT_BRAIN_RECALL_CONFIG, ...config.brainRecall, enabled: val },
                            })}
                        />
                        </div>
                    </div>
                    <p className="text-xs text-muted-foreground mt-2 pl-8 leading-relaxed">
                        模拟人脑记忆机制：强化、衰减、竞争淘汰、上下文感知。
                        <span className="opacity-70 ml-1">替代旧版黏性系统。</span>
                        已入选的有效 Agentic 事件和锁定记录直接保留，不占普通候选的类脑竞争容量。
                    </p>
                </div>

                {config.brainRecall?.enabled && (
                    <div className="space-y-6 pt-2 animate-in fade-in slide-in-from-top-2 duration-300">
                        {/* 容量配置 */}
                        <div className="space-y-3 pl-2 border-l-2 border-primary/20 ml-2">
                            <div className="flex items-center gap-2 text-xs text-primary/80 font-medium uppercase tracking-wider">
                                <Layers size={12} />
                                记忆容量
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <NumberField
                                    label="工作记忆"
                                    description="当前轮使用的记忆数量"
                                    min={1}
                                    max={20}
                                    step={1}
                                    value={config.brainRecall.workingLimit}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, workingLimit: val }
                                    })}
                                />
                                <NumberField
                                    label="短期记忆"
                                    description="缓存的记忆总量上限"
                                    min={1}
                                    max={50}
                                    step={1}
                                    value={config.brainRecall.shortTermLimit}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, shortTermLimit: val }
                                    })}
                                />
                            </div>
                        </div>

                        {/* 动态参数 */}
                        <div className="space-y-3 pl-2 border-l-2 border-primary/20 ml-2">
                            <div className="flex items-center gap-2 text-xs text-primary/80 font-medium uppercase tracking-wider">
                                <Zap size={12} />
                                动态参数
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <NumberField
                                    label="强化系数"
                                    description="再次召回时增强"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={config.brainRecall.reinforceFactor}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, reinforceFactor: val }
                                    })}
                                />
                                <NumberField
                                    label="衰减速率"
                                    description="每轮未召回的衰减"
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={config.brainRecall.decayRate}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, decayRate: val }
                                    })}
                                />
                            </div>
                        </div>

                        {/* 上下文感知 */}
                        <div className="space-y-3 pl-2 border-l-2 border-primary/20 ml-2">
                            <div className="flex items-center gap-2 text-xs text-primary/80 font-medium uppercase tracking-wider">
                                <AlertTriangle size={12} />
                                上下文感知
                            </div>
                            <NumberField
                                label="切换阈值"
                                description="当前分/首次分低于此值时重置短期记忆"
                                min={0}
                                max={1}
                                step={0.1}
                                value={config.brainRecall.contextSwitchThreshold}
                                onChange={(val) => updateConfig({
                                    brainRecall: { ...config.brainRecall!, contextSwitchThreshold: val }
                                })}
                            />
                        </div>

                        {/* 进阶调优 (V1.2) */}
                        <div className="space-y-3 pl-2 border-l-2 border-primary/20 ml-2">
                            <div className="flex items-center gap-2 text-xs text-primary/80 font-medium uppercase tracking-wider">
                                <Sliders size={12} />
                                进阶调优 (V1.2)
                            </div>
                            <div className="grid grid-cols-3 gap-4">
                                <NumberField
                                    label="Rerank 门控"
                                    description="Rerank 分数 < 此值不进行强化"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={config.brainRecall.gateThreshold ?? 0.6}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, gateThreshold: val }
                                    })}
                                />
                                <NumberField
                                    label="最大阻尼"
                                    description="单次强化的最大增量限制"
                                    min={0.1}
                                    max={10}
                                    step={0.1}
                                    value={config.brainRecall.maxDamping ?? 3}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, maxDamping: val }
                                    })}
                                />
                                <NumberField
                                    label="Sigmoid 温度"
                                    description="控制强化曲线的陡峭程度 (越小越陡)"
                                    min={0.1}
                                    max={20}
                                    step={0.5}
                                    value={config.brainRecall.sigmoidTemperature ?? 5}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, sigmoidTemperature: val }
                                    })}
                                />
                            </div>
                        </div>

                        {/* 多样性与厌倦 (V1.3) */}
                        <div className="space-y-3 pl-2 border-l-2 border-primary/20 ml-2">
                            <div className="flex items-center gap-2 text-xs text-primary/80 font-medium uppercase tracking-wider">
                                <Sparkles size={12} />
                                多样性与厌倦 (V1.3)
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <NumberField
                                    label="厌倦阈值"
                                    description="连续进入工作记忆多少次触发厌倦"
                                    min={1}
                                    max={20}
                                    step={1}
                                    value={config.brainRecall.boredomThreshold ?? 3}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, boredomThreshold: val }
                                    })}
                                />
                                <NumberField
                                    label="厌倦惩罚"
                                    description="触发厌倦时的额外衰减系数"
                                    min={0}
                                    max={2}
                                    step={0.1}
                                    value={config.brainRecall.boredomPenalty ?? 0.2}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, boredomPenalty: val }
                                    })}
                                />

                                <NumberField
                                    label="新人红利"
                                    description="新记忆条目的初始加成"
                                    min={0}
                                    max={2}
                                    step={0.1}
                                    value={config.brainRecall.newcomerBoost ?? 0.3}
                                    onChange={(val) => updateConfig({
                                        brainRecall: { ...config.brainRecall!, newcomerBoost: val }
                                    })}
                                />
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
