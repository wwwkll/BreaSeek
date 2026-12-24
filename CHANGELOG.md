# BreaSeek 变更历史

> 本文件汇总 BreaSeek 每一期迭代的用户可见变化，从 v2.1 到当前版本。
> 逐轮证据在 `docs/04-迭代记录/`，当前有效结论在 `docs/05-迭代总结/迭代总览.md`。
>
> **版本号含义**：`v主.次` 对应一轮交付。运行标识见 `src/orchestrator.ts#RUNTIME_BUILD`。
>
> **证据边界**：v2.1–v3.29 有逐轮迭代报告与自动化测试基线；v3.30–v3.31 条目来自 git 提交记录，
> 变更内容可核对，无独立迭代报告；v3.32 起恢复独立迭代报告（见下）。

## 一条主线

BreaSeek 始终是**两个模型、一个用户回合**：

- **M1**（执行模型）：当前会话模型，走 Harness 原生 Agent Loop，逐段写出回答，独占工具与原始结果。
- **M2**（创作型规划器）：插件用 `ctx.llm.stream()` 独立调用，只拿到程序重建的精简上下文，决定下一段做什么、是否继续、何时收口。

没有第三个模型、额外 Agent、独立评估器或 M1↔M2 私有通道。所有迭代都在修这条主线的工程可靠性。

---

## v2.1 – v3.29（逐轮迭代报告期）

| 轮次 | 日期 | 主题 | 主要结果 |
|---|---|---|---|
| v2.1 | 11-27 | 运行时修复 | 蓝图穿过计划替换；注入格式；激活路由；异步闸门超时；事件合并；输出预算；终态闩锁 |
| v3.0 | 11-27 | 认知规划升级 | 两阶段复杂度；战略+战术两层；滚动队列与依赖准入；完成度补足；共享认知状态；渐进 bootstrap；用户可见叙事 |
| v3.1 | 11-27 | 动态复杂度与方向 | 第七维知识缺口；初始/剩余复杂度升降级；DIRECT 升级检测；认知方向；收敛护栏与负向清单；统一诊断 |
| v3.2 | 11-27 | 运行时修复与规划精简 | 修复 M2 上下文冻结；证据交付完整性；M2 协议压缩；M1 指令压缩；自适应视野；外部证据要求；项目更名 BreaSeek |
| v3.3 | 11-28 | 接管审计与 P0 研究 | 真实执行链故障定位；诊断重建；自动化验证；明确未做真实模型验收 |
| v3.4 | 11-28 | 运行正确性与协议精简 | F01–F14：评估身份绑定、任务 UPSERT、依赖图校验、恢复覆盖、队列终止、截断连续性、枚举别名、分数尺度、两层关联、事务提交、观察轮次、诊断、约束接线、覆盖/豁免 |
| v3.5 | 11-28 | 执行动线 | 边界请求竞态；上下文裁减；同回合重启；升级接续；搜索时序；战略完成记账；568 项自动化与 13 个冻结 fixture |
| v3.7 | 11-28 | 执行动线收口与阶段验收 | 结构化 checkpoint；队列耗尽必须做全局完成决策；阶段 DONE 以成果覆盖为准；DIRECT 误路由与升级交接 |
| v3.8 | 11-28 | 搜索职责、上下文隔离、FINAL 终止 | 程序查询压缩并本地校验；M2 只收执行状态、完整结果只给 M1；`search_requests` 走 M1 公开工具路径；失败不伪装成研究成功 |
| v3.9 | 11-28 | 终止一致性、独立收敛阀门、批次搜索、历史继承 | 规范目标 ID；完成台账由战略成果重建；FINAL 接受即终态；长度阀门；整批搜索、逐条生命周期；重复证据去重；M2 继承最近 3 轮结构化认知历史 |
| v3.10 | 11-28 | 历史检索、动态综合、连续表达与统一收敛 | 全历史轻量索引、按需批量认知指令；动态关联与反向质疑；统一 85/10/5 长度压力；收敛任务权限 |
| v3.11 | 11-28 | M1/M2 静态前缀与末尾追加 | 顶部静态规则；章节/serial 大纲在底部；M2 旧请求前缀不变；预算耗尽显式新上下文段 |
| v3.12 | 11-28 | 增量接管、运行时一致性、历史继承 | A01–A11：输出绑定与边界必要性复核、流式压力、方向用途、升级依据、M2 搜索决策、1000 字符历史索引及全文轨迹批次分页、DIRECT 归档 |
| v3.13 | 11-29 | 结构化图表与统一风格 | 33 种图型、stdio 服务与回收、Graphviz 注入+包壳、自写时序图、中英文 PNG |
| v3.14 | 11-29 | 通用视觉表达判断 | 以表达价值判断是否绘图；场景示例不封闭，不绑定图型/阶段/数量 |
| v3.15 | 11-29 | M2 标题规划、M1 严格续写 | heading_plan 随任务传递；大节汉字编号、小节数字编号；观察实际正文标题决定续写 |
| v3.16 | 11-29 | M1 自主绘图、大字中英文样式 | 明确必须走插件工具及参数用法；中文 20/14/12、英文 18/12/10.5 pt 加粗 |
| v3.17 | 11-29 | 逐任务可选绘图提醒 | 批准任务续写末尾追加固定提示；M1 自主判断；保留标题与字号 |
| v3.18 | 11-29 | 先调用工具再交付图形 | 续写附 flow 参数示例，工具说明突出流程、因果和依赖关系 |
| v3.19 | 11-29 | 自适应视觉表达与渐进式绘图指南 | 常驻视觉规则压缩；详细指南与逐图型 schema 迁入 `draw_chart_guide` 按需加载 |
| v3.20 | 11-29 | Mermaid 后果说明与逐任务提醒恢复 | 恢复批准任务末尾短提醒；说明 Mermaid 代码块不渲染，只显示源码 |
| v3.21 | 11-29 | 图表反馈、生成后自检与字号层级 | 参数错误一次报全；生成后自检；短文件名；脚注字号层级 |
| v3.22 | 11-29 | 程序识别编号、M1 自主写标题 | 根据本轮提交正文给续写提供编号；M1 自主组织章节 |
| v3.23 | 11-29 | 提示词层禁止用 Mermaid 画图 | 四处措辞统一；作用域限定"用代码块画图"，真实代码照常写代码块 |
| v3.24 | 11-29 | 图表审查后的交付规则 | 检查通过必须交付；不通过先修正重画；确实无法表达才用文字并说明 |
| v3.25 | 11-29 | `publish_chart` 插件贴图 | 模型审查通过后只传 chart_id，插件保存附件并返回原生图片块 |
| v3.26 | 11-29 | `draw_chart` 直接返图，模型二选一 | 工具成功即把图返回给模型；模型只能 `publish_chart()` 发布或重新画；不传 chart_id、不调 read_image、不写路径 |
| v3.27 | 11-29 | 发布图在回复区默认显示 | `conversation.chat.turnTail` 在回答下方渲染发布图；工具行降级为状态文本 |
| v3.28 | 11-29 | 发布图内联、参数容错与重画 | 发布图改为按 `publish_chart` 结果位置显示的 `conversation.chat.node` 节点；常见参数误放自动归一；图错必须重画 |
| v3.29 | 11-29 | 两个视觉工具统一管线 | `draw_chart` 与 `svg_figure` 共用生成 → 模型查看 → `publish_chart()` 发布/重画；两者首次使用先取 `draw_chart_guide` / `svg_figure_guide`；逐小节提醒按表达价值判断 |

