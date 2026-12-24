# CODING-ACCEPTANCE-V1 — 研发模式 V1 验收状态与 G7 清单

**状态（2026-12-24，v3.40）　G7 未通过：已做 npm CLI headless 真实宿主探针，桌面 GUI 与真实编码交付未验收。** 本文只记录当前证据边界和需要在真实桌面 DSH 上完成的验收步骤，不把假宿主测试写成真实宿主验收。

**目录**

- [1. 当前结论](#1-当前结论)
- [2. 已有确定性证据](#2-已有确定性证据)
- [3. G7 真实宿主验收清单](#3-g7-真实宿主验收清单)
- [4. 未实现与已知风险](#4-未实现与已知风险)
- [5. 证据记录模板](#5-证据记录模板)

## 1. 当前结论

- G0 设计、基线与宿主探针已完成；G1–G5 与 G6 的提醒、指标、显式文件资料已有确定性实现。
- G6 只支持用户消息中用反引号或 `@path` 明确指名的**工作区文件**；附件、目录、URL、知识目录和真实 `read` 代读尚未验收。
- **G7 未通过**：v3.40 用随包 npm CLI `0.1.0-rc.6` 的 **headless profile + 临时 `DSH_HOME` + 真实 DeepSeek 模型**做了首次真实宿主探针：插件成功加载，研究模式真实注入 `【开篇硬约束 · COG-1】`；编码模式暴露并修复了两处真实问题（`agent.model.current()` 为空导致 M2 无路由；DeepSeek 不接受 `reasoningEffort: low`），但 M2 重试在该环境仍遇 `TRANSPORT`，真实编码任务回退 M1 并在结束时候选任务取消，**未产生 stage/observation/knowledge**。
- 桌面 GUI、Continue 按钮、真实 `steer`/`followup` 时序、真实 `read` 代读与真实编码交付均未验收；不要以 `test/dev-*`、`offline`/`sim` 或 CLI headless 的结果替代。

## 2. 已有确定性证据

| 范围 | 实际结果 | 能证明什么 | 不能证明什么 |
|---|---|---|---|
| `test/dev-store` | 11/11 | schema/版本、项目工作区、任务/输入账本、观察、事务回滚 | 插件进程内 `node:sqlite` 与并发 |
| `test/dev-scope` | 42/42 | Git/目录身份、符号链接/越界、Windows 大小写、宿主 API 缺失回退 | 真实 `ctx.workingDirectory`/`sandboxPolicy` 返回值 |
| `test/dev-observations` | 24/24 | 消息证据配对、失败/越界/压缩去重 | 真实 `tools/*` 事件组合 |
| `test/dev-prompts` | 5/5 | 运行时提示词与设计逐字一致、M1/M2 包校验 | 真实模型输出质量 |
| `test/dev-knowledge` | 16/16 | 发布/证据/版本/撤回/隔离/导出 | 真实 `CAPTURE/CURATE` JSON、多进程并发 |
| `test/dev-advice` | 7/7 | 信号检测、提示校验与预算、指标计算/落盘 | 真实 M2.ADVISE、真实冲突时机 |
| `test/dev-material-runtime` | 12/12 | 显式路径提取、分块、失败/截断文档、注入 reader、`file_path`+meta 分页、宿主编排失败路径 | 真实 `ctx.tools.execute` 批次结果形状 |
| `test/dev-controller` | 22/22 | 阶段循环、Continue、插话、归档、提醒、材料 `need_materials`、Continue 材料恢复、M2 路由回退与 effort 重试 | 真实主机监听器顺序、真实模型/宿主 |
| npm CLI headless 真实探针（v3.40，非桌面） | 部分 | 真实 Cordis 加载插件、研究模式真实注入、真实模型回答、M2 无路由/effort 问题复现与修复 | 桌面 GUI、真实编码交付、M2 transport 原因 |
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

### 3.1 npm CLI headless 探针记录（v3.40，非桌面验收）

- 环境：`dsh 0.1.0-rc.6` headless profile，临时 `DSH_HOME`（仅 `dsh-base`、`dsh-headless`、`@local/cog-1`），真实 `deepseek-official/deepseek-v4-flash`，临时合成工作区；测试 hook 在 `agent/pre-step` 选 dev 模式（不改产品代码与用户 profile）。
- 已观察：
  - 插件 `apply()` 在真实 Cordis 加载成功，研究模式 `alwaysOn` 下 M1 收到 `【开篇硬约束 · COG-1】`，真实模型正常回答；会话 JSONL 出现 COG-1 注入。
  - 编码模式首轮 `agent.model.current()` 为 `{}`，M2 无路由；修复为回退 `agent.options`。
  - 修复后 M2 请求到 provider，`low` 被以 `UNSUPPORTED_REASONING_EFFORT` 拒绝；增加一次 `off` 重试。
  - 重试仍报 `TRANSPORT DeepSeek API stream from https://api.deepseek.com failed`（同环境 M1 可正常回答）；编码任务回退 M1，结束时任务 `cancelled`，DB 只有 project/workspace/task，无 stage/observation/knowledge。
- 结论：CLI 真实宿主证据只覆盖“插件加载 + 研究注入 + 缺陷复现/修复”；**不能记作 G7 通过**。下一步需定位 M2 transport（代理、模型参数或调用上下文）并在桌面宿主上复验。

## 4. 未实现与已知风险

- **资料范围**：附件（图片/Office/PDF）、目录、URL、知识目录未接入；显式文件之外不解析用户意图。
- **真实宿主未验证**：`pre-step`/`turn-stopping`/`steer`/`followup` 顺序、`ctx.tools.execute` 的 `read` schema 与 `tools/*` 触发、插件进程内 `node:sqlite`、`ctx.workingDirectory`/`sandboxPolicy` 实际返回。
- **模型**：DeepSeek `deepseek-v4-flash` 已实测拒绝 `reasoningEffort=low`（只接受 off/high/max）；已加“被明确拒绝时重试一次 off”的降级并有假宿主测试，但**尚未在真实模型上验证重试成功**。CLI headless 中 M2 重试仍报 `TRANSPORT`（同环境 M1 可回答），原因未定位；`CAPTURE/CURATE/ADVISE` 真实 JSON 质量未知；未验证真实提速。
- **真实入口**：headless 的 `agent.model.current()` 返回 `{}`，已用 `agent.options` 回退修复；桌面随包版本的模型对象形状与 headless 是否一致未验证。CLI 探针靠测试 hook 在 `agent/pre-step` 选 dev，不代表桌面 UI 点击切换。
- **范围**：`scope.ts` 把 `ctx.workingDirectory.get()` 纳入授权根；若宿主把工作目录切到沙箱授权外，可能比严格授权更宽，需按真实宿主收紧。
- **主题键**：`knowledgeTopic` 按目标文本规范化（96 字符截断、无哈希）；措辞不同的同一业务主题不会自动归并。
- **材料**：长文件分块与初始/补读预算为 6000/6000 字符；`materialSeen` 以 `D1..` 编号记忆，若用户中途改口增加/减少文件导致编号变化，可能重复/漏预取；Continue/恢复会从任务真实用户输入重建材料，但已读块记忆不持久化，长文件在恢复后可能需要再次补读；中断恢复只在材料完整时注入 `M1.DOCUMENT`。
- **指标**：M1 用量仅最后一次流尝试；测试时钟固定时耗时为 0；跨重启不合并历史。
- **多实例**：owner 锁基于锁文件 PID；未做真实跨进程并发/陈旧锁竞争验收。

## 5. 证据记录模板

每次真实宿主验收记录一行，附日志/截图路径；无法确认的字段写“未验证”，不要填推测值。

| 日期 | 构建 | 场景 | 输入 | 观察结果 | 证据 | 结论 |
|---|---|---|---|---|---|---|
|  |  |  |  |  |  | 未执行 |
