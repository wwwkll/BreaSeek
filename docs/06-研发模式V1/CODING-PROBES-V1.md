# CODING-PROBES-V1 — 宿主 API 探针报告（G0）

> 日期：2026-12-24
> 执行：`host-probe`（task-2）；面向 `lead`、G1 实现与设计复核
> 环境：DSH Desktop `0.2.2-rc.5`，Electron `44.7.0`，随包 Node `24.21.0`，`DSH_PROFILE=desktop`，profile 目录 `C:\Users\123\.dsh\profiles\desktop`
> 安装与 checkout：`D:\deepseek harness\resources\app.asar\dsh\node_modules\@deepseek-ai\`（下文包路径均相对此处）；当前会话工作区 `D:\deepseek harness\插件`
> 证据边界：**本报告区分“源码验证”“运行期验证（探针/真实日志）”“未验证”。** 未修改产品代码、profile、插件安装状态或其他文档；唯一写入的文件是本报告。

## 目录

- [0. 结论速查](#0-结论速查)
- [1. 命令处理器、agent 与 followup](#1-命令处理器agent-与-followup)
- [2. Agent 续写 / 取消 / 生命周期与工具事件](#2-agent-续写--取消--生命周期与工具事件)
- [3. systemPrompt 章节注册、顺序与回读](#3-systemprompt-章节注册顺序与回读)
- [4. 工具事件字段与 callId 配对](#4-工具事件字段与-callid-配对)
- [5. 会话 id、工作区/授权根、ctx.storage、ctx.tools.execute](#5-会话-id工作区授权根ctxstoragectxtoolsexecute)
- [6. 插件宿主里的 node:sqlite](#6-插件宿主里的-nodesqlite)
- [7. 客户端 session.command 的宿主回读](#7-客户端-sessioncommand-的宿主回读)
- [8. G1 追加实测：cog1 KV unit 升版/加表](#8-g1-追加实测cog1-kv-unit-升版加表)
- [9. 未验证项与开放问题](#9-未验证项与开放问题)
- [10. 复现命令与证据索引](#10-复现命令与证据索引)

## 0. 结论速查

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| 1 | 命令 handler 能否拿到可用 agent 并调用 `agent.followup` | **能**：`CommandInvocation.agent` 是活的 `Agent`；真实 handler（`dsh-command-goal`）已在调用 `followup(createUserMessage(...))`。`followup` 空闲即开会话回合，运行中排入 `next-turn`，中止后唤醒输入重定向到下一回合。 | 源码验证；运行期行为归因**未验证** |
| 2 | `steer`/`cancel`、`agent/pre-step`、`agent/turn-stopping` 的真实签名与安全续写 | 见 §2。安全续写首选：`agent/turn-stopping` 里 `agent.steer(非空 UserMessage)`；此时本步 `toolSet` 已 `dispose`，不得复用；prompt 装配在 `agent/pre-step` **之前**，模式路由不能靠 pre-step。 | 源码验证；运行期监听器行为**未验证** |
| 3 | `systemPrompt` 章节注册/顺序/回读 | `ctx.systemPrompt.section({name, order, text})` 经 `ctx.effect` 注册；升序、同序按名称；重名抛错；**无 list 方法**，回读只能走 `assemble()` 或 `system-prompt/assemble` waterfall。现有 `cog-1:executor` 在 550。 | 源码验证；宿主内回读**未验证** |
| 4 | 工具事件字段；`tool/call` 与 `tool/result` 配对 | 服务事件是复数：`tools/pre-execute`、`tools/execute`、`tools/post-execute`、`tools/result`；会话日志是单数：`tool/call`、`tool/result`。配对键：`tool/call.data.callId` ↔ `tool/result.data.message.toolCallId` ↔ `message.source.callId`。真实日志 135 个会话、10,911 条 `tool/result`，**0 例不配对**。 | 源码验证 + 运行期日志验证 |
| 5 | 会话 id、工作区/授权根、`ctx.storage`、`ctx.tools.execute` | 会话 id 取 `agent.session.id`/`agent.id`（`session-<uuid>` 为主，按不透明字符串处理）。工作区根 = session `header.cwd`；有效目录用 `ctx.workingDirectory.get(session)`。写入边界由 `ctx.sandboxPolicy.resolve({session})` 给出（`workspace-write` 下 workspace + 额外根 + 临时目录；读取不设限）。`ctx.storage` 是宿主 KV 注册表；当前 profile 实际落盘为 `C:\Users\123\.dsh\storages\cog1.json`（70 条 switch 记录）。`ctx.tools.execute` 可带 `agent` 程序化执行，按 `results[].callId` 配对，不带 `log` 不写根 `tool/call`/`tool/result`。 | 源码验证 + 运行期文件/日志验证；插件内调用**未验证** |
| 6 | 插件宿主是否能 `node:sqlite` | **宿主运行时具备能力**：DeepSeek Harness.exe 以 `ELECTRON_RUN_AS_NODE=1` 运行时 Node 24.21.0，`require('node:sqlite')` 可用，`DatabaseSync(':memory:')` 建表/写入/查询成功；随包 `dsh-session-query-sqlite` 也动态 `import('node:sqlite')` 并在 base/web 组合中挂载。**但默认组合 `openAt: never`，从不打开 SQLite；运行中插件进程内直接执行未验证。** | 运行期（Electron-as-node）验证；插件进程内**未验证** |
| 7 | 客户端 `session.command` 是否有宿主回读 | **通用 `session.command(line)` 没有**：它只返回 `{ok, value:{matched}}`，丢弃 `CommandExecution.result`。宿主会持久化 `command/run`/`command/done`（含 `kind`/`text`/`sourceEventSeq`），UI 命令服务能拿到 `result.value.result` 并触发 `command/executed`；但当前插件的 client 无法通过该 API 读回文本/状态。`/cog1 status`/`state` 仍是权威回读。 | 源码验证；运行期回读**未验证** |
| 8 | 已有 v1 `cog1` 数据时改 `version:2` + 增表会怎样 | **实测**：不带 `compatibleVersions` 直接 v2 → `version-mismatch` 打开失败（旧文件不动）；带 `compatibleVersions:[1]` → 旧表保留、新表为空、下一次写入把文件升为 v2 且保留旧数据；旧插件再打开 v2 会 `version-mismatch`（不删数据）。保持 `version:1` 增表虽可用，但旧插件下一次写入会**静默丢掉 `mode` 表**。 | 运行期后端验证（真实文件副本 + 安装包 `JsonStorageBackend`）；经运行中插件 ctx.storage **未验证** |

---

## 1. 命令处理器、agent 与 followup

### 1.1 结论

- **命令 handler 拿到的 `agent` 是活的 `Agent`**，不是只读描述对象；handler 可直接调用 `agent.followup(...)`、`agent.steer(...)` 等。源码与官方 handler 均可证。
- **`followup` 的投递语义**（源码验证）：
  - `idle`：唤醒驱动器，开新回合；该消息成为该回合的普通用户消息。
  - `running`：进入 `next-turn` 队列；当前回合结束后，由仍活着的驱动器在下一回合领取。
  - 当前活动处于 abort 收敛过程时：`send` 把唤醒输入重定向为 `next-turn`，并在被中止活动收敛到 idle 后再唤醒；`disposed` 取消则输入留在队列中不唤醒。
- **消息必须是完整 `UserMessage`**：`{id, role:'user', content, source}`；`createUserMessage` 要求显式 `source`，inbox 不补 `id`/`source`。非人类生产者必须自报 `source`，不能依赖“省略 source 会解析为 user”的注释说法（见 §1.4）。
- **运行期未验证点**：本次没有修改插件来在真实运行进程里调用 `followup` 并隔离观察 idle/running 两态；真实日志能证明命令确实执行、后续确实有回合/续写，但不能把后续回合唯一归因于某个 handler 的 `followup`。因此“handler 调 followup→开回合”的**行为归因**标为未验证；源码链与官方实现足以支持实现，但上线前仍应做一次最小真实插件测试。

### 1.2 源码证据

| 事实 | 位置 | 要点 |
|---|---|---|
| `CommandInvocation` 带活 agent | `dsh-commands/src/types.ts:41-58` | `{ commandId, agent: Agent, rawInput, attachments, signal }`；`CommandDefinition.handler: (invocation) => CommandResult \| Promise<CommandResult>` |
| 命令执行入口拿到 agent | `dsh-commands/src/index.ts:360-431` | `@Remote execute(agent: Agent, line, submittedAttachments, signal)`；`execute` 用传入的 agent 查命令、写生命周期、构造 `invocation`（421）、调用 handler（424）、`normalizeResult`（425） |
| 生命周期日志 | `dsh-commands/src/index.ts:373-388` | 先写 `command/run`（含 `commandId,name,args,source:{kind:'user'}`），结算写 `command/done`（`kind,text?,sourceEventSeq?`） |
| 官方 handler 真调 `followup` | `dsh-command-goal/src/index.ts:117-123` | `submitObjectiveAttachments` 调 `invocation.agent.followup(createUserMessage({content:[...attachments,{type:'text',text:'Reference attachments for the goal objective.'}], source:{kind:'user'}}))` |
| 会话控制器的普通 prompt 路径 | `dsh-api-session-controller/src/commands.ts:332,364,373-374` | 普通消息走 `createUserMessage`；`request.mode==='steer' ? agent.steer(message) : agent.followup(message)` |
| 人类/重试来源校验 | `dsh-api-session-controller/src/commands.ts:390-409` | `hasPromptRequest` 要求 `source.kind==='user'||'retry'` 且带 `rpcId`；非人类来源不当作普通用户 prompt |
| `followup` 定义与注释 | `dsh-agent/src/runtime-types.ts:247-252` | “Queue an ordinary follow-up turn and wake the driver. The item becomes the sole ordinary message of its own turn.” |
| `steer`/`inject` 定义 | `dsh-agent/src/runtime-types.ts:254-271` | `steer`：idle 起回合，running 在下一 step 边界消费；`inject`：不唤醒，可能错过已 claim 的 pre-step |
| 队列语义 | `dsh-agent-loop/src/agent.ts:171-190` | `followup = send(input,'next-turn',true)`；`steer = send(input,'next-step',true)`；`inject = send(input,'next-step',false)` |
| 唤醒调度 | `dsh-agent-loop/src/agent.ts:235-287` | 运行中只给 maintenance/aborted wake 记 latch；idle 才真正开 driver；`kick` 在 `turn()` 返回 true 时循环 |
| 回合边界消费 | `dsh-agent-loop/src/agent.ts:433-438` | 回合结束仍有 `inbox.hasPending` 时重置 abort/step 并 `return true`，由 `kick` 继续开下一回合 |
| 取消 | `dsh-agent-loop/src/agent.ts:192-202` | `cancel(cause, options={})`：清 inbox（除非 `keepInbox`）、中止非 idle 活动；无活动时 no-op |
| 取消原因 | `dsh-session/src/types.ts:193-201` | `{kind:'user'} \| {kind:'parent'} \| {kind:'hook',reason} \| {kind:'disposed'}` |
| 空闲等待 | `dsh-agent/src/runtime-types.ts:215-221` | `whenIdle()` 等当前 whole-agent 活动收敛；不标识某条消息的结算 |

### 1.3 在 cog-1 中怎么用

- **命令 handler** 可安全调用 `agent.followup(message)`；消息用现有 `internalMessage`/`internalControl` 或 `createUserMessage` 构造，显式写 `source`。
- 若命令只想“投递下一步上下文、不主动开新回合”，用 `agent.inject(message)`（无唤醒）或 `agent.steer(message)`（开/续当前回合）；不要用 `followup` 表达 steer。
- **不要在命令 handler 内 await 整个回合**：`followup`/`steer` 是同步入队+唤醒；等待完成会阻塞命令结果和 UI。需要等待时用 `agent.whenIdle()`，但注意它不标识某条消息，且可能包含替换工作。
- **运行中命令**：命令本身不占回合；命令执行与 agent 回合可并行。命令 handler 里 `followup` 会在当前回合后追加一个回合；若想插入当前回合的下一步，必须用 `steer`。
- **取消**：`agent.cancel({kind:'user'})` 会丢弃 pending inbox（含未消费的 followup/steer）；需要保留队列时传 `{keepInbox:true}`（`CancelOptions`，`runtime-types.ts:43-51`）。本插件不要假设 `cancel` 后还能收到旧队列。

### 1.4 消息构造、来源与“非空正文”

- `UserMessage` 形状（`dsh-llm/src/message.ts:139-164`）：`{id, role:'user', content, source}`；`NewUserMessage = Omit<UserMessage,'id'|'role'>`（202）；`createUserMessage` 要求 `source`（246-253），并生成新 id、深冻结。
- 现有 `src/util.ts` 的 `internalMessage`/`internalControl` 已构造完整冻结消息；`source.kind='continuation'`、`form:'notice'`（既有实现）。G1 继续沿用，别改成只传 `{content, source}` 的裸对象。
- **来源区分**：
  - `dsh-tool-goal/src/authority.ts:74-83` 注释称“省略 source 会解析为 user”，并据此检查 `hasDirectHumanInput`（只认 `event.type==='user/message' && event.data.source.kind==='user'`）。
  - 但在 `dsh-agent` 类型、`createUserMessage`、`inbox.ts` 中未发现“省略 source 归一化为 user”的实现；`UserMessage.source` 是必需字段，inbox 也不补全。
  - 结论：**不要把该注释当行为保证**；这是未验证/可能过时的说法。非人类生产者始终显式给 `source`（如 `continuation`/`notice`），不要冒用 `user`，否则会被 `hasDirectHumanInput` 等判为直接人类输入。
- **续写正文非空**（AGENTS.md 约束；运行时日志佐证）：
  - 扫描 135 个真实会话日志：`source.kind==='continuation'` 的 `user/message` 共 1,587 条，全部发生在 turn 打开期间；其中 `form:'notice'` 1,247 条，正文长度最小 64、最大 124,442，**全部非空**；另有 `part` 形式 340 条（`source:{kind:'continuation',part,total,...}`），其中 10 条 `content: []`（空 block 数组，非空文本反例来自别的生产者，不是 cog-1 notice）。
  - 实现约束不变：cog-1 发出的续写必须是**非空文本**；不要构造 `content: []` 或空 text 的 continuation。`internalControl` 应在构造处拒绝空正文（现有实现已按 AGENTS 执行）。
  - 多段长续写时 `part/total/summary` 可用于分段；`notice` 样本最大 124 KB，说明真实运行中已有很长的 notice（不是每次都很短），但不要据此放开截断或人为上限。

### 1.5 运行期证据（真实会话日志）与边界

扫描 `C:\Users\123\.dsh\sessions` 下 135 个 `session.v4.jsonl.zstd`（逐帧 zstd 解压，事件级统计）：

- 命令真实运行：`/cog1` 497 次、`/permission` 19 次、`/compact` 3 次；全部有 `command/run` 配对 `command/done`。
- 观察到的组合（例如 `session-67120e66-...`）：
  - `openTurn=0`：`command/run` → `command/done` → `agent/inbox/spliced` → `turn/start` → …（111 次）；但日志无法区分随后消息是用户提交还是 handler 的 `followup`。
  - `openTurn=1`：`/cog1 on` 在回合进行中执行；`command/done` 后先出现 `assistant/message`、`step/end`，之后才有收尾/续写；说明运行中命令不占回合、也不会阻塞当前回合。
  - `/compact`：`done=success` 后同回合出现 `step/start`、`user/message(source=user)` 等，由 compaction 域驱动，不是 `session.command` 回读证据。
- 归因限制：日志没有“该 splice 由哪个 handler 触发”的标记；不能从日志证明某次新回合来自 handler 的 `followup`。**结论仍为源码可证、运行期未隔离验证。**

---

## 2. Agent 续写 / 取消 / 生命周期与工具事件

### 2.1 真实签名与语义

| 事件/方法 | 签名（安装版） | 语义与注意点 | 证据 |
|---|---|---|---|
| `agent.followup` | `(message: UserMessage): void` | 新回合；idle 立即唤醒，running 排 `next-turn`；abort 收敛后重定向；`disposed` 取消则滞留 | `dsh-agent/src/runtime-types.ts:247-252`；`dsh-agent-loop/src/agent.ts:171-190,235-287,433-438` |
| `agent.steer` | `(message: UserMessage): void` | 送入 `next-step` 并唤醒；idle 起回合；running 在下一 step 边界消费；被 reject 的 step 会让 steering 留到下次唤醒 | `runtime-types.ts:254-261`；`agent.ts:184-186` |
| `agent.inject` | `(message: UserMessage): void` | 送入 `next-step` **不唤醒**；running 会在最近后续 step 边界领取；可能错过已 claim 的 pre-step | `runtime-types.ts:263-271`；`agent.ts:188-190` |
| `agent.cancel` | `(cause: AgentCancelCause, options?: {keepInbox?: boolean}): void` | 清队列（除非 keepInbox）+ 中止活动；无活动时 no-op；abort 后留队列用 keepInbox | `runtime-types.ts:43-51,205-213`；`agent.ts:192-202` |
| `agent.send` | `(message, target: 'next-turn'\|'next-step', wakeup: boolean): void` | 底层投递；waking 输入在 abort 收敛期间被改投 `next-turn` | `runtime-types.ts:234-245`；`agent.ts:171-190` |
| `agent.whenIdle` | `(): Promise<void>` | 等 whole-agent 收敛（含 maintenance 与替换工作），不标识单条消息 | `runtime-types.ts:215-221` |
| `agent.runMaintenance` | `<T>(task: (signal) => Promise<T>): Promise<T>` | 仅 true idle 启动；期间公开 status 仍 `idle`；唤醒输入留在 inbox 到任务结算 | `runtime-types.ts:223-232` |
| `agent/pre-step` | waterfall `(payload:{agent,messages:UserMessage[],turn,step,signal,modelSelection}, next:()=>Promise<PreStepDecision>): Promise<PreStepDecision>` | 决定是否进入该 step、是否替换消息；**在 prompt 装配与 `tools.resolve` 之后**触发 | `runtime-types.ts:341-358`（事件 351）；`agent.ts:289-323` |
| `agent/turn-stopping` | serial `(payload:{agent,turn,signal}): Promise<void>\|void` | 回合结束且 `nextStep` 为空时触发；listener 可 `steer` 追加工作，机器重读 inbox 后再决定是否结束 | `runtime-types.ts:402-420`（事件 418）；`agent.ts:400-406` |
| `tools/pre-execute` | waterfall `(exec: ToolExecution, next:()=>Promise<PreToolDecision>): Promise<PreToolDecision>` | allow/deny/cancel/ask；按 `exec.agent` 做 scope 过滤 | `dsh-tools/src/events.ts:6-18`；`pipeline.ts:199-225` |
| `tools/execute` | waterfall `(exec: ToolDispatchExecution, next:()=>Promise<ToolExecutionResult>)` | 仅允许改 `exec.signal`；调用身份不可变 | `dsh-tools/src/events.ts:19-29` |
| `tools/post-execute` | waterfall `(exec, result, next): Promise<PostToolDecision>` | accept/replace/enrich/block | `dsh-tools/src/events.ts:31-41` |
| `tools/result` | emit `(exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): undefined` | 冻结的最终结果；监听器失败被隔离；**按 `exec.agent` 过滤** | `dsh-tools/src/events.ts:42-49` |
| `tool/call`（会话日志） | `{turn, step, callId, name, arguments: string}` | `arguments` 是 JSON 字符串；`callId` 为 block.id | `dsh-session/src/types.ts:369`；`dsh-tools/src/batch.ts:247-249` |
| `tool/result`（会话日志） | `{turn, step, message: ToolResultMessage, error?:{name,code,reason?}, meta?: JsonValue}` | 与 `tool/call` 通过 `message.toolCallId`/`source.callId` 配对；带 `sourceEventSeqs:[callSeq]` | `dsh-session/src/types.ts:383-393`；`batch.ts:256-265` |

补充说明：

- `agent/pre-step` 的 `PreStepDecision`（`runtime-types.ts:139-146`）：
  - `{kind:'reject'}`：该 step 不进入模型；`agent.ts:354-357` 把回合结束原因设为 `{kind:'blocked'}`，并**释放本步 `toolSet`**（`agent.ts:396-399`）。
  - `{kind:'enter', messages, startsRequestSeries?: true}`：进入 step；默认决策是“claimed 消息 + 若存在 runtime context 则追加”（`agent.ts:304-311`）。`startsRequestSeries` 只在首步且 `firstAttempt` 为真时生效（`agent.ts:458`），用于请求序列边界（`request/header` 的 `startsSeries`）。
  - **prompt 装配发生在此之前**：`preStep` 先 `tools.resolve`（298）→ `systemPrompt.assemble`（300）→ 再跑 `agent/pre-step`（302-312）。因此不能在 `agent/pre-step` 里改变**本次**系统提示或已创建的 `toolSet`；模式路由要放在 `systemPrompt` section 的 `text(context)`（及 mode 状态提前写入）。
- 工具批次与 `additionalContexts`：`step` 在工具批次结束后把 `additionalContexts` 拼入 `next-step`（`agent.ts:596-602`）。这与 `tools/result`/`tools/pre-execute` 监听器可配合，但不要把程序化 `ctx.tools.execute` 的 `additionalContexts` 误当模型 step 的日志；见 §5。
- `agent/request` 已标记 deprecated（`runtime-types.ts:374`），不要新接。
- `agent/turn-stopping` 的错误/异常传播细节未做运行时验证；从 `dispatch.serial` 的语义看是按序执行，但 listener 抛错对回合收尾的影响未实测（未验证）。

### 2.2 安全续写路径（建议实现）

目标：在一个回合即将结束时，把“下一段工作/续写”交给当前 agent，且不伪造模型 step、不破坏 toolSet 生命周期。

**推荐路径**：在 `ctx.effect` 中注册 `agent/turn-stopping`（按 `exec`/`payload.agent` 过滤到本插件的会话），在 listener 内：

1. 用当前权威状态判断是否还需要续写（例如开发模式仍有未完成的阶段）。
2. 构造完整、非空正文的 `UserMessage`：`createUserMessage` 或现有 `internalControl`，显式 `source:{kind:'continuation', form:'notice', ...}`。
3. 调用 `agent.steer(message)`。
4. 返回（不要自己开 step / 不要调 `ctx.tools.execute` 冒充模型调用）。机器回到 `agent.ts:401-406`：
   - `inbox.nextStep.length > 0` → 跳过 `break`，`target='next-step'` → 新一轮 `preStep`（重新 `tools.resolve` + `systemPrompt.assemble`）→ 新的 `step`，仍属同一 turn、同一 AbortSignal。
   - 若 listener 抛错导致 turn 失败，或 steer 后仍为空，则回合按原逻辑结束——这部分未实测。

**不要做**：

- 不要在 `agent/turn-stopping` 里复用当前 step 的 `toolSet` 或 `request/header`：`decision.toolSet.dispose()` 在 `agent.ts:398` 已先执行，早于 `turn-stopping`（401-404）。需要工具时让下一步的 `preStep` 重新 resolve。
- 不要把“切换模式提示词”寄托在 `agent/pre-step`：本次 `systemPrompt.assemble` 已完成（300 早于 302）。
- 不要用空的 continuation 或 `content: []` 作为触发；空正文会踩 DeepSeek `UNSUPPORTED_CONTENT` 的已知约束（AGENTS.md）。
- 不要在 `agent/pre-step` 返回 `{kind:'enter', messages}` 时丢掉 runtime context（默认会附加 `context`，见 304-311）；若接管消息数组，要显式保留所需 runtime-context（或确认不需要）。`reject` 会以 `blocked` 结束回合，不是“跳过这一步继续”。
- 工具被拒绝/不可用时，不要改用 shell 或直接读盘绕过：`ctx.tools.execute` 是资料代读的唯一通路，且仍走 `tools/pre-execute`、guards、approval（见 §5）。

---

## 3. systemPrompt 章节注册、顺序与回读

### 3.1 注册与顺序

- API：`ctx.systemPrompt.section({ name, order, text, interpolate?, complete? })`（`dsh-system-prompt/src/index.ts:52-76,485`）。`text` 可为字符串或 `(context: AssembleContext) => string`；`AssembleContext` 含 `agent?`、`modelSelection?`（`runtime-types.ts:18-25`；`dsh-system-prompt/src/index.ts:42-50`）。
- 现有注册：`src/plugin.ts:124-131` 通过 `ctx.effect(() => ctx.systemPrompt.section({ name:'cog-1:executor', order:SECTION_ORDER, text:(context)=>... }))`；`SECTION_ORDER = 550`。
- 排序：按 `order` 升序；相同 order 按 `name` 的 code-unit 排序（`dsh-system-prompt/src/index.ts:57-58`）。
- 已知占位（`dsh-system-prompt/src/index.ts:136-173`）：`PLAN_POLICY=500`、`TEAM_POLICY=600`、`TOOL_BASH=1000`、`TOOLS_SDK=5000`、`DELIVERABLE_FILE_REFERENCES=9000`、`STRUCTURED_OUTPUT=9900`、`HARNESS_SOURCE=10000`、`WEB_SURFACE=10100`、`DEPLOYMENT_PERSONA_SUFFIX=10200`。`cog-1:executor` 的 550 在 `PLAN_POLICY` 之后、`TEAM_POLICY` 之前。
- 重名：`section()` 遇重复 name 抛错（同 scope）；scoped shadowing 通过 agent ctx；监听/注册必须经 `ctx.effect` 且可解绑（AGENTS）。全局已注册 `cog-1:executor` 的 name 不要复用；为研发模式另建独立 section 名（例如 `cog-1:coding-mode`），并选好插入位置（如靠近 500-600 或按需要）。
- 工具 schema 段落由 `setExecutor` 维护（`dsh-system-prompt/src/index.ts:332-341`），不是插件 `section`；不要把工具清单写进自己的 section 冒充工具注册。

### 3.2 回读

- **没有** `list()`/`get()` 之类的章节列表方法；`systemPrompt` 是 Cordis service，源码中只有 `section`、`context`、`suppressRuntimeContext`、`tools`、`variable`、`refreshContext`、`assemble` 等（`dsh-system-prompt/src/index.ts`）。
- 回读途径：
  1. `await ctx.systemPrompt.assemble(context)` 读取 `PromptAssembly`（`PromptPresentation` 扩展 `tools`；含 `sections` 的 name/text/order、`contexts`、`variables`、`tools`）。`assemble` 会跑 `system-prompt/assemble` waterfall（`index.ts:684-687`），并返回渲染前的结构（`renderPrompt` 在 `297-302`）。
  2. 监听 `system-prompt/assemble` waterfall 观察/改写装配结果。
- 运行期边界：本次**没有**在运行中的插件里调用 `assemble` 做回读；上述为源码验证。`cog-1` 现有面板/命令也未提供 prompt 快照。G1 如需验证，建议加一个只读诊断命令（例如 `/cog1 prompt`）在宿主内调用 `assemble` 并只输出 `sections` 的名称/顺序/长度，不输出敏感正文。

---

## 4. 工具事件字段与 callId 配对

### 4.1 名称澄清

- 任务里写的 `tool/pre-execute` / `tool/result` 并不存在同名事件：
  - **服务/Cordis 事件**：`tools/pre-execute`、`tools/execute`、`tools/post-execute`、`tools/result`（复数 `tools`）。
  - **会话日志事件**：`tool/call`、`tool/result`（单数 `tool`）。
- 监听工具调用用 `ctx.on('tools/pre-execute', ...)` / `ctx.on('tools/result', ...)`；读会话持久化事实用 `tool/call`/`tool/result`（或 `ctx.tools.execute` 的 `results`）。

### 4.2 `tools/pre-execute` 的 `exec`

`ToolExecution = ToolExecutionInput + {rootCallId, token}`（`dsh-tools/src/contracts.ts:175-225`）：

| 字段 | 类型/说明 |
|---|---|
| `callId` | `ToolCallId`，本次调用 id |
| `rootCallId` | 根模型调用 id；嵌套调度会传播 |
| `name` | 工具名 |
| `arguments` | 已解析的 lossless-JSON 并深冻结（**不是** JSON 字符串；会话 `tool/call` 里才是字符串） |
| `agent?` | 调用所属 agent；agent loop 会带；无 agent 的独立执行可能缺省 |
| `toolSet?` | 本步共享的 admission/tool set；conditional tools 需要 |
| `parent?` | PTC/传输子调度标记；根调用无 |
| `signal` | 调用方取消信号 |
| `token` | 执行器分配的 opaque identity |
| `schema?` | 绑定时的工具 schema（PTC 内部调用；不写日志） |

返回 `PreToolDecision`（`contracts.ts:375-379`）：`{kind:'allow'}`、`{kind:'deny', reason, info?}`、`{kind:'cancel'}`、`{kind:'ask', reason?, displayReason?}`。流水线顺序（`pipeline.ts:191-234`）：`tools/pre-execute` waterfall → 若 `ask` 走 `serviceAsk`（`approval.request`；无 approval/无 agent → `APPROVAL_UNAVAILABLE`）→ `checkGuards`（deny）→ 取消检查 → dispatch。

### 4.3 `tools/result` 与 `ToolExecutionResult`

- `tools/result` 在最终结果确定后发出，`exec` 与 `result` 都是深冻结只读快照；监听器失败被隔离（`events.ts:42-49`；`pipeline.ts:407-425`）。
- `ToolExecutionResult`（`contracts.ts:340-361`）：
  - 成功 `{isError:false, value, content, error?, meta?, additionalContexts?, concludesTurn?}`；
  - 失败 `{isError:true, error: ToolFailure, content, meta?, additionalContexts?}`。
- **程序化调用也走同一管道**：`ctx.tools.execute` 的每次 call 都会经过 prepare/dispatch/notify，`tools/pre-execute`、guards、`tools/result` 均会触发；无 `log` 时只是**不写根 `tool/call`/`tool/result` 会话事件**（`dsh-tools/src/executor.ts`；`batch.ts`；`dsh-tools/README.md` 的 “without log still supplies tool scope but no root call/result session events”）。因此监听器不能假设“没有 session 日志就没有程序化调用”。
- 运行期边界：程序化 `ctx.tools.execute` 在运行中插件里触发 `tools/*` 的实证**未验证**；源码路径明确。

### 4.4 callId 配对

- 会话日志：
  - `tool/call.data.callId` = 工具 block id（`batch.ts:247-249`，`block.id`）。
  - `tool/result.data.message` 由 `createToolResultMessage({callId, content, isError})` 构造（`batch.ts:256-265`）：`message.toolCallId = callId`，且 `message.source = {kind:'tool', callId}`。
  - `tool/result` 还可带 `error`、`meta`，并有 `sourceEventSeqs:[callSeq]`；`turn/step` 同时给出。
- 重放/导入校验：`dsh-session/src/index.ts:337-386` 的 `assertMessageEventShape` 要求 `tool/result` 的 `source.kind==='tool'`、`source.callId` 非空、`message.toolCallId === source.callId`（377-385）。**实时 append 的校验较弱**（`createAppendEvent` 只做 surface/role/tool 元数据校验），所以插件不应依赖“写进去就一定会被强校验”，要自己按 callId 配对。
- 程序化调用：`ctx.tools.execute` 返回 `{results:[{callId, result}], additionalContexts, concluded}`；`results[].callId` 直接可用（`dsh-tools/src/executor.ts:19-85`；`src/research.ts:137-140` 已按 `entry.callId === call.callId` 匹配）。
- **运行期验证（真实日志）**：扫描 135 个会话的 10,911 条 `tool/result`，逐条检查 `tool/result.data.message.toolCallId` 与 `tool/result.data.message.source.callId` 一致、且存在更早的 `tool/call.data.callId`：**0 例不配对**。这证明真实运行中配对约定成立。
- 现有 `research.ts` 的配对路径正确：它按 `batch.results[].callId` 匹配结果，而不是解析会话日志；`recoverResearch` 不伪造模型 step 日志，`tools.resolve` + `tools.execute` 在 finally 中 `dispose()`。

---

## 5. 会话 id、工作区/授权根、ctx.storage、ctx.tools.execute

### 5.1 会话 id

- `SessionId = Branded<'SessionId'>`（`dsh-session/src/types.ts:21`），运行时是字符串；按**不透明字符串**保存/比较，不要解析结构。
- 入口：`agent.id`（`dsh-agent/src/types.ts:16-19`，等于 SessionId）与 `agent.session.id`/`agent.session.header`（`runtime-types.ts:190-203`）。
- 真实取值：
  - Web/桌面控制器：`session-${randomUUID()}`（`dsh-api-session-controller/agent.ts:433`）；
  - headless：`session-${randomUUID()}`（`dsh-headless/index.ts:385`）；agent-loop 子会话：`${id}-session-${randomUUID()}`（`dsh-agent-loop/index.ts:342`）；直接用 session store 的缺省：`session-${++counter}`（`dsh-session/src/index.ts:1241`）；
  - 本次观察到的真实 id 形如 `session-65db00ae-819e-49fe-baf9-56e403aa5418`；profile projcache 里有不带 `session-` 前缀的旧键，因此不要假设固定前缀/长度。
- `ownerKey`：建议 `cog1`（宿主配置域）+ 会话 id（原样字符串），例如 `cog1:session-...`；不要用 `cwd` 代替会话身份（同 cwd 可有多个会话）。
- `SessionHeader`（`dsh-session/src/types.ts:95-136`）：`version`、`id`、`createdAt`、`cwd?`、`parentSession?`、`isSeeded`、`origin?:'subagent'`、`delegationDepth?`、`agentPreset?`。`cwd` 是原始项目目录（不可变）。

### 5.2 工作区与授权根（写入边界）

- **有效工作目录**：`ctx.workingDirectory.get(agent.session)` 返回该会话当前生效的绝对目录（`dsh-working-directory/src/index.ts:139-142`）；session header 的 `cwd` 保留原始项目（`index.ts:54`）；`workingDirectory:current` 是会话上下文（`index.ts:101-123`）；`ctx.workingDirectory.set` 可切目录，sandbox grants 独立。
- **权限策略解析**：`ctx.sandboxPolicy.resolve({ session: agent.session })` → `SandboxExecutionPolicy`（`dsh-sandbox/src/index.ts:48-69`）：
  - `mode`：显式 override > 会话 `sandbox/mode` > 部署默认（`dsh-sandbox-policy/src/index.ts:208-220`）；base 配置默认 `process.env.DSH_PERMISSION_MODE ?? 'workspace-write'`（`dsh-base/cordis.patch.yml:243-247`）。
  - `workspaceRoot`：session `header.cwd`；没有 cwd 才回退配置的 `workspaceRoot`（base 里是 `process.cwd()`）（`dsh-sandbox-policy/src/index.ts:223-230`；`dsh-base/cordis.patch.yml:247`）。
  - `additionalWritableRoots`：部署配置 + 该会话 `registerWritableRoot` 注册（`dsh-sandbox-policy/src/index.ts:208-220,244`）；需物理绝对目录，缺失/非目录/符号链接会被拒绝。
  - `sessionId`：opaque 会话标识（agentless 调用无）。
- **`workspace-write` 可写范围**：workspaceRoot + 额外根 + `/tmp` + `os.tmpdir()`（`dsh-sandbox/src/roots.ts:87-105`）；`read-only` 无写根；`danger-full-access` 不受围栏。**读操作不受 fs-sandbox 的写入围栏限制**（`dsh-fs-sandbox/README.md`）；Windows 进程限制会忽略额外根，但 harness 文件工具会遵守。
- **权限预设**：preset 打包 sandbox mode + approval policy（如 `workspace-write`/`danger-full-access`）；审批与沙箱各自执行（`dsh-permission-presets/README.md`）。当前会话：`workspace-write`，approval 禁用，需要审批的操作自动拒绝；插件不要请求提权。
- **`dsh-authorization`** 是凭据/授权流程注册表（`ctx.authorization.registerFlow/list/describe`），**不是**文件系统授权根；不要混用。
- 对 G1 的含义：
  - 资料读取继续走 `ctx.tools.execute`（`read`/`read_image`/Office/Web/MCP）而不是直接读盘；工作区文件服务 `/workspace` 是 Web GUI 的 Remote（`dsh-api-workspace-files`），不是本插件可直接调用的 host ctx 服务；`ctx.fs` 是另一条直接文件通路，但 AGENTS 限定程序代读只走 `ctx.tools.execute` + `recoverResearch` 的批次执行部分。
  - 写入代码/文档同样应受当前会话沙箱/审批约束；若要用 `ctx.tools.execute` 执行写工具，仍会经过 `tools/pre-execute`/guards/approval；无 agent 或审批不可用会 fail closed（`pipeline.ts:440-480`）。**本次未验证**程序化写工具在插件会话中的审批表现；实现应处理 `isError` 并如实报告拒绝，而不是绕过。
  - 会话模式（`mode` 表）应与 sandbox mode/approval 分离：研发模式不是权限预设，不要修改 `permission/preset` 或 `sandbox/mode` 事件来“顺便提权”。

### 5.3 `ctx.storage`

- 架构：`ctx.storage` 是宿主侧注册表与数据形式枢纽；JSON backend 通过 `storage.backend.register('json', backend)` 注册，domain 层经 `storage.backend.get('json').kv.open(descriptor)` 打开 unit（`dsh-storage-json/src/index.ts:39-91,109-119`）；`storage` 本身只对宿主代码可见，不影响模型提示/工具。
- 当前 profile 实际路径：`storage-json` root = `dshHomePath('storages')` = `C:\Users\123\.dsh\storages`（`dsh-base/cordis.patch.yml:179-190`）；`storage-domain` backend 为 `json`。实测该目录：
  - `cog1.json`（v1，`tables.switch` 70 条、`tables.settings` 空表）；
  - `session_projcache.json`、`workspace.json` 等均为 JSON；无 `*.db`/`*.sqlite*` 文件。
- 现有插件取用方式（`src/plugin.ts:202-263`）：
  - `ctx.get('storage')`（或 `ctx.storage`）→ `storage.backend.get('json').kv`（备用 `storage.form('kv')`）→ `facet.open({name:'cog1', version:1, tables:['switch','settings'], hasGlobal:false})` → `loadAll()` → `putRecord/deleteRecord` → 关闭 `close()`；持久化失败时退回 memory-only 并标记。
  - 该路径已在真实 profile 生效（`cog1.json` 中键为 `session-...`，与 switch 表的会话 id 对应）。**这是 ctx.storage 在运行插件中可用的运行期证据**（落盘结果），但本次没有在插件进程内插桩验证调用链；源码与文件互证。
- 数据形状：`single` layout（默认）整 unit 一个 JSON 文件；`per-record` 为每条记录一个带版本戳文档（`dsh-storage-json/README.md:54-62`；`format.ts`）。G1 新增表见 §8。
- 注意：`KvUnit` 本身不序列化并发写；调用方负责顺序（单 write chain）。现有插件用 `void (async () => { ... })()` 逐次写，可能并发交错；G1 增加 `mode` 表时建议把写操作串行化（或复用单一队列），避免旧写覆盖新写。

### 5.4 `ctx.tools.execute`

- 入口：`ctx.tools.execute(input: ToolBatchInput): Promise<ToolBatchResult>`（`dsh-tools/src/index.ts:375-377`）；按 `input.agent` 选择 executor（357-365）。定义见 `dsh-tools/src/executor.ts:19-85`：
  - `calls`：`{type:'tool-call', id, name, arguments: JSON string}[]`；
  - `signal`；`agent?`；`toolSet?`；`log?: {turn, step}`；`maxParallelToolCalls?`。
  - 返回 `{results:[{callId, result}], additionalContexts, concluded}`。
- `research.ts` 现有用法（`src/research.ts:95-140`）：
  - `const toolSet = await tools.resolve({ agent, modelSelection, signal })`；
  - `tools.schemas(agent, toolSet)`；
  - `tools.execute({ agent, signal, toolSet, calls:[{type:'tool-call', id: call.callId, name, arguments: JSON.stringify(args)}] })`；
  - 按 `batch.results.find(entry => entry.callId === call.callId)?.result` 配对；收集 `batch.additionalContexts`；finally `dispose()`。
- 关键行为：
  - 不传 `log` → 不写根 `tool/call`/`tool/result` 会话事件；不伪造模型 step；`research.ts` 保持这一边界（AGENTS.md 要求）。
  - 仍经过 `tools/pre-execute`、guards、approval、`tools/result`；`agent` 决定 scope 与审批路由；无 agent 且遇 `ask` → `APPROVAL_UNAVAILABLE`（`pipeline.ts:440-480`）。
  - `toolSet` 必须在本步有界；`turn-stopping` 时旧 `toolSet` 已 dispose，因此程序化调用要么在独立 `resolve()` 后使用，要么不传 `toolSet`（由 executor 选择）。
  - 被拒绝/失败时返回 `result.isError=true`（或抛错），必须按失败处理；不得改走 Shell/直接读盘。
- 运行期边界：`ctx.tools.execute` 在本插件真实回合中的调用结果、审批交互与 `tools/*` 事件顺序**未验证**（需插件运行期测试）；源码与 `research.ts` 设计一致。G0 仅确认 API 形状与“唯一通道路径”的可行性。

---

## 6. 插件宿主里的 node:sqlite

### 6.1 运行期探针（Electron-as-node，同一可执行文件）

探针脚本 `sqlite-probe.cjs`，在 `$env:TEMP\dsh-hEdEXu\cog-probe` 下用 `Run-Node` 执行（`Run-Node` 使用 `$env:DSH_NODE_EXECUTABLE = D:\deepseek harness\DeepSeek Harness.exe`，设置 `ELECTRON_RUN_AS_NODE=1`）：

```
execPath = D:\deepseek harness\DeepSeek Harness.exe
versions.node = 24.21.0
versions.electron = 44.7.0
require('node:sqlite') OK; keys = DatabaseSync, StatementSync, Session, constants, backup
new DatabaseSync(':memory:') OK
CREATE TABLE t(k TEXT, v INTEGER) / INSERT (a, 7) / SELECT -> [{"k":"a","v":7}]
EXIT=0；无 stderr / warning
```

另测 PATH 上的系统 Node：`C:\Program Files\nodejs\node.exe`，Node `24.15.0`，`node:sqlite` 同样可用、API 相同、查询成功。

### 6.2 宿主侧证据

- 随包版本声明：`resources\runtime\versions.json` → `node: "24.21.0"`；`dsh\desktop-runtime.json` → `nodeVersion: "24.21.0"`, `release.version: "0.2.2-rc.5"`；`C:\Users\123\.dsh\dsh-runtimes\dsh-primary-runtime\runtime.json` → `"node": "24.21.0"`。Electron-as-node 探针显示的 Node 24.21.0 与此一致。
- 第一方宿主包直接依赖：`dsh-session-query-sqlite/src/schema.ts:52` 在 `openSearchDatabase` 中 `await import('node:sqlite')` 并 `new DatabaseSync(actual)`；README 说明 `path` 必需、`journalMode` 可选、FTS5 派生索引。
- 组合挂载：`dsh-base/cordis.patch.yml:150-161` 挂 `session-query-sqlite`，`path: ':memory:'`、`openAt: never`；注释说明 SQLite 默认永不打开，启用部署可覆盖 `openAt` 为 `first-search`/`startup`。`dsh-web-app/cordis.patch.yml:22-30` 同样配置并注明 `first-search` 延迟 `node:sqlite` import。当前 profile `cordis.patch.yml` 未覆盖 `session-query-sqlite`；`C:\Users\123\.dsh\storages` 无 `*.db`/`*.sqlite*` → 默认组合确实没有打开 SQLite。
- 结论：
  - **宿主运行时可以支持 `node:sqlite`**（Node 24.21.0 内置、Electron-as-node 实测、第一方宿主代码动态 import 且已挂载）。
  - **运行中插件进程内是否可直接 `import('node:sqlite')` 未验证**：Electron-as-node 等于同一 Node 引擎，但不是插件所在进程（插件运行在 DeepSeek Harness 的 Electron 主/宿主进程内）；且默认 `openAt: never` 意味着当前会话未实际打开过 SQLite。`coding-mode-v1.check.mjs` 在 PATH Node 下跑通只证明算法，不证明宿主插件内可用。
  - 建议 G1：用 `await import('node:sqlite')` + try/catch 探测；不可用或 `OPEN`/schema 失败时回退到 `ctx.storage`（KV）或内存并置降级标记；不要把 PATH Node 或 `check.mjs` 的结果当宿主证明。FTS5、并发锁、WAL 等未测。

---

## 7. 客户端 session.command 的宿主回读

### 7.1 真实 API 链（源码验证）

| 层 | 行为 | 证据 |
|---|---|---|
| 插件 client | `binding.session.command(line)`；注释明确“无法读 Host 真相” | `client.js:46`；`client.js:9-12,396-401,621,739-743,767` |
| 会话 client 方法 | `async command(line)` → `remote.commands.execute(sessionId, line, [])`；映射为 `{ok:true, value:{matched: result.value !== undefined}}`；**不返回 `result.value.result`** | `dsh-api-session-controller/src/client/sessions/session.ts:406-417` |
| 低层 remote | `SessionCommandsRemote.execute(...): Promise<RemoteResult<object \| undefined>>`，类型上已隐藏 `CommandExecution` | `dsh-api-session-controller/src/client/sessions/remotes.ts:17-25` |
| Host 命令执行 | 返回 `CommandExecution {commandId, result}`；写 `command/run`/`command/done`（含 `kind,text?,sourceEventSeq?`） | `dsh-commands/src/index.ts:360-431`；`dsh-commands/src/types.ts:34-41` |
| UI 命令服务 | `execute()` 取 `result.value.result`；`undefined` → “unknown or malformed command”；handler `error` 视为错误；触发 `command/executed`；宿主日志作为 flow node 呈现 | `dsh-client-ui-commands/src/client/service.ts:407-433,436-450` |

### 7.2 结论

- **通用 `session.command()` 没有向插件 client 回读命令结果**：只有 `matched` 布尔；`/cog1 status`/`state` 的 Host 文本、kind、`sourceEventSeq` 都不会回到调用方。`/cog1` 面板因此一直是“写命令 + 由 Host 持久化/在会话流里显示”，client 不把它当状态源；`/cog1 status|state` 仍是权威读回（client.js 注释已如此说明）。
- **Host 侧并非没有回读面**：`command/run`/`command/done` 是会话日志事件，UI 命令服务能读 `CommandExecution.result` 并派发 `command/executed`；说明宿主有回读/呈现通道，只是不在 `session.command()` 的返回值里。若 G1 需要客户端显示 Host 状态，可选：
  1. 继续用 `/cog1 status`/`state` 作为权威命令，输出直接进入会话流（UI 已能显示命令结果）；client 只在需要时调用，不依赖返回值。
  2. 在 client 插件内接入命令结果消费（`command/executed` 事件或命令服务），或通过自定义 client service/remote 暴露只读状态；这需要新增客户端插件代码与验证，当前仓库没有这条读回。
  3. 若仅需确认命令是否匹配/受理，`session.command()` 的 `{ok, value:{matched}}` 足够；不能据此判断命令业务成功（`command/done` 的 `kind` 可能为 `error`，`matched` 仍为 true）。
- 运行期未验证：本次没有在运行中的 client 里注入监听去验证 `command/executed` 的可见性/时序；以上为安装版源码验证。G1 若采用读回方案，需要一次真实界面实测（含命令失败、handler 抛错、并发命令）。

---

## 8. G1 追加实测：cog1 KV unit 升版/加表

> 背景：现有 `cog1` unit 是 `open({name:'cog1', version:1, tables:['switch','settings'], hasGlobal:false})`。G1 计划新增 `mode` 表；需知道升 `version:2` 或保持 v1 增表的真实后果。以下为**运行期后端实测**（不是仅读源码）。

### 8.1 方法与边界

- 真实数据副本：`C:\Users\123\.dsh\storages\cog1.json`（`unit:{name:'cog1',version:1}`；`tables.switch` 70 条；`tables.settings` 为空表）。
- 使用安装包里的真实 `@deepseek-ai/dsh-storage-json` 的 `JsonStorageBackend`（`lib/index.js`，ESM 动态 import 成功），在 `%TEMP%\cog-probe\storage-vtest` 下对副本执行 `kv.open(descriptor)` → `loadAll()` → `putRecord('mode',...)` → `close()`，随后读取文件对比。**未触碰 profile 真实文件，也未经过运行中的插件/ctx.storage hub**（该边界见 §9）。
- 探针脚本：`%TEMP%\dsh-hEdEXu\cog-probe\storage-vtest.cjs`（可直接复跑）。

### 8.2 实测结果

| 场景 | descriptor | 打开/读取 | 写入后落盘 | 旧插件（v1, tables:switch/settings）再开 |
|---|---|---|---|---|
| A：直接升 v2，不带兼容版本 | `version:2, tables:['switch','settings','mode']` | **失败**：`StorageError code=version-mismatch`，`unit 'cog1': stored version 1 is not accepted by version 2`；文件保持 v1 未改 | — | — |
| B：升 v2 + `compatibleVersions:[1]` + 增 `mode` 表 | `version:2, compatibleVersions:[1], tables:['switch','settings','mode']` | **成功**：`switch` 70 条、`settings` 空、`mode` 空；旧 switch/settings 与原件逐字节等价（JSON 比较 true） | 写 `mode/demo-session` 后：文件 `unit.version` 变 **2**；`switch` 仍 70 条且与原件一致；`settings` 保留；`tables` 为 `switch/settings/mode`；`mode` 有 1 条 | 旧插件打开失败：`version-mismatch`（stored version 2 is not accepted by version 1）；文件未被改写；用 v2+compat 重开仍读回 `mode` 数据 |
| C：保持 v1 增 `mode` 表 | `version:1, tables:['switch','settings','mode']` | **成功**：旧数据保留、`mode` 空 | 写 `mode` 后：`unit.version` 仍 **1**；三表均在，旧 switch 保留 | 旧插件（v1, tables:switch/settings）**能正常打开**（看不到 mode）；旧插件写一次 `switch` 后，文件只剩 `switch/settings`，**`mode` 表被静默丢弃** |
| D：见 B 的“旧插件再开” | — | — | — | 与 B 合并验证：v2 文件不被旧插件接受，数据完整保留 |

### 8.3 机制（源码解释）

- `single` layout 整 unit 一个文件（`<root>/<name>.json`）；`openSingleUnit` 读取时用 `parse(text, descriptor)`（`dsh-storage-json/src/single-unit.ts:42-52`）。
- `parse` 先校验 `unit.name` 与 `unit.version`：仅接受 `descriptor.version` 或 `descriptor.compatibleVersions` 中的版本，否则抛 `version-mismatch`（`format.ts:65-71`）；然后**只为 `descriptor.tables` 列表读表**，未声明的表不进入内存（`format.ts:79-89`）。`openSingleUnit` 在读取后把内存 `state.version` 设为 `descriptor.version`（`single-unit.ts:50-51`）；下一次 `publish` 按 `state.version` 写回（`single-unit.ts:153-159`；`format.ts:28-38`）。
- 因此：
  - **升版必须带 `compatibleVersions:[1]`**，否则老用户已有 v1 文件打开即 `version-mismatch`；在插件里会被 `openStorage` 的 catch 捕获并降级为 memory-only（`src/plugin.ts:259-262`），等于升级后丢失已持久化的开关状态（磁盘文件仍保留）。
  - **只增表、不改版本**在旧插件写回时会丢新表：旧插件 `tables` 不含 `mode`，`parse` 丢弃未声明表，下一次 `publish` 只写回它声明的表 → `mode` 消失（场景 C 实测）。
  - **不要在任何一次 `open` 中漏声明既有表**：例如 G1 若只声明 `['switch','settings','mode']` 没问题；但若某个版本只声明 `['switch']`，下一次写入会把 `settings` 也丢掉。表清单应保持为全部已用表。
  - **v2 的写回是整文件原子重写**：写入会保留内存中所有声明表的记录；G1 必须继续传入未改动的 `switch/settings`，不要用空状态初始化后写回。

### 8.4 建议

- 若 G1 必须把 `mode` 放进同一个 `cog1` unit：使用
  ```ts
  facet.open({ name: 'cog1', version: 2, compatibleVersions: [1], tables: ['switch', 'settings', 'mode'], hasGlobal: false })
  ```
  实测可无损升级旧数据；旧插件降级时打开失败 → memory-only，但**不会删除**磁盘数据（新插件再开仍读到 mode/switch）。需要接受降级版不再持久化 switch/settings（旧版行为），并在发布说明中写清。
- 若不希望降级受版本号影响，可考虑**单独 unit**（如 `cog1_mode`，v1，单表 `mode`），与 `cog1` 解耦：旧插件永不打开它，增删不影响旧表；代价是多一个文件和一次 open/close，需自行验证 hub/facet 对多 unit 的支持（未实测；`JsonStorageBackend` 支持多 unit 名，但当前插件只开一个 unit）。这是一个可选设计，不是本次实测结论。
- 无论选哪种：G1 写 `mode` 时要与 `switch/settings` 的写入串行化（`KvUnit` 不串行化并发写），并在升级时保留旧表内容。**经运行中插件 `ctx.storage` 的端到端验证仍未做**（本探针直接实例化同版本 `JsonStorageBackend`，见 §9）。

---

## 9. 未验证项与开放问题

### 9.1 未验证（不要在 G1 报告里写成已实测）

1. **运行中插件内调用 `agent.followup` 的 idle/running 行为与回合归因**：源码与官方 handler 可证可行；真实日志无法归因；未在插件进程内跑最小 followup 探针。
2. **`agent/pre-step`、`agent/turn-stopping` 监听器的运行期行为**（包括 reject→blocked、steer 后同回合续步、listener 抛错/取消、`startsRequestSeries` 的实际 `request/header` 效果）：仅源码验证。真实日志可见 `continuation` 消息/`next-step` splice 模式，但不能证明是 `turn-stopping`+`steer` 产生。
3. **`systemPrompt.assemble` 在运行中插件内的回读**、`cog-1:coding-mode` 新 section 的真实顺序/内容/缓存刷新：仅源码验证。
4. **`ctx.tools.execute` 在插件内程序化调用**：`tools/pre-execute`/`tools/result`/approval 的真实触发与顺序、拒绝路径、`toolSet` 生命周期：仅源码验证与既有 `research.ts` 设计；本次未跑。
5. **`node:sqlite` 在运行中的插件进程内直接 import 与 FTS5/并发**：仅 Electron-as-node 同 Node 引擎探针 + 第一方包动态 import/组合挂载证据；默认 `openAt: never` 未打开过；未在插件内实测。
6. **客户端 `command/executed`/命令结果回读**：仅源码验证；未在真实界面注入验证。
7. **§8 的存储升版**：是真实 `JsonStorageBackend` + 真实文件副本的运行期后端验证；**没有经过运行中的 `ctx.storage` hub / 插件进程**，也没有测试并发写、关闭重开竞态、多客户端同时写、异常中断恢复。
8. **`dsh-tool-goal/authority.ts:74-78` 的“省略 source 解析为 user”**：未找到实现；不要依赖。`hasDirectHumanInput` 只认 `source.kind==='user'` 是源码事实。
9. **Windows 沙箱/审批在程序化写工具下的实际表现**；当前会话 approval 禁用，未测 `ask` 路径。
10. **多会话/子代理**：`agent.session` 对子代理会话的 `origin`/`delegationDepth`、`ownerKey` 是否应隔离到子会话，未验证。
11. **`/compact` 与 compaction 的 continuation 空 content**：日志里有 `part` 形式空 `content: []`，属其他生产者；cog-1 不应模仿。其与 DeepSeek 适配器的具体接受/拒绝边界未在本任务复测。

### 9.2 开放问题（交给 lead/设计）

- G1 的 `mode` 状态应放 `cog1` 同 unit v2，还是独立 `cog1_mode` unit？若用户可能降级旧插件，前者会让旧插件 memory-only（不丢数据），后者旧插件完全无感；需产品取舍。
- `mode` 是按会话（`session.id`）还是按 ownerKey/cwd 存？`CODING-MODE-V1.md` 的 `ownerKey` 语义与多会话/子代理关系需确认；宿主侧只有 `agent.session.id`、`agent.session.header.cwd`、`origin` 等可用。
- 研发模式 prompt 路由：是在 `cog-1:executor` section 内按 context 分支，还是新增独立 section（order 待定）？注意 `assemble` 在 `agent/pre-step` 之前，模式状态必须在发起 followup/steer 或进入回合前就确定。
- 续写应由 `agent/turn-stopping` 的 `steer` 驱动，还是由外部调度器调用 `followup`？前者保持单回合/同 AbortSignal，后者开新回合；需与 G1 状态机（阶段、验收、失败重试）匹配。
- 客户端读回是否值得做？当前 `session.command` 只有 `matched`，若面板需要显示 Host 的研发模式状态，可能需要新 client 插件/事件订阅；否则保持 `/cog1 status` 命令流显示。
- 存储单元中 `settings` 表当前为空（0 条），G1 是否复用/清理；升级 v2 时保持空表即可（实测兼容）。

---

## 10. 复现命令与证据索引

> 说明：探针脚本放在 `$env:TEMP\dsh-hEdEXu\cog-probe`（临时目录，非仓库）；安装包内文件用 `read`/Electron-as-node 读取（PowerShell 无法直接遍历 app.asar）。以下命令均在 PowerShell（Windows PowerShell 5.1）下、工作目录 `D:\deepseek harness\插件` 或脚本目录执行。

### 10.1 环境与版本核对

```powershell
Get-Content 'D:\deepseek harness\resources\runtime\versions.json'
Get-Content 'D:\deepseek harness\resources\app.asar\dsh\desktop-runtime.json' | Select-String 'version|nodeVersion|hostProtocolVersion'
Get-Content 'C:\Users\123\.dsh\dsh-runtimes\dsh-primary-runtime\runtime.json'
```

### 10.2 `node:sqlite` 探针

```powershell
$dir = Join-Path $env:TEMP 'cog-probe'
iex (Get-Content (Join-Path $dir 'run-fn.ps1') -Raw)
Run-Node (Join-Path $dir 'sqlite-probe.cjs')      # DSH exe-as-node：Node 24.21.0 / Electron 44.7.0
& 'C:\Program Files\nodejs\node.exe' (Join-Path $dir 'sqlite-probe.cjs')  # 系统 Node 24.15.0
```

观察输出见 §6.1。`sqlite-probe.cjs` 还打印 `require('node:sqlite')` keys、`:memory:` 建表/写入/查询结果。

### 10.3 真实会话日志扫描

```powershell
$dir = Join-Path $env:TEMP 'cog-probe'
iex (Get-Content (Join-Path $dir 'run-fn.ps1') -Raw)
Run-Node (Join-Path $dir 'scan3.cjs')   # 输出 DONE，结果写入 scan3-summary.json
Get-Content (Join-Path $dir 'scan3-summary.json') -TotalCount 40
```

- 脚本逻辑：遍历 `C:\Users\123\.dsh\sessions\**\session.v4.jsonl.zstd`；按 `28 B5 2F FD` 魔数切分多帧并用 `zlib.zstdDecompressSync` 逐帧解压；解析 JSONL；统计命令、`agent/inbox/spliced`、`user/message` source/forms、`tool/call`↔`tool/result`。
- 结果（2026-12-24）：`files=135`、`toolResults=10911`、`pairTotal=10911`、`pairMismatch=0`；`command` 运行 `/cog1` 497、`/permission` 19、`/compact` 3；`continuation` user/message 1,587 条（全部在 turn 内；`notice` 1,247 条，最小正文 64 字符，无空；`part` 340 条，其中 10 条空 content）；`agent/inbox/spliced` 含 continuation 551 条，全部 target=`next-step` 且都在 turn 内。
- 单会话示例（`b8106c39`）：`session/command` 结构、`tool/call`/`tool/result` 配对样本见 `read-zstd.cjs`：
  ```powershell
  $z = Join-Path $env:TEMP 'cog-probe\read-zstd.cjs'
  $f = 'C:\Users\123\.dsh\sessions\--D-BreaSeek-Test-ETA-552-AB-B1--\session-b8106c39-a057-4b5d-ac8b-60f17a0325b6\session.v4.jsonl.zstd'
  Run-Node $z $f 'all' 'command/run|command/done|agent/inbox/spliced|turn/start|user/message|turn/end'
  Run-Node $z $f 'all' 'tool/call|tool/result'
  ```

### 10.4 存储升版/加表探针

```powershell
$dir = Join-Path $env:TEMP 'cog-probe'
iex (Get-Content (Join-Path $dir 'run-fn.ps1') -Raw)
Run-Node (Join-Path $dir 'storage-vtest.cjs')
```

- 脚本把真实 `C:\Users\123\.dsh\storages\cog1.json` 复制到 `%TEMP%\cog-probe\storage-vtest\s*`；动态 import 安装包内 `@deepseek-ai/dsh-storage-json/lib/index.js`（经 Electron-as-node 从 app.asar 成功加载，导出 `JsonStorageBackend`）；不写 profile。
- 输出见 §8.2 表（A/B/C/D 四个 JSON 行）；产物文件保存在 `%TEMP%\cog-probe\storage-vtest\` 对应场景目录，可复核 `unit.version` 与 `tables`。

### 10.5 关键源码索引

| 主题 | 文件与行 |
|---|---|
| 命令执行与生命周期 | `dsh-commands/src/types.ts:34-78`；`dsh-commands/src/index.ts:332-431` |
| 官方 handler 调 followup | `dsh-command-goal/src/index.ts:117-123` |
| 会话控制器 prompt/steer | `dsh-api-session-controller/src/commands.ts:332-374,390-409` |
| Agent 方法/事件契约 | `dsh-agent/src/runtime-types.ts:43-51,139-146,190-271,341-420` |
| Agent loop followup/send/turn/preStep/step | `dsh-agent-loop/src/agent.ts:171-202,235-323,333-439,441-485,596-602` |
| Inbox | `dsh-agent-loop/src/inbox.ts`（splice/去重/id 校验） |
| 消息创建与来源 | `dsh-llm/src/message.ts:110-164,202,246-253` |
| System prompt | `dsh-system-prompt/src/index.ts:42-76,136-173,297-341,485,684-687` |
| 工具契约与事件 | `dsh-tools/src/contracts.ts:175-225,340-389`；`dsh-tools/src/events.ts:6-49`；`pipeline.ts:191-234,407-480`；`batch.ts:236-285`；`executor.ts:19-85`；`src/index.ts:357-377` |
| 会话事件与校验 | `dsh-session/src/types.ts:21,95-136,193-201,369,383-393`；`dsh-session/src/index.ts:337-386,1241` |
| 客户端 command | `dsh-api-session-controller/src/client/sessions/session.ts:406-417`；`remotes.ts:17-25`；`dsh-client-ui-commands/src/client/service.ts:407-450` |
| 沙箱/工作目录 | `dsh-sandbox/src/index.ts:48-69`；`dsh-sandbox/src/roots.ts:87-105`；`dsh-sandbox-policy/src/index.ts:115-120,208-244`；`dsh-working-directory/src/index.ts:54,139-142`；`dsh-base/cordis.patch.yml:243-247` |
| 存储 | `dsh-storage/src/backend.ts:29-94`；`dsh-storage-json/src/index.ts:39-119`；`single-unit.ts:29-160`；`format.ts:28-91`；`dsh-storage-json/README.md:54-62`；`dsh-base/cordis.patch.yml:179-190` |
| SQLite 相关 | `dsh-session-query-sqlite/src/schema.ts:52`；`dsh-base/cordis.patch.yml:150-161`；`dsh-web-app/cordis.patch.yml:22-30` |
| 现有 cog-1 接入点 | `src/plugin.ts:124-131,202-310,474-547`；`src/research.ts:95-140`；`src/util.ts`（internalMessage/internalControl）；`client.js:46` 等 |

---

**报告结束。** 本报告只写入 `docs/06-研发模式V1/CODING-PROBES-V1.md`；未改动产品代码、profile、插件安装或其他文档。§8 的结论可直接供 G1 决定 `cog1` unit 版本策略；运行中插件内的端到端验证（followup、pre-step/turn-stopping、tools.execute、node:sqlite、session.command 回读）仍建议在 G1/G2 真实联调中按 §9 逐项补齐。
