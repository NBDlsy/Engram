# 更新日志 (CHANGELOG)
## [1.5.9] - 2026-12-05
- 新增单个 JSON、多选 JSON 和 ZIP 批量导入；导入前校验格式并预览事件、实体数量，同名库自动另存副本，导入后可通过「合并导入 → 执行穿梭合并」并入当前聊天。
- 导入完整保留记忆、向量及进度，兼容无聊天标识的旧 JSON；逐库事务写入，失败回滚并报告部分失败，排除本机同步确认并重新绑定库标识，文件导入不触发自动上传。
- 穿梭合并改为只读源库快照，不重设源库 schema 或索引；事件与实体在同一事务中合并，避免部分写入。
- 「设置 → 数据 → 全局数据库管理」新增逐库 JSON 导出、勾选及全选批量导出；批量下载一个 ZIP，每个数据库保留独立 JSON 文件。
- 导出复用现有备份格式，包含全部事件、实体、元数据及向量数据，排除本机同步确认记录；只读取已有数据库，不创建、升级或改写数据库，不影响当前聊天连接和同步状态。
- 导出文件名保留聊天名并使用哈希区分特殊字符及大小写碰撞；新增导出进度、错误提示及窄屏布局。

## [1.5.8] - 2026-12-04
- 自动上传改为合并固定时间窗口内的修改，默认间隔 1 分钟，可选择 30 秒或 5 分钟；没有新修改时不上传，持续写入也不会无限推迟同步。旧配置自动采用 1 分钟间隔。
- 同一聊天的上传和下载串行执行，并发上传合并处理；支持浏览器共享锁时协调同源标签页，上传期间产生的修改保留到下一轮上传最新版本。
- 持久化成功同步的版本，跳过重复导出与上传；上传失败保留待同步状态，单次请求最多尝试 3 次，后续自动重试按退避间隔执行。修复恢复丢失备份失败时，旧确认记录阻止重试的问题。
- 普通同步检查只读取元数据，确认需要下载后才读取完整本地快照并保护冲突；修复首个网络分块超过 100 KB 时无谓读取整个记忆库的问题。
- 「立即同步」现在会上传本地更新或恢复服务端更新，绕过自动上传间隔；没有远端备份时可直接建立备份，重复点击不重传相同版本。界面新增待同步、上传中、失败及上次成功同步状态。
- 同步版本与事件、实体及进度元数据在同一事务中提交，回滚时一起撤销，避免延迟更新时间戳导致漏传或错误确认旧快照；检查发现两端均有修改，或时间戳相同但版本不同时，阻止自动覆盖并保留数据，手动同步显示冲突提示。
- 删除聊天时取消排队和正在进行的同步请求，暂停该聊天的后台检查，避免初始化、焦点事件或状态面板轮询重新创建空库；新的本地写入或手动同步可重新启用。
- 兼容现有数据库 schema 与 JSON 备份格式，无需迁移；同步完整保留摘要 summary、结构化字段 structured_kv 和向量数据，本机版本确认记录不写入远端备份。
- 回归验证覆盖 229 项自动化测试和 13 个浏览器场景，包括连续写入、20 个并发上传、上传中修改、失败恢复、删除保护、旧备份兼容，以及桌面和窄屏同步操作。

## [1.5.7] - 2026-12-04
- 正式脚本和样式改为带版本号的文件名，避免升级后继续命中旧版固定地址缓存；保留 index.js/style.css 转发入口供旧清单及外部加载器使用。
- 修复样式补充加载写死 Engram_project 目录的问题，改为相对实际脚本地址加载当前版本样式。
- 界面顶部新增「当前运行版本」，方便区分酒馆管理列表中的版本与实际执行的脚本版本。
- 「选中重复」回调改为必传，列表页始终显示该入口；增加已选中 5 条记录、旧资源缓存和兼容入口的浏览器验证。
- 发布检查增加版本化资源路径、HTML 引用及旧路径转发一致性检查。