---

## v3.30 之后（git 提交记录期）

这一段变更以 git 提交为准，尚未补写独立迭代报告。

### 2026-11-30

**路由重构、视觉管线加固与分图型文档**（`70d4865`，20 文件 +2106/−134）

- **编排**：改为分类器与 M2 共同判定回合路由；修正 M2 曝光措辞；证据不足时允许 M1 原生搜索。
- **视觉**：把 demo 版的布局守卫、图守卫移植进正式代码；时序图改自适应布局；SVG 增加文字重叠拒绝闸；Graphviz 不可用时回退。
- **图表**：为全部 33 种图型补齐按需加载的使用文档（ASCII 草图、选型表、示例、schema）；`draw_chart` 与 `svg_figure` 在未取 guide 前拒绝出图。
- **新增 `web_image` 工具**：按 URL 抓取页面图片（支持多 URL、逐项报错），WebP/SVG 转 PNG，直接作为附件进入对话。
- **提示词**：要求 M1 用 `web_fetch` 打开搜索结果详情页并引用已核实来源，而不是直接采信摘要。

**任务简报按阶段收口**（`b3003d7`，+46/−12）

空队列简报改为跟随战略阶段方向：发散/提炼阶段承诺后续还有更多方向；收敛阶段把完整性判断交给 M1（可不停笔，也可谨慎收口）；定稿阶段说明本段可能是最后一段，必须自身完整。终稿任务保留显式收口指令。后续任务不在简报中点名。

**图幅宽度限制在预览上限内**（`489aeea`，+7/−1）

一条长链决策经 graphviz 以 160 dpi 排版后产出 4161×481 PNG，超过宿主约 4096 px 的预览上限，发布后显示为不可预览。将 graph 类图种的 imshow 画布钳制在 23 英寸（约 3450 px @150 dpi savefig）以内。

### 2026-12-01

**短追问经 M2 路由成长篇编排回答**（`bf9a360`，+26/−6）

长篇编排回答后的"继续"这类短消息，此前会被 `confidentDirect`（得分 0 且 ≤12 字）直接放行为 DIRECT，M2 的快速分类器根本没机会运行，规划器看不到该回合，M1 于是草草回应。`confidentDirect` 现在在上轮已交付长回答（≥2000 字）时不再跳过分类，只有明确的编辑类任务才走这条捷径。分类器的 user message 同时点明被延续回答的目标，M2 才有上下文可判。

**新增思维导图图型（XMind 式放射树）**（`52d2a3d`，+126/−8）

新增 Graphviz 渲染的图型：根节点居中作深色椭圆，分支按子树大小左右辐射（左侧边反向以在根两侧对称），顶层分支取学术配色加浅色填充，边为无箭头曲线。校验树结构：唯一根、每节点单父、无环、全连通。已接入图型枚举、数据 schema、族表、分图型使用指南与宽幅钳制。

**思维导图请求指向新图型**（`32c6a62`，+1/−1）— M1 视觉规则中把思维导图请求路由到新图型。

**思维导图采用 XMind 式分支曲线**（`fbf3430`，+5/−2）— 每条边固定到东/西端口，样条从父节点水平引出再弯入子节点，对齐 XMind 经典分支观感（直角正交与直线路由看起来都不对），替换了此前的 ortho 试验。

**思维导图默认向右展开，放射可选**（`d481ba8`，+37/−26）

对齐用户选定的 XMind 逻辑图观感：根节点在左作深色圆角块配白字，所有分支向右展开（篇幅随内容变长）；`direction='radial'` 保留居中双侧放射。思维导图有了独立数据 schema（`direction LR|radial`），不再复用 graph 的方向枚举，指南文案同步更新。

**思维导图改用自研 tidy-tree 布局，弃用 Graphviz**（`e44d55c`，+283/−112）

Graphviz 把出边固定到同一个端口点，兄弟分支无论间距多大都会在父节点附近重叠。思维导图渲染器改为自算 tidy-tree 布局（每个顶层分支独占一个纵向槽位），用 matplotlib 画 XMind 式三次贝塞尔枝干，边在构造上就不会重叠。分支配色、放射镜像、边标签、虚线边均保留；高瘦图自动收紧排布以留在预览上限内。

**所有插件图片支持缩放查看原图**（`25c7fd5`，client.js +197/−5）

插件发出的图片此前渲染为普通 `<img>`，无法查看细节，而 harness composer 附件可打开全屏原图查看器。客户端现在自绘灯箱（滚轮缩放、拖拽平移、双击复位、Esc/点背景关闭——打包进插件的 harness 灯箱不可 require），接到每张已加载的图表图片上，并接管 `draw_chart`、`svg_figure`、`web_image` 的通用工具行，使这些图片块呈现为可缩放画廊而非扁平 JSON。

**README 围绕架构图重写**（`ec6b35d`，+52/−163）— 架构图移入 `assets/`，README 改为围绕它组织：插件解决什么问题、适合与不适合的场景、沿图讲解架构组件（编排运行层、M2 规划器、M1 执行器、记忆、工具集），再接使用、安装、依赖与配置。删去 mermaid 时序图、模式表与独立能力清单。

**README 增加 M2 规划逻辑图**（`07965e2`，+10/−0）— 在架构总览后加" M2 规划"小节：先发散，再按方向收敛，再全局收敛后 FINAL 交付，长度阀门会冻结进一步发散。

**追问回合要求交付实物而非口头承认**（`9e64582`，+34/−14，后被 `00daa22` 回滚）

短追问经 M2 路由暴露了一个引导错配：长回答后的追问仍收到"新回答"的开场控制，其边界（两句话、不下结论）迫使 M1 只能做两句话的承认——对于"为什么没用工具画这个？"它根本没机会真的画。M2 随后读到那句承认，判定请求已被满足，返回 FINAL 且零任务，于是没有任何重绘、也没有后续章节。

**回滚"追问回合要求交付实物而非口头承认"**（`00daa22`，+14/−34）— 回滚 `9e64582`。

**M2 按已交付实物判定完成，而非口头意图**（`e364a23`，+1/−1）

一个追问"为什么没有用图表工具重画？"被判为 FINAL，因为 M1 的回复承认了问题并描述了正确做法；规划器把这句承认算作满足，重画从未被规划。M2 的完成规则现在要求请求的实物存在于交付中——口头承认或描述做法不算满足。

**在同一回答内承接上一步的推理**（`5f2b413`，+37/−5）

开启思考后模型看不到紧邻上一步的自身推理：harness 会持久化并重放带签名的思考块，但 API 会从上下文剥离跨请求的思考，而一次编排回合内每个章节都是独立请求。流式观察器现在按已提交步骤捕获推理增量，编排器在下一步开始前把上一步的推理作为内部通知消息追加——属前缀追加，不破坏缓存命中。该通知要求 M1 把它当作工作上下文、不要写进最终回答。

### 2026-12-03

**发布一次性且图片不暴露本地文件名**（`e13e057`，+49/−15）

