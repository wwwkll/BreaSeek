# COG-1 验收报告 v01（对照 `验收标准/v01/`）

> 依据：`验收标准.txt`、`测试集.txt`、`实验办法.txt`
> 环境：DSH 0.2.2-rc.5 / Desktop profile / `deepseek-official` + `deepseek-flash`（会话 reasoningEffort = low）/ Windows 11
> 运行日期：2026-11-27
> 原始数据：`cog-1/traces/*.jsonl`（逐条时间戳）、`exp/*.md`（五份答案）、`exp/trace-summary.json`

**目录**

- [0. 方法与诚实声明](#0-方法与诚实声明)
- [1. 功能验收表（AC-01 – AC-24）](#1-功能验收表ac-01-ac-24)
- [2. 性能数据（按验收标准 §六 要求记录）](#2-性能数据按验收标准-六-要求记录)
- [3. 根因：本轮为什么大面积失败](#3-根因本轮为什么大面积失败)
- [4. 实验办法（E1–E6）执行情况](#4-实验办法e1e6执行情况)
- [5. 最终等级](#5-最终等级)
- [6. 下一轮修复优先级（按证据）](#6-下一轮修复优先级按证据)

## 0. 方法与诚实声明

- 全部结论来自**真实 Harness + 真实模型调用**，没有用 mock 作为验收证据。离线/仿真测试只用于回归，不计入验收。
- 为拿到时间戳，本轮新增了 `src/trace.ts`：把每个 session 的 `step/model`（实际 provider/model/reasoningEffort）、`m1/first-token`、`m1/usage`、`cog/planner`、`cog/gate`、`cog/admit`、`cog/turn-start/end` 追加到 JSONL。基线（未被 COG-1 编排的）会话同样被记录，这才使得 A/B 与 D 可比。
- 实验分两阶段：阶段 1 `skipSubagents: true`（COG-1 不介入）跑 A1、B1；阶段 2 `skipSubagents: false` 跑三个 COG-1 会话（同一问题两次 + 另一问题一次）。
- **样本极小**：每个配置 1–2 次，符合实验办法 §2「建议至少 3 次」的只有部分组。下文所有数字都是小样本，不作统计显著性声明。
- 本轮实验暴露了严重缺陷（见 §3），因此**大部分 P0 项目没有通过**。不把 PARTIAL / NOT TESTED 写成 PASS。

## 1. 功能验收表（AC-01 – AC-24）

| 项 | 判定 | 证据 / 说明 |
|---|---|---|
| AC-01 M1 快速启动 | **PASS**（相对） | 基线 TTFT 20.8s / 19.3s；COG TTFT 17.4s / 16.8s / 15.4s。COG-1 没有让首字更慢（反而更快，因为首步更短）。绝对 TTFT 15–21s 由会话级 thinking=low 造成，不是 COG 引入的 |
| AC-02 真正异步 | **PARTIAL** | COG-R3：3 次 M2 调用，其中与 M1 回合真实重叠 **15.4s**；同一时间线里 M1 在写第一段。但另两个 COG 会话没有成功的 M2 调用（见 §3 F1），无法证明普遍性 |
| AC-03 初始多步规划 | **FAIL** | 三个 COG 会话的初始规划**全部失败**：两次 `finish=max-tokens`（JSON 被 1500 token 上限截断），一次调用失败。没有任何一次产出多章节初始计划 |
| AC-04 按章节生成与强制停止 | **PARTIAL** | 每个 COG 会话确实发生了多次独立 step（3 次）与一次 `turn-stopping` 边界，边界由运行期控制；但只放行了兜底单章（F1），没有跑出 ≥4 章的闭环 |
| AC-05 500 Token 周期唤醒 | **NOT TESTED** | 本轮答案太短（<500 token 新增/段），没有触发过 checkpoint 唤醒；`cog/planner` 的 trigger 只有 `initial` 与 `chapter-boundary` |
| AC-06 M2 直接观察输出 | **PARTIAL** | 观察链路存在且被记录（`m1/usage` 与观察器计数），但 M2 因输出截断从未成功消费这些观察 |
| AC-07 Planning Gate 锁定与放行 | **FAIL** | 三个会话的闸门都走了 FALLBACK（等待 4000/4005/6802ms 后放行兜底 F1）。LOCKED→重规划→放行的完整路径没有在一次真实运行里出现 |
| AC-08 Plan Versioning | **PARTIAL** | 版本机制在仿真里通过（S2），真实运行里因规划始终失败只出现了 v0→兜底 v1，没有出现「连续修改、旧版本不覆盖新版本」的真实证据 |
| AC-09 用户中途插话 | **NOT TESTED** | 本实验没有在真实会话里中途插话 |
| AC-10 单条连续回答 | **PARTIAL** | 同一 Turn、同一用户消息、无新增用户消息；COG 控制消息为空内容（无指令文本泄露）。但仍是同回合内多段可见内容块（见 CONFORMANCE §F），且本轮 COG 会话异常结束 |
| AC-11 Thinking 配置 | **FAIL** | trace 显示**每一步** `reasoningEffort=low`，包括后续章节——即「后续章节默认关闭 Thinking」根本没有生效。根因：`applyM1Route` 在没有显式 `m1Provider/m1Model` 时直接 return。**已修复**（改为回退到会话路由并选择非思考 effort），但**修复后未重测** |
| AC-12 历史认知连续性 | **NOT TESTED** | 需要「第二章提供相反证据」的受控剧本，本轮未执行 |
| AC-13 动态认知阶段切换 | **NOT TESTED** | 真实运行只出现 CONVERGE（兜底章），没有 RESEARCH/EXPLORE/ANALYZE 的真实切换序列 |
| AC-14 创造性规划 | **NOT TESTED** | 同上，规划全程失败 |
| AC-15 假设管理与反向验证 | **NOT TESTED** | 认知账本字段在仿真里验证，真实运行未产出 |
| AC-16 目标导向与问题重构 | **NOT TESTED** | — |
| AC-17 合理收敛 | **PARTIAL** | 运行期确实收敛了（兜底单章后结束），但收敛来自失败兜底而不是判断 |
| AC-18 上下文隔离 | **PASS**（机制） | M2 输入 token 1.4k–4.4k，远小于 M1 上下文；`buildTranscript` 只含目标/计划/账本/输出尾部。真实运行未做「大量网页 + 多文件」压力场景 |
| AC-19 Prompt Cache | **PARTIAL** | M2 输入缓存命中率实测 **0.634 / 0.686 / 0.677**（`plannerCacheReadTokens / (input+cached)`）。但命中样本来自被截断的请求，且未记录 M2 TTFT |
| AC-20 上下文安全 | **PARTIAL** | 机制上控制权在 Host、M2 prompt 有明确隔离声明；没有做恶意网页注入的真实对抗测试 |
| AC-21 M2 超时 | **PASS** | 三个会话闸门等待被 `gateTimeoutMs=4000` 严格截断（4000/4005/6802ms），没有无限等待；FALLBACK 只放行当前版本内的章节 |
| AC-22 模型调用失败 | **FAIL** | 三个 COG 会话都以「子代理失败」结束，且**没有 `cog/turn-end` 记录**，说明 `finishTurn` 未被调用（回合异常中止）。同时规划失败当时在 trace 里完全不可见（只记成功调用），现已补上 `cog/planner-failed` |
| AC-23 并发与重复事件 | **PARTIAL** | 单飞与去重机制在仿真中通过；真实运行未观察到重复累计（`m1/usage` 每条 attempt 一次） |
| AC-24 用户取消 | **NOT TESTED** | 真实会话未执行取消 |

## 2. 性能数据（按验收标准 §六 要求记录）

| 指标 | 目标 | 实测 | 判定 |
|---|---|---|---|
| M1 TTFT 相对基线 | ≤ +20% | 基线 19.3–20.8s；COG 15.4–17.4s（更快） | **PASS**（小样本） |
| M2 规划延迟 P50 | ≤ 2s | 4.47 / 6.21 / 8.46s | **FAIL** |
| M2 规划延迟 P95 | ≤ 4s | 8.47s | **FAIL** |
| Gate 等待 P95 | ≤ 4s | 4.0 / 4.0 / 6.8s | **PARTIAL**（前两者达标，第三者超时因两次规划串行） |
| 500 Token 唤醒准确率 | ≥95% | 未触发 | **NOT TESTED** |
| 重复输出 | 0 | 0 | **PASS**（未观察到） |
| 过期任务执行 | 0 | 0（无版本变更） | **NOT TESTED** |
| 无故提前结束 Turn | 0 | 3 次异常结束 | **FAIL** |

其他记录：M1 每步 input 约 1.5–1.9k token、输出累计至数千 token；M2 单次输入 1.4k（含系统提示）且缓存命中 ~65%；两模型重叠最长 15.4s。

## 3. 根因：本轮为什么大面积失败

**F1（致命）M2 规划输出被 token 上限截断。**
`cog/planner` 记录显示 `finish: "max-tokens"`：模型在 thinking 模式下先消耗输出预算，再写 JSON，1500 上限直接切断。解析失败→修复重试→同样截断。三次 COG 运行的初始规划全部落空，闸门只能走 FALLBACK 装单章兜底。
→ 已改：`m2MaxTokens` 默认 1500 → **3000**；并把 `finish=max-tokens` 明确当成「无效决策」走修复路径（此前会被当成可解析文本或直接丢弃）。**未重测**。

**F2 M1 的 Thinking 从未被关闭。**
`step/model` 显示每步 `reasoningEffort=low`。`applyM1Route()` 在未配置 `m1Provider/m1Model` 时直接 return，所以「首阶段后关闭思考」形同虚设。
→ 已改：无显式路由时回退到会话当前路由，并尝试选择模型声明的非思考 effort（none/off/disabled/minimal）；若模型没有声明则不传 effort（不猜测）。**未重测**。

**F3 规划失败不可见。**
此前只记录成功的 `cog/planner`，失败调用不落盘，导致「初始规划到底发生了什么」无从判断。
→ 已改：新增 `cog/planner-failed` 记录（含 reason）。

**F4 三个 COG 会话异常结束（根因已定位并修复，待重测）。**
当时只知道「子代理报 failed before it finished、trace 里没有 `cog/turn-end`」，猜测是回合被外部终止或长度限制。**这两个猜测都是错的。** 真实根因由运行时事件日志直接给出（`%DSH_HOME%\sessions\<workspace>\<sessionId>\session.v4.jsonl.zstd`，1713 个 zstd 帧，解得 2824 条事件）：

- 主会话 turn 2 / turn 3 / turn 4 的 `turn/end` 原因相同：`{"kind":"error","error":{"code":"UNSUPPORTED_CONTENT","message":"DeepSeek Messages cannot represent system update without a preceding user or tool-result turn"}}`。
- 子代理 `10432d83`（probe-2）以**完全相同**的错误结束，所以这不是子代理环境问题，而是协议编码问题。
- 每次崩溃前，最后一条非 assistant 事件都是我方的续写消息：主会话 turn 2 的 seq 1877、turn 3 的 seq 2280 都是 `USER source={"kind":"continuation","part":1,...}`；probe-2 的最后一个 user 消息同样是 `{"kind":"continuation","part":1,"total":6}`。
- 机制：`internalControl()` 造的是 `content: []` 的消息。空内容的消息被适配器编码成一次**系统更新**，而 DeepSeek Messages 不允许系统更新紧跟在 assistant 内容之后 —— 于是 `agent.steer()` 一旦把回合续写下去，下一次请求就在头部装配阶段被拒。

→ 已改：`internalControl()` 改为携带一句中性可见文本（`Part N of M — continue the same answer from exactly where it stopped.`），既不是系统更新、也不含任何章节指令；写作指令仍然只走动态系统段。已补回归断言：续写消息必须有文本、且不含指令词。
→ 待办：这条修复会带来一个新问题——续写文本会作为 user 消息出现在会话里。下一轮必须同时验证「不崩」与「不露控制文案」这两件事。

**F6：插件源码改动不会进入正在运行的 Desktop 进程（这是本轮最大的方法论问题）。**
修复 `internalControl()` 之后重跑一次受控验证（子代理 `55fe0052`），运行时记录里 `agent/inbox/spliced` 与随后的 `user/message` 仍然写着 `"content":[]`，并且**依旧**以 `UNSUPPORTED_CONTENT` 结束。同时该进程内的默认 `skipSubagents` 仍是 `false`（磁盘上 `src/config.ts` 默认已经是 `true`）。
磁盘与运行不一致，而进程内的源码来自链接目录，说明 **Desktop 进程在插件加载后一直持有加载时的旧代码**：直接改 `src/*.ts` 不会热更新，必须重新加载 bundle 或重启应用。验收实验前必须先确认加载的是哪一版；否则「修复后仍失败」会被误读成修复无效——这次差点就这样误判。

**F7：续写消息带文本后，端到端表现会改变（未验证）。**
F6 也解释了为什么另一处观察出现过混合信号：主会话 turn 2 的一条 `continuation` 消息据称有可见文本，而子代理那条是空的，两者本来就不在同一版代码上。F4 的修复只经过离线与仿真验证（load 11、offline 43、sim 43 全通过），**没有**在修复生效的进程里跑过真实回合。

**F5：`finishTurn` 从未在「同一 turn 内跨步」被调用。**
`cog/turn-end` 只由 `finishTurn` 写入，而全部 8 条 trace 里 `cog/turn-end` 计数为 0。同时主会话 turn 4 的 36 次 `step/start` **全部编号为 1–36 且每次都 `cog/turn-start`**，说明 `onPreStep` 的「新回合」判定在同回合续写时也会命中。`finishTurn` 目前只在 `signal.aborted`、`single-part`、`final`、`no-executable-chapter` 四条路径触发，正常收敛路径没有被覆盖。**未修复。**

## 4. 实验办法（E1–E6）执行情况

| 实验 | 状态 | 说明 |
|---|---|---|
| E1 架构对照 A/B/C/D | **PARTIAL** | A（单模型）✅、B（单模型分段）✅ 各 1 次；D（COG-1）3 次（全部因 F1/F4 失败）；C（串行双模型）**已实现**（`mode: serial`，`src/serial.ts`）但本轮未跑 |
| E2 异步效率 | **PARTIAL** | 有 TTFT、规划延迟、重叠时间（15.4s 一次）；无 C 组对照 |
| E3 认知贡献 6 个 case | **NOT TESTED** | 规划全程失败，M2 没有产出真实决策 |
| E4 消融实验 | **NOT TESTED** | 开关已实现（`wake` / `multiStep` / `isolateContext` / `creativePlan` / `gateTimeoutMs` / `m1ReasoningEffort` / `m2ReasoningEffort`），本轮一次都没跑 |
| E5 长任务压力（15–30 节点） | **NOT TESTED** | 单次运行最多 3 步 |
| E6 资源效率 | **PARTIAL** | 有 M1/M2 token、调用次数、缓存；无质量对照 |
| 独立盲评（1–10 分五维） | **NOT TESTED** | 由于 D 组答案实际由兜底单章产生，与 A/B 不可比，盲评没有意义，故未执行 |

**每组答案文件**：`exp/A1.md`（单模型）、`exp/B1.md`（单模型四段）、`exp/D1.md`、`exp/D2.md`、`exp/D3.md`（COG-1）。

## 5. 最终等级

| Level | 结论 |
|---|---|
| Level 1 基础可运行 | **通过**：插件可安装、M1/M2 均被真实调用、异步机制存在 |
| Level 2 核心闭环 | **未通过**：初始多步规划失败（AC-03）、闸门只走兜底（AC-07）、Thinking 配置失效（AC-11）、回合异常结束（AC-22） |
| Level 3 认知能力 | **未通过/未测** |
| Level 4 性能与质量 | **未通过**：M2 P50 4.5–8.5s 远超 2s 目标 |

按验收标准 §八「只有 Level 2 通过才算完成核心 MVP」——**当前不构成 MVP 验收通过**。

## 6. 下一轮修复优先级（按证据）

1. **F6 必须先解决**：确认运行中的进程加载的是哪一版插件。方式是在一次真实回合里读回 `skipSubagents` 与续写消息体，二者都对上磁盘代码才算「新版已生效」。在此之前，任何「修复后仍失败」的记录都不可用。
2. **F4**：COG 会话异常结束、缺 `cog/turn-end` —— 根因是空内容续写消息被编码成系统更新（`UNSUPPORTED_CONTENT`），已改为带文本的续写消息。重测要同时确认「回合不再崩」与「控制文案不外露」。
3. **F5**：`finishTurn` 在正常收敛时不被调用；同回合续写还会被判成新回合（`cog/turn-start` 重复）。需要把「回合判定」从 step 计数改为以 runtime 的 turn 事件为准。
2. **重测 F1/F2**：`m2MaxTokens=3000` + M1 章节关闭 thinking 之后，重复同一实验集（每个配置 ≥3 次），确认初始规划能产出 3–6 章。
3. **M2 延迟**：目标 P50 ≤2s。手段：显式关闭 M2 thinking（`m2ReasoningEffort` 指向模型支持的非思考档）、缩短 JSON 契约、必要时用更小的模型跑 M2。
4. **补 C 组**（串行 Planner-Executor），否则 E1/E2 的核心问题「异步是否优于串行」无法回答。
5. **补消融开关**：至少 `gate: on/off`、`wake: on/off`、`m2Thinking: on/off`，否则 E4 无法执行。
6. 长任务与盲评在 1–3 通过后再做。