## [1.5.6] - 2026-12-04
- 列表视图新增「选中重复」：按来源楼层、层级和内容选出重复副本，核对后可批量删除；优先保留锁定、活跃、已嵌入及较早记录。桌面和窄屏均显示按钮文字。
- 修复总结与实体提取并发更新时覆盖进度；补处理旧楼层不再降低总结进度，保留手动重置能力。
- 相同来源原文重复提取时复用已有事件，跳过重复模型调用；同批重复内容只保存一次，同范围的不同事件继续保留。
- 兼容旧事件数据，新增可选来源标识，无需数据库迁移；保留已有记录的编辑、锁定、归档和向量数据。历史上措辞不同的相似摘要仍需人工核对。
- 修复同步下载覆盖期间新增的本地记忆，覆盖前在事务内检查本地快照及实际下载版本，发生冲突时保留本地数据并提示。
- 角色联动清理改为核对保存的角色标识，避免相近名称误删；归属不明的旧数据库保留。
- 修复文本导入工作流的数据传递、落库与完成状态；无效摘要降级保存原文，部分失败保留已保存内容并报告错误，导入片段作为摘要输入。
- 修复跨聊天的旧请求覆盖宏缓存，恢复独立关键词召回，阻止旧召回结果注入切换后的聊天。
- 发布版本、更新日志与构建产物统一为 1.5.6；安装地址、仓库链接和更新检查来源统一到本仓库 NBDlsy/Engram，更新请求重新验证网络缓存。
- 发布检查新增更新日志首条版本校验；浏览器回归覆盖桌面及窄屏重复选择、批量删除和实际加载版本。

## [1.5.5] - 2026-10-27
- 修复宿主顶栏延迟加载时 Engram 入口被永久跳过，以及界面重绘后入口消失的问题；两个入口共用宿主 DOM 监听并防止重复创建。
- 界面入口与全局悬浮层先于世界书等异步服务注册，避免世界书请求挂起时快捷入口不可用。
- 兼容世界书按钮不直接位于顶栏容器内的结构，避免 insertBefore 异常中断初始化；初始化失败时在控制台输出错误。
- 新增实际发布文件的无头浏览器回归检查，覆盖宿主延迟加载、重绘、嵌套按钮和世界书请求挂起。
- 修复异步总结在聊天切换后串库，以及取消总结仍推进楼层的问题；总结事件与进度改为同一事务提交，失败时整体回滚。
- 为实体提取、精简、批处理和延迟隐藏消息补充聊天归属检查，防止继续操作切换后的聊天。
- 修复已有事件更新不触发自动同步；只在事务成功后更新时间戳，取消和回滚不上传。
- 同步文件改用 SHA-256 聊天标识，避免中文替换及大小写文件系统碰撞；写入前校验备份归属。
- 修复大记忆库被误判为远端无数据，兼容元数据位于末尾的旧文件和跨分块的时间戳。
- 同步兼容说明：有聊天标识的旧备份可自动恢复；无标识旧备份需在「强制下载」中核对预览后确认，恢复后迁移到新文件名并保留原备份。多端需同时升级，新文件不会回写到存在碰撞风险的旧名称。

## [1.5.4] - 2026-10-27
- 修复发布脚本残留 Git 冲突标记导致整个扩展无法加载、主页入口消失的问题，重新生成 dist。
- 新增发布检查：校验脚本语法、Git 冲突标记、清单入口文件与版本一致性，构建完成后自动执行。
- 恢复精简结果归一化，兼容缺少 meta、字符串事件、单个事件对象和旧数据缺失 structured_kv。
- 修复 Dexie 集合误用数组 toReversed 导致冷启动/滚动召回及记忆搜索失败。
- 修复保存解析失败、用户取消修订时异常处理引用未定义变量的问题。
- 恢复模型日志类型归一化和视图兜底，防止打开模型日志时白屏。
- 清理失效的类型错误抑制注释，修正全局模型声明、空值返回、DOM 元素类型与可选开关的类型收窄，通过 TypeScript 类型检查。

## [1.5.3] - 2026-10-27
- 同步插件清单、包版本与构建产物版本为 `1.5.3`。
- LLM 请求的重试配置与实际模型预设统一：优先使用提示词绑定预设，其次使用 `selectedPresetId`，不再误取列表首项。
- 为工作流步骤增加可选的上下文重试配置入口，保留原有静态 `retry` 配置兼容性。
- `Conflict` / HTTP 409 按预设次数进行指数退避重试；`Bad Request` / HTTP 400 不自动重试，避免重复发送无效请求。
- LLM 失败日志记录预设 ID、模型覆盖值、流式开关、采样参数及提示词长度，不记录请求密钥或接口地址；保留原始错误并为 400/409 补充排查提示。
- 修复失败请求重复生成接收日志的问题。空响应检测与重试行为保持不变。
- 诊断限制：`Conflict` 不能直接证明主生成并发，400 的具体原因需查看酒馆服务端完整错误响应；当前自定义 API 仍沿用 OpenAI 兼容协议，未自动改写用户配置或降低 Token 限额。

