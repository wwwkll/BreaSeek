# AGENTS.md — BreaSeek（cog-1）开发须知

写给在这个仓库里工作的 AI 代理。动手前先读本文件和 `docs/README.md`；改运行时代码前再读一遍 `docs/02-运行与配置/MAINTENANCE.md`。本文件与 `docs/` 都随仓库提交。

## 项目是什么

- **BreaSeek** 是 DeepSeek Harness 插件：一次用户回合里，**M1**（当前会话模型）走 Harness 原生 Agent Loop 负责执行与表达；**M2**（插件通过 `ctx.llm.stream()` 独立调用）只做观察、规划与判断，不写正文。没有第三个模型、独立评估器或 M1↔M2 私有通道。
- **程序掌握客观状态**：版本、权限、计时、调度、持久化都归 `src/`；模型只输出决策。M1 独占工具与原始结果，M2 拿到的是程序重建的精简上下文。
- 主要入口：`src/plugin.ts`（注册插件、命令、工具）、`src/orchestrator.ts`（编排与状态机）、`src/workflows.ts`（工作流适配）、`src/planner.ts`（M2 调用）、`client.js`（设置面板与客户端视图）。`test/` 用假宿主驱动真实代码。
- **研发模式 V1** 是另一条流程（M1/M2 协作写代码）。G0 设计、G1 三档模式/入口、G2 身份与证据、G3/G4 阶段循环/Continue/插话核心、G5 知识归档/跨会话复用/导出、G6 提醒/指标/显式文件资料（附件、目录、URL 未做）已落在 `src/dev/` 与 `plugin.ts`；假宿主测试之外，v3.41 已用**随包 npm CLI headless + 临时 `DSH_HOME` + 真实 DeepSeek 模型**（test hook 选 dev）跑通只读核实、显式文件材料与实现任务的 `M2 start/review + M1 + 证据 + task=done`；实现任务的指标落盘、知识归档在进程存活时可发布（one-shot 退出会截断后台归档），且第二个会话的 M2 `shared` 实际收到上一会话知识（跨会话复用）。研究模式仍正常注入。v3.44 修复了桌面真实任务暴露的 review `finish` 被 start `remaining` 静态否决的问题（原生 finish 直接落盘），v3.45 已在桌面 `t-9cd098ea` 复测通过（`remaining` 非空、`fallbacks=0`）；当前已确认 **review 3 秒截止会超时**（`t-5f1f7c6f`，3006ms），尚未修复。完整现状见 `docs/06-研发模式V1/CODING-DELIVERY-SUMMARY-2026-12-24.md`。**这不等同桌面验收：桌面 GUI、Continue 按钮、重启恢复、真实流事件、知识归档/提醒与真实提速均未验收；G7 尚未通过。**相关文档在 `docs/06-研发模式V1/`，不要把它当成已验收功能去引用。

## 先读什么

| 要改什么 | 先读 |
|---|---|
| 架构、模块分工、状态机 | `docs/01-架构与设计/ARCHITECTURE.md` |
| 不变量、测试命令、故障定位 | `docs/02-运行与配置/MAINTENANCE.md` |
| 配置字段与默认值 | `docs/02-运行与配置/CONFIG.md` |
| 当前验收结论与证据边界 | `docs/03-验收与测试/ACCEPTANCE-V2.md` |
| 研发模式 V1 设计与复核 | `docs/06-研发模式V1/CODING-MODE-V1.md`、`CODING-REVIEW-V1.md` |
| 所有文档的用途与状态 | `docs/README.md` |

## 验证与如实汇报

- 现有测试（在仓库根执行，输出为准）：`node test/load.test.mjs`（模块加载）、`node test/offline.test.mjs`（纯函数、模板）、`node test/sim.test.mjs` 和 `node test/classify.test.mjs`（假宿主驱动真实 `Orchestrator`/`Workflow`）。
- 研发模式设计检查（不启动 DSH、不调模型）：`node docs/06-研发模式V1/coding-mode-v1.check.mjs`（SQLite 设计，当前 16 项）与 `node docs/06-研发模式V1/coding-prompts-v1.check.mjs`（提示词/资料装配，当前 24 项）。
- 研发模式实现测试（假宿主、临时目录或内存库，不启动 DSH、不调真实模型）：`node test/dev-store.test.mjs`（11 项）、`node test/dev-scope.test.mjs`（42 项）、`node test/dev-observations.test.mjs`（24 项）、`node test/dev-prompts.test.mjs`（5 项）、`node test/dev-controller.test.mjs`（24 项，含 review finish 在 `remaining` 非空时仍生效）、`node test/dev-knowledge.test.mjs`（16 项）、`node test/dev-advice.test.mjs`（7 项）、`node test/dev-material-runtime.test.mjs`（13 项）、`node test/dev-plugin-apply.test.mjs`（6 项，假 Cordis 宿主加载真实 `apply()`）、`node test/dev-planner.test.mjs`（2 项，M2 消息 content 规范化）。这些只验证控制流与协议，不证明真实宿主监听器、SQLite 插件进程或真实模型行为。
- **确定性测试只证明控制流、状态机和边界行为，不证明真实模型会给出同样判断，也不证明真实提速。** 真实验收必须实测模型、宿主与界面。汇报时写清“验证了什么 / 没验证什么”；`CHANGELOG.md` 记录过 `offline`/`sim` 存在既有失败，按基线逐条对比，不要把它们写成全绿，也不要靠调低阈值、删用例制造通过。
- 改动运行时代码后至少跑受影响测试并报告真实计数；只改文档或设计样例时，至少跑相关离线检查。