- `src/chart.ts`、`src/figure.ts`：发布动作改为一次性，图表发布后不再重复处理。
- `src/visual-draft.ts`：新增草稿态处理，避免把本地临时文件名带进图片内容或模型可见文本。
- `src/prompts.ts`、`src/orchestrator.ts`、`src/visual.ts`：对应提示词与编排逻辑同步收紧。

**开放问题发散恢复与任务申报式强制额度**（v3.31）

- 根因：收敛门控启用后旧强制发散弧被关闭，而门控的 `alternative_coverage` 只由对比类关键词触发，开放观点问题（"怎么看/如何评价/本质上"）被豁免；叠加多轮提示词压缩删去具体发散素材句，M2 发散能力下降。
- `src/prompts.ts`、`src/complexity.ts`、`src/orchestrator.ts`：分类器新增 `openEnded` 输出并接入门控 `needsAlternatives`；恢复 DIVERGE 素材句（外部来源与具体案例优先），细节剪枝与 exclusions 不得剪掉 DIVERGE 的核心素材（案例、反例、失效条件）。
- `src/orchestrator.ts`：强制门控移到 applyDecision 的 FINAL 接受之前——原位置在"M2 FINAL 接受即终态"分支之后不可达，门控形同虚设；强制章目标要求新具体案例/反例/机制，禁止复述已有观点。
- `src/strategic.ts`、`src/complexity.ts`：强制章额度改由 M2 按任务申报 `strategic_plan.forced_work_budget`（运行时钳制 1–4，缺省 2），不按复杂度写死；HIGH 强制收敛阀门与预算耗尽优先于任何申报额度，防无限发散的控制全部保留。
- 测试：classify C1–C10 全过（新增 C9 开放问题强制发散、C10 有界问题不强制）；offline/sim 失败名单与基线逐条一致（13+4 均为既有失败，无回归）。
- 路由反转：`confidentDirect` 只保留"明确编辑指令"一个快路径，删除"≤12 字无疑问词"琐碎分支与 2000 字延续阈值——祈使式请求（"帮我规划一次去南京的旅程"）与短追问（"详细说说"）不再被代码阀门放行，一律交 M2 分类；分类上下文只要存在上一轮回答就带上其目标，供 M2 判断延续意图。
- 接管覆盖核对：接管且尚无已执行章节时，checkpoint 强制 M2 逐任务核对已交付回答——保留的任务必须指明延伸的已交付小节与新增判断，已覆盖的任务带理由取消，无缺口则 FINAL；修复"M1 直答完成后 M2 接管重复排章"。
- 客套豁免开篇注入：`phaticMessage` 封闭客套集（好的/嗯/收到/谢谢/ok/thanks 等纯客套整句）只跳过"先简答一句话"开篇硬约束，路由不变仍交 M2 分类；带实质内容的混合句（"好的，帮我规划…"）不豁免。测试：classify C12（客套无开篇、仍分类、一步收敛无 steer；南京规划正例仍注入开篇）。
- 开篇续写兜底： live  trace 暴露"M2 把两句话开篇误判为完整答案、0 章 FINAL 收工"。两层修复：① M2 checkpoint 注入事实前缀（下方文字只是硬约束开篇、M1 不会自行续写、空等无意义）；② FINAL 接受前的结构守卫——boundedOpening 且全程 0 章时拒绝 FINAL 并强制 `opening_continuation` 章（计入 forcedArc 额度、受阀门钳制）。另修 `finalizationAsked` 每轮只置一次不复位：强制章完成后整轮 FINAL 不再被重问、turn 以 partial:no-completion-decision 关闭；现强制派章时复位。测试：classify C13 复现 live 序列（空等×2→FINAL→强制续写→交付→整轮 FINAL 接受）。

---

## v3.32（独立迭代报告）

**发散复核与交付收敛**（2026-12-12，[ITERATION-v3.32](./docs/04-迭代记录/ITERATION-v3.32.md)，A/B/C/D 四路分工）

- **发散复核（A 提示词 + B 调度）**：全局综合前程序主动唤醒 M2 做一次专项复核，M2 在 `divergence_review` 中给出 EXPAND / COVERED / NO_GAIN / BLOCKED 四处置之一；FINAL 入口先复核，复核未返回前 M1 收不到全局收尾指令；方向计数只作复核线索，不再触发“补两个方向”。
- **表达与交付（A 提示词）**：M2 常驻规则短化，专项复核才下发完整指令；任务带 `expression_intent`（FINDING/ANALYSIS/DELIVERY），综合/交付走 `global_stage`；M1 按段表达目的写作。
- **思考档位与压力（C 浮窗 + B/C 参数）**：`m2ThinkingMode = off | key | full` 会话隔离（默认 off；关键决策用默认思考；从不发送 `"default"` 字面量），浮窗悬停/键盘可开、Esc/点外关闭、不写聊天记录、失联明确标“尚未确认”；压力参考字数复用 `answerBudgetChars`（2000–200000）。
- **回归（D）**：新增 `test/divergence-review.test.mjs` 15 项全部通过；`offline` 新增 1 项措辞过期失败（EXPLORE 指引改写，阈值未放宽，待 A 认领）；其余套件与基线一致，详见报告 §3–§5。

---

## v3.33（独立迭代报告）

**M2 上下文交给模型、交付意图修复与绘图/规划提速**（2026-12-12，[ITERATION-v3.33](./docs/04-迭代记录/ITERATION-v3.33.md)）