## [1.5.2] - 2026-09-15
- 修复精简(TrimmerWorkflow)在 `ApplyTrim` 崩溃: `Cannot read properties of undefined (reading 'location')`
  - 新增 `trimNormalizer`，对 LLM 精简结果做 schema 归一化，兼容 `meta` 缺失 / 平铺字段 / 字符串元素 / `location` 为字符串等脏数据
  - 无法解析时回退为原始事件拼接，不再抛 TypeError
- 修复工作流日志模块误标: `WorkflowDefinition` 支持 `logModule`，精简/总结/实体/预处理工作流各自归属正确的日志分类（此前全部记为 RAG/Inject）
- 精简提示词补充 `meta` 包裹层硬约束与输出前校验清单，修正"一个一个"笔误
- 新增 `test/unit/trim-normalizer.test.ts` 覆盖上述脏数据场景
- 新增 `test/integration/trim-workflow.test.ts` 端到端验证：用线上崩溃的完全相同输入跑完整
  TrimmerWorkflow，确认不再抛异常，并校验 keepRecentCount 保留语义
- 修复 `EventTrimmer` 配置优先级: 实例改为只累积 override，修复初始化后持久化设置被缓存的完整
  配置永久遮蔽、改动读不到的问题。新增 `test/unit/trim-config-precedence.test.ts`
- 精简背景概览加上限 (8000 字符)，超限时保留最近部分，避免概览随事件积压线性增长再次撑爆 prompt
- 修复两处 `catch {` 未绑定变量却在块内引用 `e` 的运行时 bug (`SaveEvent` / `UserReview`)。
  后者会导致 `UserCancelled` 抛成 ReferenceError，使用户取消被误判为流程异常
- 新增 `.prettierrc`。此前项目无 prettier 配置，而工作区为 CRLF、prettier 默认按 LF 处理，
  导致 `pnpm run lint` 对全部 249 个文件报错、完全失效。配置后降至 220 个；
  剩余差异为仓库历史风格所致，需一次性全量格式化才能消除（未执行，避免大范围 diff）
- 精简状态新增「已精简条目」(level>=1 数量)。这类事件不会被再次合并、不计入触发阈值，
  却始终占用注入上下文，长期只增不减；先暴露为可观测，便于判断是否需要二级压缩
- 精简改为分批合并: 新增 `TrimConfig.maxEventsPerTrim`（默认 10），积压超限时只合并最老的一批，
  避免一次性把几十条事件塞进 prompt 导致输出过长（崩溃的真正诱因）。设置面板新增对应滑块
- 归一化兜底时会记录 LLM 原始输出的截断快照，便于定位模型跑偏形态
- 精简背景概览去重: `FormatTrimInput` 显式构造 `{{engramSummaries}}`，剔除本次待合并条目，
  修复同一批事件在 prompt 中出现两次（概览区 + 待合并区）导致的长度翻倍
- 合并事件不再一律命名为「精简合并」: `ApplyTrim` 此前把 `structured_kv.event` / `causality`
  写死为 `'精简合并'` / `'Chain'`，导致所有合并条目在记忆流里无法分辨。现改为采用 LLM 给的主题与因果
  （经 `trimNormalizer` 归一化），仅在缺失时回退旧值
- Agentic 索引 `getAgenticIndex()` 的 record 新增 `time_anchor` 属性，让召回裁判能按时间远近判断相关性
  （此前 record 只有 id / event / role / location / causality，模型无从判断"久远"还是"近期"）
- 内置提示词同步: 精简提示词统一 summary 字数要求（原 400-500 与 200-300 自相矛盾），
  并禁止把历法时间改写为"第X天"等相对时间；摘要提示词补上 `time_anchor` 字段与相对时间换算规则；
  召回提示词说明 record 属性构成，新增时间维度决策法则