## 不可破坏的约束

来自 `docs/02-运行与配置/MAINTENANCE.md` 第 4 节与设计复核，替换任何一层都要保持：

- 续写消息必须带**非空正文**：空内容会被适配器编码成“系统更新”，DeepSeek Messages 拒绝该序列（`UNSUPPORTED_CONTENT`），回合当场死掉。
- 章节 id 唯一；开关每回合只 claim 一次；所有监听器经 `ctx.effect` 注册且可解绑。
- **不给 M2 自造输出上限**：截断的 JSON 会触发修复重试、掩盖真因；上限跟随 DSH 模型设置。
- **默认不改模型档位**：`m1ReasoningEffort`/`m2ReasoningEffort` 默认空，用户选择优先。不能把“请思考”写进提示词当作开启思考；思考档位要看实际发送值（历史上 `key+plan` 实际发 `off`，`full+plan` 省略 `reasoningEffort`）。
- 普通问答和插件开关关闭时的原生行为不能被改变；研发模式的提示组装与投递都必须先确认当前会话已开启研发模式。
- 研发模式的 M2 只返回 `need_materials` 内部决定，不注册同名工具；资料读取必须复用宿主已授权能力（工作区文件服务、`read`/`read_image`、Office、Web、已授权 MCP），被拒绝时不得改走 Shell、直接读盘或另发请求绕过。程序代读只有一条通路：`ctx.tools.execute` 按调用 ID 匹配结果，并复用 `src/research.ts` 中 `recoverResearch` 的批次执行部分。普通模式的工具清单不变。
- 提示词保持稳定前缀，动态内容从尾部追加；不人为截断上下文；只有确认模型超窗才重建前缀。
- **宿主行为必须实测**：DSH 桌面随包版本与 npm CLI 曾有明显差异；插件工具的 JSON schema 只用宿主支持的字段（例如 `minimum` 曾导致工具注册失败、连带插件加载失败），加字段要实测。

## 文档规则

- `docs/` 自 2026-12-24 起随仓库提交（`.gitignore` 不再忽略），包含设计、复核、验收与迭代资料；`test/`、`traces/`、`exports/`、`_tmp_m2/`、`_logs/` 等本地材料仍被忽略。不要把凭据、私有需求原文等敏感材料写进 `docs/`。
- 目录固定为：`01-架构与设计`、`02-运行与配置`、`03-验收与测试`、`04-迭代记录`（只增不改）、`05-迭代总结`、`06-研发模式V1`。新增文档先按 `docs/README.md` 的分类说明归档；当前工作区没有 04/05 文件，恢复时按原编号放回。
- **文档导航唯一入口是 `docs/README.md`**；每篇文档顶部有目录（H2/H3），新增或移动文档后同步目录和导航页，并检查受影响的路径引用（正文、代码注释、`CHANGELOG.md`）。
- 文稿中的仓库路径写成 `docs/<分类>/<文件名>`，命令以仓库根为基准；文档之间用相对链接。不要随意改标题，已有锚点会失效。
- 验收与迭代文档必须写明证据边界；冻结的历史报告只增不改，新结论写在新文档。

## 提交与版本

- 每轮交付同步 `package.json` 版本与 `src/orchestrator.ts` 的 `RUNTIME_BUILD`，用户可见变化写入 `CHANGELOG.md`（版本、日期、主题、验证结果与未验证项）。
- 不要改与当前任务无关的文件；工作区已有未提交改动（如设置面板相关的 `client.js`、`src/plugin.ts`）要保持原样，除非任务就是改它们。
- 收尾前看 `git diff` / `git status`，确认没有误改，并在回复里说明改动文件、实际执行的命令及结果、仍存在的风险或未验证项。