- **上下文（用户可见）**：取消插件自定的 `m2ContextTokenBudget`，正常请求整段发送；只有可核实的 provider 超窗拒绝才显式新开上下文段并记录原因、窗口与冷启动。历史索引固定 20 行预览，完整详情按需读取；planner 失败区分超窗/连接/限流/取消/超时/截断/协议，不再把其他故障误当超窗。
- **交付意图**：`direction: DELIVERY` 误填恢复为 `expression_intent: DELIVERY`，矛盾字段精准拒绝；统一 `resolvedExpressionIntent` 判据贯穿准入、闸门、FINAL 与 M1 简报；预排交付只登记意图，就绪时先专项复核再执行；`global_stage` 回显；专项复核块成为正式 sections，正常/修复/重建同源；复核协议使用已解析的 `decision.divergenceReview`；`already expressed` 分开计划目标与已确认结果。
- **写作与交付**：开篇允许“有依据、可修正的初步判断”；交付简报不再与“禁止总结/等待后续”互斥；最终综合改为“交付判断 + 行动/改选条件”；M1 常驻视觉规则改为“可先判断、图未发布不得写上图/如图”，保留 Mermaid/SVG 源码禁令与显式要求必画。
- **绘图**：新增 `revise_chart`，对当前未发布草稿做受限局部修订（标题/文本/字号/图例/移动节点或分组/间距/换行；结构化图重新布局，SVG 仅受限属性），成功才递增版本、失败保留原稿，旧版本/跨会话/发布后修改拒绝。worker 首次指南时预热并分段计时；heatmap 支持定性 `states`、quadrant 支持定性 `items`、gantt 支持 `stages`/`milestones`，图型支持分组/图例/泳道；指南改为先判断、按需画，局部问题优先修订。
- **规划收敛**：新增 `src/planning-cadence.ts`；普通 lookahead/checkpoint 按目标/计划/回答/证据/决定指纹去重，零增量跳过并记 `cog/planning-skip`；强制触发不跳过；唤醒水位被消费；只有零增量 KEEP 才计入退避；不丢评估、证据与终检。
- **启动修复**：`draw_chart` / `svg_figure` 输出 schema 中的 `minimum` 不是 DSH 支持的子集，会让整个插件行 activation 失败、`/cog1` 命令不注册（表现为开关可点但不生效）。已移除该关键字，图表注册加异常隔离，并新增 `tool-schema` 回归守护；`plugin_manager` 热重载后插件为 `active`。
- **回归（实测）**：`load` 39 通过；`offline` 328 通过、2 失败（M2 系统提示词 18653、M1 简报 2340 两项既有提示词长度基线，阈值未放宽）；`sim` 80 通过、6 失败后在 S19 中断（既有基线）；`requirements` 25/26（既有 activation/classify 路径项）。全绿：`context-budget-window` 12、`delivery-synthesis` 25、`orchestrator-delivery` 6、`planning-cadence` 24、`planning-cadence-integration` 8、`divergence-review` 16、`execution-flow` 25、`stabilization` 30、`prompt-prefix` 7、`cognitive-iteration` 14、`incremental-takeover` 23、`runtime-correctness` 32、`chart` 40、`chart-revise` 9、`chart-revise-svg` 4、`figure` 21、`visual-delivery` 5、`client-view` 1、`heading-structure` 9、`m1-prefix-cache` 10。
- **证据边界**：确定性测试 + 代码审查；**未真实模型复跑**，不改 provider/model/思考默认值，不改 DIRECT。真实输出质量、耗时、超窗恢复与 provider 缓存命中仍待同题复跑。

---

## v3.34（研发模式 V1：G0 设计收口 + G1 模式入口）

**三档模式、Continue 入口与研发模式设计交付**（2026-12-24）

- **研发模式设计（G0）**：补齐三档模式状态与优先级、Continue 恢复条件、用户插话与 `target` 分类、`task_input`、`inputSeq` 失效、知识正文播报与工作区/归档约定；SQLite 设计扩为 16 项检查，提示词与资料装配扩为 24 项检查（16 个 M1 + 17 个 M2，共 33 段）。
- **基线记录**：新增 `docs/06-研发模式V1/CODING-BASELINE-V1.md`，冻结当前工作区基线：`load` 24/24，`offline` 178/15 失败，`sim` 65/14 失败，`classify` 58/4 失败；33 项失败与既有研究交接记录一致，未当作全绿。宿主能力与未验证项见 `CODING-PROBES-V1.md`；`docs/` 自本次起不再被 `.gitignore` 忽略。
- **三档模式（G1）**：每会话三态 `关闭 / 研究模式 / 开发模式`，默认关闭；显式选择优先于 `alwaysOn`，开发模式必须显式选择；选择存于现有 `switch` 表 `{on, mode}`，旧 `{on:true}` 读作研究模式，不升 storage version。`/cog1 on|off` 保留为研究/关闭的等价入口，新增 `/cog1 mode off|research|dev|status` 与 `/cog1 continue` 入口；研究/串行工作流在开发模式或显式关闭时不再注入或续行。
- **客户端**：输入框工具行改为三档选择器；开发模式常显“继续”按钮，点击发送 `/cog1 continue`，不可恢复时由宿主返回原因；设置按钮与面板仅研究模式显示、仅点击打开。客户端仍不能回读宿主状态，命令被拒才回滚本地选择。
- **Continue 现状**：G1 只接入命令与按钮入口；开发控制器和任务状态尚未接入，当前 `/cog1 continue` 明确返回“当前没有可继续的研发任务”，不会伪装恢复。
- **回归（实测）**：`load` 24/24；`offline` 15 失败、`sim` 14 失败、`classify` 4 失败，与 G0 基线逐项一致；SQLite 检查 16/16；提示词/资料装配 24/24；`node --check client.js` 通过。未做真实宿主运行、真实模型或浏览器界面验收，三档切换、持久化重启与 Continue 的真实行为仍待 G1/G7 实测。

---

## v3.35（研发模式 V1：G2 身份证据 + G3/G4 阶段循环、继续与插话核心）

**开发模式从模式入口推进到可脚本验证的阶段循环**（2026-12-24）

- **工作区身份**：新增 `src/dev/scope.ts`。按 `git --no-optional-locks -C … rev-parse --path-format=absolute --show-toplevel --git-common-dir` 解析公共 Git 目录与工作树；工作树共享项目身份、各自工作区隔离；独立克隆、嵌套仓库、无 Git 目录、越界/符号链接和 Windows 大小写按设计处理；宿主 API 缺失时保守回退并记录警告。
- **本地存储与证据**：新增 `src/dev/store.ts`、`schema.ts`、`prompts.ts`、`prompt-text.ts`、`materials.ts`、`observations.ts`。SQLite 动态加载 `node:sqlite`，库位于 `~/.dsh/storages/cog1-dev.sqlite`（`DSH_HOME` 优先），不向项目目录写库；运行时 schema 与设计 SQL 逐对象一致；`user_version` 不匹配、缺表或未来版本都拒绝修改。工具证据在调用开始时先记为 `unknown`，结果返回后更新，未返回的调用保持未知；纯消息采集器作为离线/补充路径。
- **阶段循环（G3）**：新增 `src/dev/controller.ts`。开发回合先由 M2 `start` 选一步（等待上限 4 秒，轻量思考请求级 `reasoningEffort=low`），M1 收到 `M1.BASE` + 阶段提示；M1 交接后程序采集证据并调用一次 M2 `review`（3 秒），按 `next/revise/finish/needs_user` 与 `target` 执行。支持 `M1.HANDOFF/DELIVER/REBASE/FALLBACK`、一次超时回退、`planRev` 与阶段状态推进；阶段切换通过 `agent.steer` 追加非空续写消息。
- **继续与插话（G4）**：`/cog1 continue` 接入真实校验：仅开发模式、未完成任务为 `interrupted/interrupted`、恢复点有效、无待处理用户输入、无未返回写入/检查、无其他存活实例时才继续。中断阶段保留旧记录并创建同简报的新 `sid`（`M1.RESTORE`，不调用 `M2.START`）；`reported` 阶段重跑一次复核（`M2.RESTORE`）并按结果唤醒 M1 或结束。Continue 记为 `source=plugin/kind=continue/seq=NULL`，不增加 `input_seq`、`turn_key`、`epoch`。真实用户消息中途到达时记录 `interjection`、递增 `input_seq`、注入 `M1.INTERJECT`，由下一次 `review` 的 `newInputs` 判定 `same/changed`；`changed` 在同一任务内增加 `epoch` 并 `REBASE`。进程崩溃遗留的 `running/reported` 任务通过 owner 锁与数据库核对转为 `interrupted`；未返回的写入/检查保持未知并阻止继续。
- **验证（确定性，假宿主）**：`dev-store` 11、`dev-scope` 42、`dev-observations` 24、`dev-prompts` 5、`dev-controller` 10，全部通过；`load` 覆盖新增模块。既有 `offline` 15 失败、`sim` 14 失败、`classify` 4 失败与 G0 基线逐项一致；SQLite 16/16、提示词/资料 24/24 仍通过。
- **证据边界**：以上均为假宿主/合成消息/临时目录与系统 Node、随包 Electron-as-node 下的确定性测试；**未在运行中的桌面 DSH 插件进程内实测** `pre-step`/`turn-stopping`/`steer`/`followup`、`ctx.storage`、`node:sqlite`、`ctx.workingDirectory`/`sandboxPolicy` 或真实模型。M2 `reasoningEffort=low` 的 provider 支持未验证，不支持时按设计回退 M1。项目材料接入、跨会话知识共享/导出（G5）、提醒与指标（G6）和真实宿主验收（G7）尚未实现。