- 新增 `test/integration/agentic-index.test.ts`，并补充 event / causality 透传相关用例
- 精简结果宽容提取: 模型忘了套 `{"events": [...]}` 外壳（直接吐单个事件对象）或顶层就是数组时，
  `ApplyTrim` 不再抛"无有效的精简结果"，改为按单事件处理；`ParseJson` 遇到 `{"events": {...}}`
  也从"清空为 []"改为"包成数组保留"。真正无可用内容时仍抛错，但会带上原始输出快照便于定位
- 修复「一搜索事件整个视图就崩」: `filterEvents` 里 `kv.event?.toLowerCase()` 假设字段是字符串，
  而库里存在被写成数字/数组的 `structured_kv.event`（`TypeError: n.event?.toLowerCase is not a function`）。
  该分支仅在有搜索词时才执行，所以表现为"不搜索没事、一搜索就崩"。新增 `toText` 统一容错，
  `filterEntities` 同样处理
- 修复 Agentic 索引构建失败 (`e.replaceAll is not a function`): `escapeXml` 与列表字段未做类型容错，
  非字符串（数字/对象）或"写成字符串的数组字段"（`"王城".join` 不存在）都会抛错，导致整个索引为空
- 渲染异常不再"哑巴失败": `ErrorBoundary` 现在把错误同步写入 Engram 开发者日志
  （含事件 id、错误消息、截断的组件栈），占位卡片也直接显示错误原因。
  此前只 `console.error`，日志面板查不到，用户只能看到一句"组件加载失败"无从下手
- `EventCard` 对缺失 `significance_score` 的事件兜底（此前 `toFixed` 会让整张卡片渲染失败）
- 修复大幕动画导致的「界面变透明、完全无法操作」死锁:
  `CurtainOverlay` 把 onCovered / onReveal / onComplete 直接放进 effect 依赖，父组件每次 setState
  都会换掉回调身份 → effect 重跑 → `ctx.revert()` 掐断正在播放的 GSAP 时间线 → onComplete 永不触发。
  结果停在「内容已卸载 + pointer-events:none」的状态，界面只剩透明外壳且点不动。
  改为用 ref 持有回调（依赖收敛为 mode/direction/hostColor），并在 MainLayout 加生命周期看门狗：
  开幕/闭幕超过 2.5s 未结束则强制推进到终态；关闭请求增加日志记录
- 修复「记忆编辑中搜索事件时整个界面变透明、完全无法操作」:
  列表使用 `GroupedVirtuoso` 虚拟化，搜索过滤后组件可能带着**旧的分组索引**回调
  `groupContent` / `itemContent`，原先未判空 → `group` 为 undefined 直接抛错 →
  整棵 React 树卸载（界面只剩透明外壳，点什么都没反应）。已对两处索引取用加判空
- 稳定性: `EventCard` 对缺失 `structured_kv` / `summary` 的脏数据兜底（此前同样会渲染失败）；
  `App` 层补 `ErrorBoundary`，任何视图的渲染异常只显示错误提示，不再让界面整体消失
- `ParseJson` 解析失败时输出原始快照（详见下条）
- Agentic 召回自愈: `BuildPrompt` 检测到召回模板未使用 `{{engramIndex}}` 时自动补挂索引并告警。
  此前用户把数据源换成纯摘要宏后，模型看不到事件 ID，召回会静默失效（日志仅一行"无有效事件"）
- 内置摘要提示词改用中性客观的用词准则（替换原"情境化用词"，后者会引导模型对亲密剧情做情感润色，
  与"忠实记录"冲突），并新增 `<context_injection>` 段统一注入角色卡/世界书/历史摘要/图谱，
  消除 userPromptTemplate 与系统提示词的重复宏注入
- 新增脏数据净化层 `src/data/utils/sanitize.ts`，并把净化放到**读取数据库的唯一出口**
  (`getAllEvents` / `getAllEntities`)。此前是在每个消费点补 `?.`，漏一个就整块白屏——
  搜索崩溃修完一轮又冒出下一处就是这个原因。现在 `EventNode` / `EntityNode` 出库即保证
  `summary` 为字符串、`structured_kv` 六字段形状合法、`timestamp` 为有限数字。
  被判定不可用的记录会写进开发者日志，而不是静默消失
