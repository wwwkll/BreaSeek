# CODING-ACCEPTANCE-V1 — 研发模式 V1 验收状态与 G7 清单

**状态（2026-12-24，v3.45）　G7 未通过：npm CLI headless 真实模型下已跑通编码/材料任务、证据/指标、知识归档与跨会话复用；桌面真实宿主已验证 M2 start/review、任务 done 与指标落盘，`remaining` 非空时 review `finish` 已于 `t-9cd098ea` 复测通过；**review 3 秒超时已实测导致一次 fallback，尚未修复**；桌面 GUI、Continue 按钮、重启恢复与真实流事件未验收。** 本文只记录当前证据边界和需要在真实桌面 DSH 上完成的验收步骤，不把假宿主测试或 CLI headless 写成桌面验收。

**目录**

- [1. 当前结论](#1-当前结论)
- [2. 已有确定性证据](#2-已有确定性证据)
- [3. G7 真实宿主验收清单](#3-g7-真实宿主验收清单)
- [4. 未实现与已知风险](#4-未实现与已知风险)
- [5. 证据记录模板](#5-证据记录模板)

## 1. 当前结论

- G0 设计、基线与宿主探针已完成；G1–G5 与 G6 的提醒、指标、显式文件资料已有确定性实现。
- G6 只支持用户消息中用反引号或 `@path` 明确指名的**工作区文件**；附件、目录、URL、知识目录和真实 `read` 代读尚未验收。
- **G7 未通过**：v3.41 在随包 npm CLI `0.1.0-rc.6` 的 **headless profile + 临时 `DSH_HOME` + 真实 DeepSeek 模型**（test hook 选 dev）下，修复 M2 消息 content 字符串根因后，跑通只读核实任务（`task=done`、stage `verify:accepted`、M2 review finish）与显式文件材料任务（`task=done`、stage `investigate:accepted`、材料 D1 被引用、程序化材料读未计入 M1 证据）；研究模式仍正常注入 COG-1 开篇约束。
- **未验收**：桌面 GUI、Continue 按钮、真实重启恢复、真实 `agent/assistant-stream` 事件、真实 `steer`/`followup` 时序、知识归档/提醒与真实提速。不要以 `test/dev-*`、`offline`/`sim` 或 CLI headless 的结果替代桌面验收。

## 2. 已有确定性证据

| 范围 | 实际结果 | 能证明什么 | 不能证明什么 |
|---|---|---|---|
| `test/dev-store` | 11/11 | schema/版本、项目工作区、任务/输入账本、观察、事务回滚 | 插件进程内 `node:sqlite` 与并发 |
| `test/dev-scope` | 42/42 | Git/目录身份、符号链接/越界、Windows 大小写、宿主 API 缺失回退 | 真实 `ctx.workingDirectory`/`sandboxPolicy` 返回值 |
| `test/dev-observations` | 24/24 | 消息证据配对、失败/越界/压缩去重 | 真实 `tools/*` 事件组合 |
| `test/dev-prompts` | 5/5 | 运行时提示词与设计逐字一致、M1/M2 包校验 | 真实模型输出质量 |
| `test/dev-knowledge` | 16/16 | 发布/证据/版本/撤回/隔离/导出 | 真实 `CAPTURE/CURATE` JSON、多进程并发 |
| `test/dev-advice` | 7/7 | 信号检测、提示校验与预算、指标计算/落盘 | 真实 M2.ADVISE、真实冲突时机 |
| `test/dev-material-runtime` | 13/13 | 显式路径提取、分块、失败/截断文档、注入 reader、`file_path`+meta 分页、batch 与核心单次 execute 两种 facade | 桌面 `ctx.tools` 的具体 facade |
| `test/dev-controller` | 24/24 | 阶段循环、Continue、插话、归档、提醒、材料 `need_materials`、Continue 材料恢复、M2 路由/effort 重试、`session/event` 文本兜底、`remaining` 非空时 review finish 仍生效 | 真实主机监听器顺序、真实模型/宿主 |
| `test/dev-planner` | 2/2 | M2 字符串 content → ContentBlock[] 规范化、块数组保持不变 | 真实 provider 线协议 |
| npm CLI headless 真实探针（v3.41–v3.43，非桌面） | 部分通过 | 真实 Cordis 加载、研究注入、真实模型下只读/材料/实现任务 `done`、M2 start/review、证据过滤、材料代读、指标、知识归档（进程存活时）与跨会话进入 M2 `shared` | 桌面 GUI、Continue/重启、真实流事件、知识失效/隔离/撤回、提醒、真实提速、one-shot 退出时的归档 |
| `test/dev-plugin-apply` | 6/6 | 假 Cordis 宿主上真实 `apply()` 的双章节/工具/命令/监听器注册、模式门控与注销 | 真实 Cordis 生命周期、依赖注入、UI |
| `offline` / `sim` / `classify` | 15 / 14 / 4 失败 | 与 G0 基线一致，未新增失败 | 既有失败已修复 |
| 设计检查 | 16/16、24/24 | SQL 与提示词装配离线自洽 | 真实运行 |

`test/` 为本地材料，不随仓库提交；上表数值来自 2026-12-24 本地运行。

## 3. G7 真实宿主验收清单

以下每一项都必须在桌面 DSH + 当前仓库插件（profile 链接到 `D:\deepseek harness\插件\cog-1`）中执行并留痕；当前全部**未执行**。

1. **插件加载与回归**
   - 重启桌面 DSH 后 `/cog1 status`、普通问答、研究模式各跑一轮；确认无章节/工具注册错误，普通与研究模式行为不变。
   - 记录 `RUNTIME_BUILD` 与 `/cog1 inspect` 的 `coding` 字段。
2. **三档模式与持久化**
   - 对同一会话依次切换 `关闭 / 研究模式 / 开发模式` 并重载/重启，确认 `switch` 表写 `{on, mode}`、模式按回合生效、研究/开发互不注入。
   - 切出开发模式时取消在研任务；关闭/拒绝路径不串话。
3. **开发首步与阶段循环**
   - 在隔离合成工作区开启开发模式，发送明确实现需求；观察 M2 `start` 是否在 4 秒内返回、M1 是否收到 `M1.BASE`/阶段提示、工具证据与 `observation` 是否写入 `~/.dsh/storages/cog1-dev.sqlite`。
   - 让 M1 交接，观察 `review` 是否在 3 秒内决定 `next/finish`；`steer` 非空；超时走一次 `M1.FALLBACK`。
   - 检查 `metrics/<tid>.json` 与 `knowledge/` 是否只写用户数据目录。
4. **Continue**
   - 人为中断宿主/任务（或构造中断状态）后点击一次 Continue：确认只发 `/cog1 continue`；服务端校验失败时给出具体拒绝原因；成功时恢复原阶段、不新建任务/代次、不调用 `M2.START`。
   - 验证 `needs_user`、待处理用户消息、未返回写入/检查时拒绝；验证文本“继续”不会自动恢复。
5. **插话与目标代次**
   - 阶段进行中发送真实用户消息，确认记录 `interjection`、递增 `input_seq`、注入 `M1.INTERJECT`；复核时 `same/changed` 分别处理，`changed` 同任务增 `epoch` 并 `REBASE`。
6. **知识复用**
   - 会话 A 完成一个可绑定文件的阶段并归档；会话 B 同工作区发起相关任务，确认 `M2 start` 的 `shared` 出现 A 的已确认结论，且 A 未结束前即可用；修改文件后旧结论隐藏。
   - 关闭/撤回/其他工作区/独立副本不串用。
7. **提醒**
   - 只验证真实信号：越界写入或读后文件变化触发一次 `M2.ADVISE`；重复读取不触发；等待期间新用户消息到达时提示不投递。
8. **资料**
   - 用户消息用反引号/`@` 指名一个工作区文件：观察 `read` 代读是否走 `ctx.tools.execute`、是否触发 `tools/*` 且未被计为 M1 证据；`need_materials` 批次与 M1 `DOCUMENT` 生效；拒绝/无文本时不绕过权限。
9. **重启与恢复**
   - 宿主重启后遗留 `running/reported` 任务转为 `interrupted` 且不清理其他活跃实例；Continue 后恢复；未返回写入保持未知并阻止继续。
10. **效率对照**
    - 按设计记录三组（无经验 / 直接提供同份经验 / M2 实时规划）的验收通过总耗时、返工、提醒有效/错误数、M2 同步等待与用量；没有数据前不报告提速。

### 3.1 npm CLI headless 探针记录（v3.40–v3.41，非桌面验收）

- 环境：`dsh 0.1.0-rc.6` headless profile，临时 `DSH_HOME`（仅 `dsh-base`、`dsh-headless`、`@local/cog-1`），真实 `deepseek-official/deepseek-v4-flash`，临时合成工作区；测试 hook 在 `agent/pre-step` 选 dev 模式（不改产品代码与用户 profile）。临时目录与凭据副本已删除。
- 已定位并修复：
  - `agent.model.current()` 在 headless 首轮为空 → M2 路由回退 `agent.options`。
  - DeepSeek 拒绝 `reasoningEffort: low` → 规划重试一次 `off`（归档/建议本身用 `off`）。
  - **M2 TRANSPORT 根因**：编码 M2 消息 `content` 传字符串，provider 适配器按 ContentBlock[] 序列化时抛错并被包装成 TRANSPORT；`Planner.plan` 统一规范化后恢复。
  - headless 不发布 `agent/assistant-stream` → 用 `session/event` 的 `assistant/message` 兜底最终正文。
  - 材料代读在无 batch facade 时走核心 `ToolRuntime.execute` 单次调用；材料号（D*/B*）可进入 assignment 证据引用，纯材料派工空工作区由程序绑定当前工作区。
- v3.41 实际观察：
  - 只读核实任务：`task=done`、stage `verify:accepted`、M2 review finish、报告文本完整。
  - 显式文件材料任务：`task=done`、stage `investigate:accepted`；`hello.txt` 被 `read` 代读为 D1/B1，M2 报告引用 D1；M1 仅 1 条 read 证据，程序化材料读未混入。
  - 研究模式：`alwaysOn` 下注入 `【开篇硬约束 · COG-1】` 并正常回答。
- 结论：CLI 真实宿主证据覆盖“插件加载 + 研究注入 + 真实编码任务/材料任务交付 + 证据过滤”；**仍不能记作 G7 通过**：桌面随包版本、UI 模式切换、Continue 按钮、重启恢复、真实流事件、知识归档/提醒与真实提速未验收。

### 3.2 真实 CLI headless 的 G5 证据（v3.42）

- 实现任务（`notes.txt`）：`task=done`、stage `implement:accepted`、证据 3 条（test/change/test）、`observed_file`/`file_state` 与 `metrics/<tid>.json` 落盘；指标总时长 5.4s，M2 start 898ms、review 688ms。
- 知识归档：第二个实现任务（`notes2.txt`）让进程在 turn-stopping 后多存活 12s，`knowledge` 出现 1 条 `published`，`evidence_ref` 关联写入与回读两条证据；证明真实模型下 CAPTURE/CURATE 可走通。
- **one-shot 限制**：不额外等待时，headless 进程在复核结束后退出，后台归档被截断，`knowledge` 为空（首个任务）。桌面常驻宿主应可继续，但未验证；本轮未改“归档不阻塞交付”。
- **跨会话复用（v3.43）**：会话 B（同工作区）的 M2 start/review 请求中 `shared` 实际收到会话 A 的知识（topic/body/applicable/evidenceIds 完整），M1 随后完成 `config.json` 修改。
- 未验证：知识失效/文件变化后的隐藏、撤回/关闭/其他工作区隔离、桌面归档、提醒/指标对照与真实提速；Continue/重启/真实流事件仍待桌面验收。

### 3.3 桌面真实宿主 review 被静态 `remaining` 否决（v3.44 修复，待重启复测）

- 任务 `t-124c501e`（“好几轮了…review 就没启动”）的 metrics：`m2.calls: start ok=true 1741ms、review ok=true 1950ms`、`m2.fallbacks: 1`；M1 回答到 fallback 通知约 1.99s（<3s，排除超时）。最终 stage 为 `accepted {text, fallback:true}`，无 review。
- 根因：start 返回的 assignment 带 `remaining:["根据调查结论决定修复或验证 review 启动"]`；review 把 `remaining` 当 `actionable`，而 `finish` 要求 `actionable` 为空。M2 review 的回复（很可能为 `finish`）在写入前被判 `valid=false` 丢弃；fallback 收尾又覆盖 stage report，因此“M2 写了但没写进来”。原始 review 文本未落盘，无法进一步区分 `finish` 被拒还是回复形状无效。
- v3.44 修复：`finish` 只要求 `delivered=true`，不再看 `actionable`；`remaining` 仅作为 start 的计划提示。新增回归测试（`dev-controller` 24 项、`dev-prompts` 断言）并同步设计样例。
- **桌面复测（v3.44）**：任务 `t-9cd098ea` 的 start `remaining` 非空（两项），回答后 review 返回 `finish` 被接受，`fallbacks=0`、任务 `done`；`t-d72afd1f` 的 review 也正常落盘（2977ms）。
- 未验证：真正无效的 JSON/形状仍走 fallback 且被拒原文尚未持久化；review 3 秒超时另见 3.4。

### 3.4 桌面真实宿主 review 3 秒超时（未修复）

- 任务 `t-5f1f7c6f`（“验证”）：metrics `review ok=false 3006ms reason="timeout: no planner reply within 3000ms"`、`fallbacks=1`，最终 `accepted {text, fallback:true}`。
- 成功任务的 review 耗时已接近上限：`t-d72afd1f` 2977ms、`t-9cd098ea` 1941ms；start 也有 3258ms（上限 4000ms）。下限写死在 `src/dev/prompts.ts` 的 `M2_DEADLINE_MS`，`maxReviewMs` 未暴露为插件配置。
- 下一步建议：将 review 截止放宽到 8–10 秒（start 相应放宽）或做成配置；修后需重启桌面并重测“验证/remaining 非空”两类任务。

## 4. 未实现与已知风险

- **资料范围**：附件（图片/Office/PDF）、目录、URL、知识目录未接入；显式文件之外不解析用户意图。
- **真实宿主未验证**：`pre-step`/`turn-stopping`/`steer`/`followup` 顺序、`ctx.tools.execute` 的 `read` schema 与 `tools/*` 触发、插件进程内 `node:sqlite`、`ctx.workingDirectory`/`sandboxPolicy` 实际返回。
- **模型**：DeepSeek `deepseek-v4-flash` 已实测拒绝 `reasoningEffort=low`（只接受 off/high/max），真实模型中已通过重试 `off` 恢复；`CAPTURE/CURATE/ADVISE` 真实 JSON 质量未知；CLI 探针未触发知识归档（investigate 阶段未归档），也未验证真实提速。真实流事件在 CLI 不存在，桌面是否正常发布 `agent/assistant-stream` 待验收。
- **真实入口**：headless 的 `agent.model.current()` 返回 `{}`，已用 `agent.options` 回退修复；桌面随包版本的模型对象形状与 headless 是否一致未验证。CLI 探针靠测试 hook 在 `agent/pre-step` 选 dev，不代表桌面 UI 点击切换。
- **范围**：`scope.ts` 把 `ctx.workingDirectory.get()` 纳入授权根；若宿主把工作目录切到沙箱授权外，可能比严格授权更宽，需按真实宿主收紧。
- **主题键**：`knowledgeTopic` 按目标文本规范化（96 字符截断、无哈希）；措辞不同的同一业务主题不会自动归并。
- **材料**：长文件分块与初始/补读预算为 6000/6000 字符；`materialSeen` 以 `D1..` 编号记忆，若用户中途改口增加/减少文件导致编号变化，可能重复/漏预取；Continue/恢复会从任务真实用户输入重建材料，但已读块记忆不持久化，长文件在恢复后可能需要再次补读；中断恢复只在材料完整时注入 `M1.DOCUMENT`。
- **指标**：M1 用量仅最后一次流尝试；测试时钟固定时耗时为 0；跨重启不合并历史。
- **复核失败可观测性**：review 的 `ok=true` 只表示 provider 取回文本；JSON 解析失败或形状无效仍走 fallback，且被拒原文、失败原因未落盘（stage report 会被 fallback 覆盖），只能靠 metrics 的 `ok/duration/tokens` 与时间差推断。v3.44 未补持久化。
- **归档时机**：归档为后台任务，不阻塞复核/交付；headless 一次性进程在复核后立即退出会截断 CAPTURE/CURATE（实测首个任务 `knowledge=0`，进程存活 12s 后才发布）。桌面常驻时是否足够完成未验证；若需保证一次性运行归档，需在最终 finish 增加有界等待或退出前 flush。
- **多实例**：owner 锁基于锁文件 PID；未做真实跨进程并发/陈旧锁竞争验收。

## 5. 证据记录模板

每次真实宿主验收记录一行，附日志/截图路径；无法确认的字段写“未验证”，不要填推测值。

| 日期 | 构建 | 场景 | 输入 | 观察结果 | 证据 | 结论 |
|---|---|---|---|---|---|---|
|  |  |  |  |  |  | 未执行 |