---

## v3.36（研发模式 V1：G5 知识归档、跨会话复用与 Markdown 导出）

**阶段成果开始进入可追溯的项目知识，第二个会话可以复用**（2026-12-24）

- **知识层**：新增 `src/dev/knowledge.ts`。只有已接受阶段、且证据属于该阶段、结果成功、存在文件版本绑定并仍与当前 `file_state` 一致的条目才能发布；伪造、跨阶段、失败、无文件、文件已变化或越界证据在写入前拒绝，事务内回滚。同一主题的多个新增条目合并为一个版本；版本按 `(pid, local_key, topic)` 连续递增；撤回追加 `withdrawn` 版本，不删除历史，旧版本不会复活；重复撤回幂等。
- **查询与隔离**：通过 `matching_knowledge` 查询当前工作区可用的「项目长期经验 + 本工作区阶段成果」；其他工作区的短期成果不串用；文件版本变化后旧结论自动隐藏，重新观察到当前版本后才恢复可见。
- **控制器归档**：阶段被 `review` 接受（`next/revise/finish/needs_user`）后，在后台依次调用 M2 `CAPTURE`（关闭思考）和 `CURATE`（关闭思考），只把通过校验的条目写入；归档失败只记日志，不阻塞下一阶段或任务结束。`M2 start/review` 的 `shared` 与 M1 提示中的知识事实开始带入当前可用知识；Continue 恢复也带入共享知识。
- **Markdown 导出**：`exportKnowledgeMarkdown` 只把 `knowledge_head` 的 published 版本写到调用方指定的用户数据目录（默认为数据库同级 `knowledge/`，不在项目目录生成任何文件）；文件名固定 `cog1-knowledge-*.md`，不覆盖用户手工文档。撤回或过期的版本不再导出。
- **修复**：控制器现在读取 `Planner.plan` 的真实返回形状 `{ ok, reply: { text, latencyMs, usage } }`，不再依赖仅测试用的扁平 `{ ok, text }`；假宿主测试同步改为真实形状。`knowledge` 归档前的 `evidence_ref` 查询列名修正为 `eid`。
- **验证（确定性，假宿主）**：`dev-knowledge` 16 项、`dev-controller` 12 项（新增归档与跨会话复用）、`dev-store` 11、`dev-scope` 42、`dev-observations` 24、`dev-prompts` 5，共 110 项通过；既有 `offline` 15 / `sim` 14 / `classify` 4 失败与基线一致；SQLite 16/16、提示词/资料 24/24 通过。
- **证据边界**：知识发布/查询/导出均为内存库、临时目录与脚本化 M2 验证；**未用真实模型验证 `CAPTURE`/`CURATE` 是否给出合格 JSON，也未在真实 DSH 进程验证归档时序与导出目录**。主题键当前由任务目标文本规范化得到（`knowledgeTopic`），同一业务主题但措辞不同的目标不会自动归并，可能降低跨会话命中率；`CAPTURE/CURATE` 的 thinking 关闭与 `reasoningEffort=off` 仍依赖 provider 接受。G6 资料/提醒/指标、G7 真实宿主验收未完成。

---

## v3.37（研发模式 V1：G6 证据门控提醒与指标，不含资料补读）

**监督只在有具体程序信号时介入；每个任务留下可核对的指标记录**（2026-12-24）

- **提醒（`src/dev/advice.ts` + 控制器）**：仅当程序观察到「写入目标不在绑定工作区」或「M1 读过的文件在写入前已变化」时，在下一步前调用一次 `M2.ADVISE`（关闭思考、2 秒上限）；普通重复读取、无信号步骤不会调用 M2。提示必须引用当前有效证据，受 `AdviceGate` 去重（同一信号一次、每阶段最多两次）与证据白名单约束；M2 返回 `silent`、格式不合法或证据不在白名单时 M1 不收到任何消息。M1 收到 `M1.HINT` 注入；等待期间若真实用户消息到达、阶段改变或回合被替换，提醒直接丢弃。
- **指标（`src/dev/metrics.ts` + 控制器）**：每个任务结束时在用户数据目录 `metrics/<tid>.json` 写一份记录（与数据库同级，不写项目目录）。分别记录：首个有效修改时间与耗时、任务完成总耗时、验证阶段数与 M2 接受的验证阶段数（明确不等于测试或用户验收通过）、M2 每次调用的耗时/用量/回退次数与同步等待/归档等待、最后一次观察到的 M1 流用量（明确非完整账单）、读写/测试/失败工具计数、读取文件去重与重复读取次数、已发布的工作区/项目知识条数。M2 调用失败、捕获/归档失败都记入 `reason` 或回退计数，不伪造成功。
- **验证（确定性，假宿主）**：`dev-advice` 7 项（信号检测、提示校验、去重预算、指标计算与落盘路径）；`dev-controller` 16 项（新增重复读取不触发提醒、越界写入提示且不重复、等待期间用户消息使提醒失效、读后文件变化触发写冲突提示，以及归档任务指标）；其余 `dev-*` 不变，合计 121 项通过。既有 `offline` 15 / `sim` 14 / `classify` 4 失败与基线一致。
- **未完成 / 证据边界**：**资料补读（M1/M2.DOCUMENT、用户附件/目录/URL、`ctx.tools.execute` 代读与补读预算）仍未实现**，因此 G6 只完成提醒与指标两部分；`M2.ADVISE` 的真实模型行为、真实写入/冲突触发时机、`tools/*` 监听器是否会误收程序化调用、用户数据目录指标写入均未在真实 DSH 插件进程验证。`M1` 用量只取最后一次流尝试，不能当完整账单；指标时间在测试时钟固定时可能为 0，不代表真实耗时。G7 真实宿主验收未完成。

---

## v3.38（研发模式 V1：G6 显式文件资料接入，附件/目录/URL 仍未做）

**用户明确点名的文件可以进入 M2 规划与 M1 派工；资料补读走既有材料窗口协议**（2026-12-24）