- UI 侧同步收敛到净化层（防御第二道）:
  `streamProcessors`（搜索/分组/排序）、`EventCard`、`EntityCard`、`EventEditor`、
  `EntityEditor`、`SummaryReview`、`RecallDecisionModal`、`RecallLog`。
  典型修复: `role` 写成字符串时 `kv.role.length > 0` 成立但 `.join` 不存在 → 整块视图崩；
  `entity.name` 非字符串时 `localeCompare` 不存在 → 按名排序崩
- 搜索范围扩大: 现在也会匹配 `time_anchor` / `causality` / `location` / `logic`，
  此前只查 summary / event / role
- 新增 `test/unit/sanitize.test.ts`（6 例），覆盖数字型 event、字符串型 location、缺失 structured_kv、
  非对象记录丢弃等场景
- 修复 `ApplyTrim: 无有效的精简结果` 的另一种成因: 模型完全无视 trim 契约，吐出
  `{"event": ..., "date": ..., "description": ..., "role": ..., "location": ...}`
  —— 既无 `events` 外壳也无 `meta`/`summary`，旧的「像不像事件」判定（只看 summary / meta）
  直接漏掉并把内容完整可用的结果判为无效。
  `ApplyTrim` 改为命中任一事件字段即认；`trimNormalizer` 新增别名映射
  （正文 summary→description→content→text，时间 time_anchor→date→datetime→time_range，
  主题 event→title→topic），并去掉模型爱挂在主题后面的括号解释（否则会变成超长卡片标题）。
  `trim.yaml` 增加「字段名禁令」，明确 `date` / `description` 等写法属违约
- 修复「精简却产出召回格式」: 模型返回 `{"recalls":[{id,date,score,reason}]}`，
  现象是 `ApplyTrim: 无有效的精简结果`，看起来像脏数据，实则是**设置里 id=builtin_trim 的模板
  被换成了召回模板的内容**（用户模板按 id 覆盖内置，BuildPrompt 无法分辨）。
  现在在**发请求之前**做契约守卫：精简模板若要求输出 recalls 而不含 trim 契约，
  自动回退内置版本并打 ERROR 提示去重置；`ApplyTrim` 命中 recalls 时报错文案直接点明原因。
  `BuildPrompt` 另加一条 debug 日志，记录实际解析到的模板 id / 名称 / 是否内置，便于自查
- 修复 `TrimmerWorkflow` 分类值写错: `category: 'trimming'` 不在 `PromptCategory` 枚举里
  （正确值是 `'trim'`），一旦调用方没传 templateId，按分类解析会查不到任何模板
- 修复「打开模型日志 → 组件加载失败 / Cannot read properties of undefined (reading 'color')」:
  `ModelLog` 用 `TYPE_LABELS[sent.type].color` 取样式，而 `type` 存了契约外的值 ——
  `EventTrimmer` 一直传 `logType: 'trimming'`（正确值是 `'trim'`），
  `LlmRequest` 的默认值 `'generation'` 同样不在 `MODEL_LOG_TYPES` 里。
  精简一跑就会写入这种条目，于是模型日志视图一打开就崩。
  三处修复: `ModelLogger` 新增 `normalizeLogType`（写入即归一，'trimming'→'trim'、
  'generation'→'other'）、`ModelLog` 视图兜底回「其他」、`EventTrimmer` 与 `LlmRequest` 改正传参。
  新增 `test/unit/model-log-type.test.ts`（5 例）
- 性能: `EventTrimmer.getStatus()` 统计「已精简条目」(level>=1) 改用 level 索引
  `db.events.where('level').aboveOrEqual(1).count()`，不再 `getAllEvents()` 拉全表再过滤。
  新增 `MemoryStore.countCompressedEvents()`。实测 3000 条事件下 **48.5ms → 1.0ms**（约 48 倍），
  且旧写法随事件数线性增长。索引不可用时自动回退全表扫描并告警。
  新增 `test/integration/compressed-count.test.ts`（3 例，含与旧口径的一致性比对）
- 测试: 新增 `test/unit/build-prompt-trim-guard.test.ts`（4 例）；
  `test/setup.ts` 补最小 `document` 桩，消除 SyncService / StopGeneration 在 node 环境下的
  无关 unhandled rejection 噪音（此前刷屏，会掩盖真实失败）


## [1.5.1] - 2026-04-22
修复css bug


## [1.5.0] - 2026-04-22
更新各项依赖到新版,包括vite 8,react 19,tailwind 4,zustand 5等