- **显式文件发现**：`src/dev/material-runtime.ts` 只识别当前真实用户消息里用反引号或 `@path` 明确提到的文件，解析后必须留在绑定工作区内；URL、越界路径和普通词不当作材料。目录、附件、URL、知识目录本版仍不支持。
- **宿主代读**：`src/dev/material-host.ts` 复用宿主公开的 `tools.resolve` / `tools.schemas` / `tools.execute` 路径（按 `callId` 配对，不直接调用工具定义、不直接读盘），运行时检查 `read` schema 的路径参数；未获授权、schema 不支持、无文本或失败都返回未读原因，不绕过权限。
- **材料窗口与补读**：`collectFileMaterials` 把文件切为有行号标签的块、记录内容版本，长文件取前 3 块作为初始原文、其余保留未读索引；`planWithMaterials` 在首步/复核中发放材料窗口，允许一次合法的 `need_materials` 批量补读并在同一决策截止时间内重试；已读块在任务内记住，后续决策预取不重复取数。读失败的文件保留为 required 未完成文档，M2 只能继续调查或 `needs_user`，不能据此派发实现；M1 收到 `M1.DOCUMENT` 或按协议收到 `materials` 阻塞提示。程序化材料读取会复用宿主 `tools/*` 管道，控制器按 `cog1-material-` 调用前缀过滤，避免把代读误计为 M1 证据（假宿主测试覆盖）。
- **验证（确定性）**：新增 `dev-material-runtime` 9 项（路径提取、分块、失败/截断文档、注入读取、窗口预算、宿主 `read` 适配失败路径）；`dev-controller` 18 项（新增显式文件 `need_materials` 一次批量、M1 收到文档、不可读文件阻止实现并回退）；`dev-plugin-apply` 6 项（假 Cordis 宿主调用真实 `apply()`：注册/注销双章节、状态工具、`/cog1` 命令与监听器；三档模式下的章节门控；`/cog1 state`、`/cog1 continue` 拒绝路径）；合计 `dev-*` **138 项通过**。既有 `offline` 15 / `sim` 14 / `classify` 4 失败与基线一致；设计检查 16/16、24/24 通过。
- **证据边界**：材料路径只做了假宿主/注入 reader 测试；**真实宿主 `ctx.tools.execute` 的 `read` schema、`tools/*` 事件是否会把程序化代读误计为 M1 证据、真实附件/目录/URL 与真实模型 `need_materials` 行为都未验证**。`dev-plugin-apply` 只证明真实 `apply()` 在假 Cordis 宿主上的注册、门控、命令与注销形状，不证明真实 Cordis 生命周期、依赖注入顺序或界面行为。仅支持显式文件，未实现附件、目录、URL、知识目录与 M2 资料去重/版本变化处理。Continue 恢复路径尚未接入材料快照。G7 真实宿主验收仍未完成；本轮未再尝试自动化启动桌面实例。当前证据边界、真实宿主验收清单与未实现项见 `docs/06-研发模式V1/CODING-ACCEPTANCE-V1.md`。

---

## v3.39（研发模式 V1：Continue / 恢复携带显式文件材料）

**中断继续与待复核重跑不再丢失用户点名的文件资料**（2026-12-24）

- **Continue 恢复材料**：`requestContinue` 重建当前任务真实用户输入中的显式文件材料；中断阶段恢复时，只有材料完整就绪才随 `M1.RESTORE` 注入 `M1.DOCUMENT`，长文仍未读完则不让材料阻塞恢复，由后续复核继续补读。待复核阶段重跑 `M2 review` 时，材料通过同一 `materialWindow` 机制进入复核请求，支持一次 `need_materials` 补读；派发下一阶段时材料随 `M1` 提示继续传递。
- **恢复状态**：`PendingResume`/`resumeTurn` 携带 `materialDocs`/`materialView`，恢复后的回合继续沿用已读材料块；新增测试覆盖中断 Continue 的 `M1.RESTORE + M1.DOCUMENT`、待复核 Continue 的 `M2.DOCUMENT` 与“完成不唤醒 M1”。
- **验证**：`dev-controller` 20 项、其余 `dev-*` 不变，合计 **140 项通过**；既有 `offline` 15 / `sim` 14 / `classify` 4 失败与基线一致；设计检查 16/16、24/24 通过。
- **证据边界**：仍为假宿主/注入 reader 验证；真实宿主 `read` schema、Continue 时真实材料窗口、附件/目录/URL 与真实模型均未验证；G7 真实宿主验收仍未执行。

---

## v3.40（G7 首次真实宿主尝试：npm CLI headless + 真实模型；发现并修两处真实路由问题）

**用临时 `DSH_HOME` 启动随包 npm CLI 的 headless profile（不是桌面 GUI），真实加载插件并调用 DeepSeek 模型；G7 仍未通过，但拿到了真实宿主证据**（2026-12-24）

- **真实 CLI 宿主跑通的部分**：临时 profile 仅含 `dsh-base`、`dsh-headless`、`@local/cog-1`；真实插件 `apply()` 成功，研究模式（`alwaysOn`）首轮输出带 `【开篇硬约束 · COG-1】`，会话记录出现 COG-1 注入，说明插件在真实 Cordis 宿主里可加载、可注入、可调真实模型。
- **真实编码模式发现 1：M2 路由缺失**。headless 首轮 `agent.model.current()` 返回 `{}`，`DevController.callM2` 只读该对象，导致 `no M2 model route available`、每个开发任务直接回退 M1 后取消。已改为与 `Orchestrator.route` 一致地回退 `agent.options?.provider/model`；新增控制器测试。
- **真实编码模式发现 2：DeepSeek 不支持 `reasoningEffort: low`**。`deepseek-v4-flash` 明确报 `UNSUPPORTED_REASONING_EFFORT`（DeepSeek 只接受 off/high/max），原设计“规划 low”会让所有真实开发任务启动失败。已改为：先按设计发送 desired，若 provider 明确拒绝 effort，则规划重试一次 `off`（归档/建议仍 `off`，若 off 也被拒绝再省略）；只在 `UNSUPPORTED_REASONING_EFFORT` 时重试，不掩盖超时或无效 JSON。新增控制器测试。
- **仍未打通**：修正后 M2 重试已到 provider，但在该 headless 环境收到 `TRANSPORT DeepSeek API stream from https://api.deepseek.com failed`（M1 同一环境可正常回答；未定位是代理/网络还是 M2 调用差异）。因此真实编码任务仍走 M1 回退并在结束时候选任务被取消，`cog1-dev.sqlite` 有 project/workspace/task 但无 stage/observation/knowledge；**G7 不通过**。
- **真实 `read` 契约对齐**：读取安装包 `dsh-tool-fs` 源码确认 `read` 参数为 `file_path/offset/limit`，结果 meta 提供 `{lines:[{number,text}], totalLines}`，渲染会按行/字节分页。`material-host.ts` 改为优先读 meta、最多翻 4 页、仍被截断则返回 `truncated: true`；`material-runtime.ts` 把宿主分页截断的文档标为未完成并保留缺口，不会把半份文件当完整材料。`readWorkspaceFileViaHost` 也修正了空 `model.current()` 时回退 `agent.options`。
- **验证**：`dev-controller` 22 项、`dev-material-runtime` 12 项，`dev-*` 合计 **145 项通过**；系统 Node 通过；既有 `offline` 15 / `sim` 14 / `classify` 4 失败与基线一致。临时 `DSH_HOME` 仅用于本次探针，已删除；未启动桌面 GUI、未改用户 profile。
- **证据边界**：这是 **npm CLI rc.6 headless** 的真实宿主证据，不等同桌面随包版本；临时 profile 用测试 hook 在 `agent/pre-step` 设置 dev 模式（非用户点击）；真实界面、Continue 按钮、`steer`/`followup` 的桌面时序、真实 `read` 代读与 M2 transport 仍未验收。

---

## v3.41（真实 CLI headless 打通编码模式：M2/M1/复核/交付与显式文件材料）

**根因是 M2 消息 `content` 传了字符串而适配器按 ContentBlock[] 序列化，报错被包装成 TRANSPORT；修复后在真实宿主+真实模型下跑通开发任务与材料任务**（2026-12-24）

- **根因修复（M2 TRANSPORT）**：`Planner.plan` 现在把纯字符串 `message.content` 规范化为 `[{type:'text',text}]`，已是块数组的保持不变；所有 M2 调用（编码、研究、串行）共用同一线协议。真实 CLI headless 中，修复前 `ctx.llm.stream` 的 M2 一律 `TRANSPORT`；修复后 M2 start/review 正常返回。
- **无 `agent/assistant-stream` 时的文本兜底**：headless/直连驱动不发布该事件，`deliveredAnswer` 为空会让复核误判未交付。新增 `session/event` 监听，从已提交的 `assistant/message` 取最后助手正文，仅在流式观察为空时使用；新增测试。
- **中止信号**：M2 start/review 与材料代读改用控制器自己的 `turn.abort.signal`，不再依赖可能随 pre-step 结束的 `payload.signal`。
- **真实材料代读**：真实宿主 `ctx.tools` 在无 batch facade 时是核心 `ToolRuntime.execute({callId,name,arguments,agent,signal})`，返回单个结果；`material-host.ts` 按 `tools.resolve` 是否存在选择 batch 或单次 execute。材料代读成功（`hello.txt`→D1/B1），且 `cog1-material-*` 调用未被计为 M1 证据。
- **材料派工兼容**：M2.DOCUMENT 要求把条款位置带进派工，现允许 assignment 的 `evidenceIds` 引用 `D*/B*` 材料号；纯材料只读派工返回空 `workspaceIds` 时，程序绑定当前工作区后再校验，避免真实模型因格式细节回退。
- **真实宿主证据（npm CLI 0.1.0-rc.6 headless，临时 DSH_HOME，临时工作区，test hook 选 dev，非桌面）**：
  - 只读核实任务：`task=done`、stage `verify:accepted`、报告文本完整、M2 review finish。
  - 材料任务：`task=done`、stage `investigate:accepted`、`observation` 仅 1 条 M1 `read hello.txt`（程序化材料读未混入）、报告引用 D1。
  - 研究模式仍注入 COG-1 开篇硬约束并正常回答。
- **验证**：`dev-controller` 23、`dev-material-runtime` 13、新增 `dev-planner` 2（消息规范化）、`dev-*` 合计 **149 项通过**；系统 Node 与随包 Electron-as-node 均通过；`offline` 15 / `sim` 14 / `classify` 4 失败与基线一致；设计检查 16/16、24/24。临时 DSH_HOME 已删除。
- **证据边界**：仍是 **npm CLI headless** 而非桌面随包版本；dev 模式由测试 hook 设置，不是 UI 点击；Continue 按钮、重启恢复、真实 `agent/assistant-stream`、知识归档/提醒与真实提速未验收；桌面 G7 仍未通过。

---

## v3.42（真实 CLI headless 的 G5 归档与指标证据；记录 one-shot 退出丢失归档）

**真实模型下实现任务完成、证据与指标落盘、知识归档成功；同时发现 headless 一次性进程退出会截断后台归档**（2026-12-24）

- 真实实现任务（创建 `notes.txt`）：`task=done`、stage `implement:accepted`、证据 3 条（`test`/`change`/`test`）、`observed_file`/`file_state` 与 `metrics/<tid>.json` 落盘；指标记录总时长 5.4s、M2 start 898ms / review 688ms（真实等待与用量）。
- 真实知识归档：第二个实现任务（创建 `notes2.txt`）让进程在 turn-stopping 后多存活 12s，随后 `knowledge` 出现 1 条 `published`（topic/body/applicable），`evidence_ref` 关联写入与回读两条证据；说明 CAPTURE/CURATE 在真实模型与真实宿主上可走通。
- **已知限制（headless one-shot）**：不额外等待时，进程在复核结束后立即退出，后台归档的 M2 调用被截断，`knowledge` 为空（首个 `notes.txt` 任务即如此）。桌面宿主常驻时会继续；本轮未改“归档不阻塞交付”的设计，也未在桌面验证。
- **仍未验证**：跨会话真实复用（会话 B 的 M2 start 是否实际收到该知识）、桌面知识归档、提醒/指标对照与真实提速；G7 桌面验收未通过。测试仍为 `dev-*` 149 项通过；既有 `offline`/`sim`/`classify` 失败未消失。临时 `DSH_HOME` 与检查脚本已删除。

---

## v3.43（G5 跨会话复用真实 CLI 证据）

**真实模型下第二个会话的 M2 start/review 收到上一会话发布的知识**（2026-12-24）

- 会话 A 创建 `config.json`（测试 hook 在 turn-stopping 后保活 12s）：知识发布成功，含 topic、body、applicable 与两条证据引用。
- 会话 B（同工作区）要求把 `limit` 改为 10；捕获到的 M2 start 与 review 请求中 `shared` 均包含会话 A 的知识条目（topic/body/applicable/evidenceIds 完整），M1 随后完成修改。
- 结论：真实 CLI headless 宿主上，**知识发布 → 跨会话进入 M2 规划上下文**链路走通；知识正文如实记录了会话 A 写入的 `{limit:5}` 非严格 JSON 问题。
- 仍未验证：G5 证据失效/文件变化后的隐藏、撤回/关闭/其他工作区隔离、桌面常驻归档与 UI、Continue/重启、注意力提醒与真实提速；G7 桌面验收未通过。测试不变（`dev-*` 149 项），本轮仅文档与版本；既有 `offline`/`sim`/`classify` 失败未消失。临时 `DSH_HOME` 已删除。

---

## v3.44（复核 `finish` 直接生效：不再被 start 的 `remaining` 否决）

**真实桌面任务 `t-124c501e` 暴露：M2 review 调用成功返回却被校验丢弃，随后 fallback 覆盖阶段报告**（2026-12-24）

- 现象：`metrics/t-124c501e-….json` 记录 `m2.calls: start ok=true 1741ms、review ok=true 1950ms`、`m2.fallbacks: 1`；最终 stage 为 `accepted {text, fallback:true}`，没有 review。M1 回答到 fallback 通知间隔约 1.99s，小于 3s 截止时间，排除超时。
- 根因：start 的 assignment 带非空 `remaining`（`["根据调查结论决定修复或验证 review 启动"]`）；review 校验把 `remaining` 当 `actionable`，而 `finish` 要求 `actionable.length === 0`。M2 review 返回 `finish`（或形状无效）后 `valid=false`，回复未落盘；fallback 收尾又覆盖 stage report，导致“M2 写了但没写进来”。
- 修复：review 的 `finish` 改为只要 `delivered=true` 即可生效，不再要求 `actionable` 为空；`remaining` 仅作为 start 的计划提示，完成与否由复核判断。`M2.REVIEW` 的“不得用 finish 掩盖仍能完成的工作”提示保留，但不再由程序用静态 `remaining` 否决复核。
- 验证：`dev-controller` 新增“start remaining 非空 + review finish 被接受并落盘”回归测试（24 项）；`dev-prompts` 增加对应校验断言；同步设计样例与 `coding-prompts-v1.check.mjs`（24 项）。`dev-*` 合计 **150 项通过**；设计检查 16/16、24/24；`load` 通过。
- 未验证：桌面需重启加载 v3.44 后复测同一场景；真正 JSON 无效/形状错误的 review 仍走 fallback，且被拒原文尚未落盘（仅能靠 metrics 判断 provider 成功）；G7 其余桌面项（Continue/重启/归档/插话等）仍未验收。

---

## v3.45（交付总结文档；桌面复测 remaining 修复，确认 review 超时问题）

**新增 `CODING-DELIVERY-SUMMARY-2026-12-24.md`，汇总实现范围、修复、真实证据、未完成项与验证命令**（2026-12-24）

- 桌面真实宿主复测：`t-9cd098ea` 的 start `remaining` 非空（两项），review 返回 `finish` 被接受，`fallbacks=0`、任务 `done`（start 3258ms、review 1941ms），验证 v3.44 修复。
- 新确认问题：`t-5f1f7c6f`（“验证”）review 以 `timeout: no planner reply within 3000ms` 失败（3006ms，`fallbacks=1`）；成功任务 review 耗时 1192–2977ms，3 秒上限偏紧。下一步建议放宽 review/start 截止或配置化。
- 跨会话发消息未交付：`send_message` 对普通会话 `session-11411aee…` 报 `no supported continuation state and cannot be resumed`；本机桌面自带 CLI 的 headless `--session-id` 可恢复普通会话，但用户已停止该方向，未发送消息。
- 文档：新增交付总结并从 `docs/README.md` 导航；`CODING-ACCEPTANCE-V1.md` 补 3.3 复测与 3.4 超时记录；版本 `3.45.0`，`RUNTIME_BUILD` 同步。未改运行时代码；`dev-*` 仍为 150 项通过，`offline`/`sim`/`classify` 既有失败未变。

---

## 证据边界

- **v2.1–v3.29**：有逐轮迭代报告（`docs/04-迭代记录/`）、自动化测试基线（`load` 38 / `offline` 330 / `sim` 156）、以及验收与复核文档。确定性测试只证明控制流、状态机和边界行为，不证明真实模型会给出同样判断。
- **v3.30–v3.31**：条目来自 git 提交记录，变更文件与内容可逐条核对，无独立迭代报告。
- **v3.32**：有独立迭代报告与实测计数（见上），仍是代码 + 确定性测试，未真实模型复跑。
- **v3.33**：有独立迭代报告与实测计数（见上）；确定性测试 + 代码审查，未真实模型复跑，`offline` / `sim` / `requirements` 仍有既有失败，不能写成全部通过。
- **v3.34**：G0 设计 + G1 模式入口；确定性测试与宿主源码/日志探针，未真实模型或浏览器界面验收；`offline` / `sim` / `classify` 仍有既有失败，不能写成全部通过；完整研发流程与 Continue 恢复尚未接入。
- **v3.35**：G2 身份/证据与 G3/G4 阶段循环、Continue、插话核心；全部为假宿主/合成数据测试，未在运行中的 DSH 插件进程或真实模型上验收；G5–G7 未完成；`offline` / `sim` / `classify` 仍有既有失败。
- **v3.36**：G5 知识归档、跨会话复用与 Markdown 导出；内存库/临时目录/脚本化 M2 验证，未用真实模型验证 `CAPTURE/CURATE`，未在真实 DSH 进程验证归档时序与导出；主题键按目标文本规范化，措辞不同不自动归并；G6–G7 未完成；既有失败未消失。
- **v3.37**：G6 提醒与指标；仅假宿主/合成数据验证，未验证真实 M2.ADVISE、真实冲突时机或真实宿主 `tools/*` 事件；**资料补读未实现**；G7 未完成；既有失败未消失。
- **v3.38**：G6 显式文件资料接入；仅显式文件 + 假宿主/注入 reader 验证，附件/目录/URL/知识目录未做；真实宿主 `read` 代读与 `tools/*` 事件未验证；G7 未完成；既有失败未消失。
- **v3.39**：Continue/恢复携带显式文件材料；仍为假宿主/注入 reader 验证，真实宿主 `read` 与材料窗口未验证；附件/目录/URL 未做；G7 未完成；既有失败未消失。
- **v3.40**：首次 npm CLI headless 真实宿主探针；研究模式真实注入；编码模式暴露并修复 M2 路由与 effort 不支持问题，但 M2 transport 未打通，真实编码任务仍回退，G7 不通过；桌面 GUI 未验收；既有失败未消失。
- **v3.41**：修 M2 字符串 content 根因后，CLI headless 真实模型下编码任务与显式文件材料任务均 `done`（含 M2 start/review、证据、review finish）；仍为 CLI headless + 测试 hook，不是桌面验收；Continue/重启/真实流事件/知识提醒与提速未验收；G7 仍未通过；既有失败未消失。
- **v3.42**：CLI headless 真实模型下实现任务证据/指标落盘、知识归档在进程存活时成功；one-shot 退出会截断后台归档；跨会话复用与桌面知识归档未验收；G7 仍未通过；既有失败未消失。
- **v3.43**：CLI headless 真实模型下第二个会话 M2 start/review 的 `shared` 收到上一会话知识，跨会话复用链路走通；失效/隔离/撤回、桌面归档与 G7 仍未验收；既有失败未消失。
- **v3.44**：修复桌面 `t-124c501e` 暴露的 review `finish` 被静态 `remaining` 否决的问题；review 调用成功（`ok=true`）但校验失败时不再丢弃 finish；150 项 dev 测试通过；桌面需重启后复测；G7 其余项与真实模型异常回复仍未验收；既有失败未消失。
- **v3.45**：桌面 `t-9cd098ea` 复测 remaining 非空 finish 被接受（`fallbacks=0`）；确认 review 3 秒超时（`t-5f1f7c6f`，3006ms）；新增交付总结文档并推送；跨会话发消息未交付；G7 仍未通过；既有失败未消失。
- **未验证项**：真实模型复跑、真实浏览器截图、provider 缓存命中均需另行验收，详见 `docs/05-迭代总结/迭代总览.md` 第 5、7 节与 `docs/04-迭代记录/ITERATION-v3.33.md`。

## 相关文档

| 文档 | 用途 |
|---|---|
| [docs/README.md](docs/README.md) | 文档导航，唯一入口 |
| [docs/05-迭代总结/迭代总览.md](docs/05-迭代总结/迭代总览.md) | 当前有效结论、已废弃结论、限制 |
| [docs/04-迭代记录/](docs/04-迭代记录/) | 逐轮报告、事故复盘、回归对照（只增不改） |
| [docs/01-架构与设计/ARCHITECTURE.md](docs/01-架构与设计/ARCHITECTURE.md) | 架构、M1/M2 职责、状态机 |
| [docs/02-运行与配置/MAINTENANCE.md](docs/02-运行与配置/MAINTENANCE.md) | 维护手册：改哪里、怎么验、哪些不能碰 |
