# COG-1 统一验收报告（v02）

对照文档：`验收标准/v02/V2.0架构升级与开发规格.md`（PART 1–16）、`验收标准/v02/CART规划增强提案.md`（第 1–8 节，含 10 项验收测试）。
上一轮报告：`docs/03-验收与测试/ACCEPTANCE-v01.md`（v01 功能验收 AC-01–AC-24，等级 Level 3）。

结论用词只有四种：**PASS / PARTIAL / FAIL / NOT TESTED**。

---

**目录**

- [0. 方法与状态声明](#0-方法与状态声明)
  - [0.1 三层证据](#01-三层证据)
  - [0.2 一条必须先读的生效状态声明](#02-一条必须先读的生效状态声明)
  - [0.3 子 Agent 思考开关](#03-子-agent-思考开关)
- [1. 六阶段执行顺序](#1-六阶段执行顺序)
- [2. V2.0 PART 1–16 对照](#2-v20-part-116-对照)
- [3. 四个 Planning Effectiveness 指标](#3-四个-planning-effectiveness-指标)
- [4. PART 13 验收实验](#4-part-13-验收实验)
  - [4.1 13.1 Activation Test（30 题：10 简单 / 10 中 / 10 复杂）](#41-131-activation-test30-题10-简单-10-中-10-复杂)
  - [4.2 13.2 Chapter Control Test（复杂产品设计题）](#42-132-chapter-control-test复杂产品设计题)
  - [4.3 13.3 Convergence Test（五种信息状态）](#43-133-convergence-test五种信息状态)
  - [4.4 13.4 Quality Regression Test（三道旧题基线）](#44-134-quality-regression-test三道旧题基线)
  - [4.5 13.5 M2 Control Test（M1 发现颠覆性事实）](#45-135-m2-control-testm1-发现颠覆性事实)
- [5. CART 十项验收](#5-cart-十项验收)
- [6. 自动化测试证据（L1）](#6-自动化测试证据l1)
- [7. 真实链路证据（L2）](#7-真实链路证据l2)
  - [7.1 修复前的失败形态](#71-修复前的失败形态)
  - [7.2 修复后的状态](#72-修复后的状态)
  - [7.3 另一条真实链路事实](#73-另一条真实链路事实)
- [8. 未验证项清单（不写成 PASS）](#8-未验证项清单不写成-pass)
- [9. 交付动作：重启后需复核（一次做完全部）](#9-交付动作重启后需复核一次做完全部)
- [10. 本轮结论](#10-本轮结论)

## 0. 方法与状态声明

### 0.1 三层证据

| 层 | 是什么 | 覆盖 |
| --- | --- | --- |
| L1 自动化 | `node --test test/load.test.mjs test/offline.test.mjs test/sim.test.mjs`，用一个假 Host 走真实的 Orchestrator 代码路径 | 24 / 168 / 71 项，全绿 |
| L2 真实链路 | 真实 DSH Host + 真实 provider（`opencode-go/deepseek-v4.1-flash`），轨迹写入 `traces/*.jsonl` | 14 个 turn、61 次 M2 调用、1 次独立验证会话 |
| L3 对照评审 | 与 v01 的 GRADE 基线比对 | 1 道题（Q2 产品设计） |

L1 证明代码逻辑，L2 证明在真实 Host 里的行为，两者不能互相替代。本报告逐行标注用了哪一层。

### 0.2 一条必须先读的生效状态声明

本插件以 `link:` 依赖装进 desktop profile（`@local/cog-1` → 本目录），DSH Host 在启动时把 `src/*.ts` 加载进内存，**没有热重载通道**：

- 改 `src/*.ts` 不生效（用 `cog1_inspect` 探测新字段 `m2TimeoutMs`，连续 4 次不出现，确认读到的是旧代码）；
- 改 `cordis.patch.yml` 也不生效（把 `trace: true` 改成 `false`，`cog1_inspect` 仍报 `true`）；
- `plugin_manager` 的 `install_bundle` / `remove_bundle` 对本目录分别返回 `already-installed` / `not-removable`（它是 profile 的 link 依赖，不是托管 bundle）。

**因此：本轮修复（M2 生命周期 + 超时语义）已写进源码并经 L1 全量验证，但在 Host 重启之前，线上跑的仍是修复前的旧模块。** 重启是唯一生效手段，且重启会暂时中断当前 GUI 会话，所以这一步留给用户决定，本报告把"重启后需复核项"单列在 §9，不把未生效的东西写成 PASS。

### 0.3 子 Agent 思考开关

最终验证所用的子 Agent 全部以 `reasoning_effort: "off"` 启动，轨迹逐 step 复核确认（`step/model` 事件中 `"reasoningEffort":"off"`）。这是按你的要求做的：验证阶段不引入子 Agent 自己的思考开销。

---

## 1. 六阶段执行顺序

| 阶段 | 内容 | 实现位置 | 结论 |
| --- | --- | --- | --- |
| 一 | 诊断 M2 为何不能控制 M1 | `docs/03-验收与测试/DIAGNOSIS-V2.md`（控制面缺失 / M2 失明 / 质量问题的形态学来源） | PASS |
| 二 | 自适应启动 | `src/activation.ts`（六维打分 → DIRECT / ASSISTED / FULL） | PASS |
| 三 | 八种工作流 + Global Plan + Local Blueprint | `src/workflowlib.ts`、`src/globalplan.ts`、`src/plan.ts`、`src/protocol.ts` | PASS |
| 四 | 章节执行控制 + 每章后重新规划 | `src/orchestrator.ts`（chapter 状态机、Planning Gate、replan） | PASS |
| 五 | 收敛与编辑 | `src/convergence.ts`、`src/editorial.ts`、`src/candidates.ts`、`src/rollback.ts`、`src/effectiveness.ts` | PASS |
| 六 | 回归测试 | L1 全量 + L2 轨迹 + L3 GRADE 对照 | PARTIAL（见 §4.4） |

---

## 2. V2.0 PART 1–16 对照

| PART | 要求 | 证据 | 结论 |
| --- | --- | --- | --- |
| 1 | 项目目标、六类现存问题 A–F | `docs/03-验收与测试/DIAGNOSIS-V2.md` 逐条对因；A/C/D/E/F 有对应模块，B 由 `globalplan.ts` 承担 | PASS |
| 2 | 核心架构与模块职责 | `src/` 23 个模块 + `client.js`，`docs/01-架构与设计/ARCHITECTURE.md` 有职责表；`load.test.mjs` 逐个 import 通过 | PASS |
| 3.1–3.3 | 三种运行模式与复杂度判断 | offline：`a trivial question is DIRECT`、`a short fact question is DIRECT`、`a design request is FULL`、`FULL promotion explains itself`；sim S12（DIRECT 时 `totalPlannerRounds === 0`、`steers === 0`） | PASS |
| 3.4 | 自适应升级 / 降级 | 配置可 pin（`configuration can be pinned the mode`），`activation: 'auto'` 为默认；**运行中单向升级/降级的实时行为未做实验** | PARTIAL |
| 4.2 | 八种基础工作流 WF-01…WF-08 | offline：`the library holds eight workflows`、`workflow ids are unique`、`WF-05 is DESIGN with a path`、`a workflow carries completion criteria` | PASS |
| 4.3 | 五种通用认知操作 | `src/cognition.ts` 账本（假设 / 方向 / 搜索 / 证据），offline 账本一组 12 项 | PASS |
| 4.4 | 工作流组合 | `describeWorkflow` 描述 path 与 done-when，sim S1 多章组合 | PARTIAL（组合策略有实现，缺组合场景专项测试） |
| 5.1 | 四级规划深度 L0–L3 | `globalplan.ts`：`PlanningLevel`、`PLANNING_LEVELS`、`levelForMode` | PASS |
| 5.2 | 规划深度自适应 | offline：`planning level coerces`、`mode implies a default level`；深度对实际篇幅的影响未量化 | PARTIAL |
| 6.1 | Global Plan | offline：`a global plan parses`、`lists dimensions`、`renders its close conditions`、`an empty global plan is undefined` | PASS |
| 6.2 | Local Blueprint | offline：`a derived contract asks the chapter question`、`carries the evidence request`、`still has completion criteria`、`blueprintSource` 区分 `planner` / `derived` | PASS |
| 6.3 | 每章结束后 M2 重新评估 | sim S2（改写计划、版本递增、已完成前缀保留）、S3（计划不变计为 keep，不churn）；L2：61 次 M2 调用覆盖 initial / checkpoint 两类 trigger | PASS |
| 6.4 | M1 输出控制（不许一次吐完） | prompts offline：`opening asks for the start`、`opening forbids announcing the plan`、`rules forbid closing summaries`、`rules forbid opening recaps`、`non-final chapter is told the rest follows` | PASS |
| 7.1–7.3 | 收敛判定与 Finalization Gate（五条件） | `convergence.ts` 五条件 `goal_coverage` / `information_sufficiency` / `alternative_coverage` / `critical_verification` / `deliverable_readiness`；sim S10（过早 FINAL 被拒 + 强制补一段）、S15（阻塞条件点名）；offline `open evidence blocks finalization`、`the blocker is named in the render` | PASS |
| 7.4 | 硬性预算 | `maxChapters: 12`、`maxPlanRounds: 30`、`gateTimeoutMs`、`wakeThresholdTokens` 均在 `config.ts` 且有范围校验 | PASS |
| 8 | Final Editorial Pass（一致性 / 回写 / 去重 / 结构 / 证据） | sim S14（final 被编辑闸门扣住 → 放行 REVIEW 段 → 再收尾）；offline 编辑一组 6 项 | PASS |
| 9 | M2 System Prompt | `src/prompts.ts`；offline：`the planner sees the workflow library`、`told not to over-plan`、`must state the global framework`、轨迹注入段 | PASS |
| 10 | M1 Prompt 调整 | offline 开篇/结尾/控制文本泄漏三组禁令 + `UNSUPPORTED_CONTENT` 修复（续写留白不再触发空内容） | PASS |
| 11 | 结构化规划协议 | offline：`parses fenced JSON`、`decision kind`、`two chapters`、`status preserved`、`cognition carried`、`rejects non-JSON`；`protocol.ts` 严格解析 | PASS |
| 12 | 开发任务清单 | 见 §1 六阶段；全部模块落地 | PASS |
| 13 | 测试与验收 13.1–13.5 | 见 §4 | PARTIAL |
| 14 | 迭代路线 | 本轮完成 v02 主体；后续见 `docs/02-运行与配置/MAINTENANCE.md` | PASS |
| 15 | 性能与资源原则 | 不发明模型设置：`m1ReasoningEffort: ''`、`m2ReasoningEffort: ''`、`m2MaxTokens: 0`（跟随 DSH）；上下文预算 `m2ContextTokenBudget: 6000`；`wakeThresholdTokens: 500` | PASS |
| 16 | 最终开发原则（不乱启动 / 会建框架 / 每章有任务 / 会收敛 / 会统一编辑） | 分别对应 §3、§6.1–6.2、§6.3、§7、§8 | PASS |

---

## 3. 四个 Planning Effectiveness 指标

四个指标都在 `src/effectiveness.ts` 计算，经 `cog1_status` 的 `metrics` 暴露；未触发的指标返回 `null` 而不是 0（offline：`an unexercised metric is null, not zero`）。

| 指标 | 定义 | 证据 | 结论 |
| --- | --- | --- | --- |
| Blueprint Compliance | M1 实际内容命中蓝图的比例 | offline：`blueprint compliance is a ratio` | PASS（实现）/ NOT TESTED（真实答案级测量） |
| Replanning Effectiveness | 改计划后是否真的改善执行 | offline：`replanning effectiveness is a ratio` | PASS（实现）/ NOT TESTED（真实测量） |
| Scope Control | M1 是否越界输出后续章节 | offline：`scope control counts violations`、`scope detection finds unapproved titles`、`ignores short titles` | PASS（实现）/ NOT TESTED（真实测量） |
| Convergence Accuracy | M2 是否在适当时机停止 | offline：`convergence accuracy is 1 when clean` | PASS（实现）/ NOT TESTED（真实测量） |

**诚实说明**：四个指标的分母来自"章节状态 + 标题命中"，能算出数，但真实题目上的数值这一轮没有采集到。上一次 `cog1_inspect` 显示 `plannerCalls: 0`（那一次是 DIRECT turn，按设计不调用 M2），所以指标为 `null` —— 这是正确行为，不是缺陷。要拿到真实数值，必须先重启 Host 让本轮修复生效（§0.2），再跑一道 FULL 题。

真实 M2 延迟分布（来自 `traces/session-ea48bf79-….jsonl`，61 次调用）：min 2245 ms / p50 6207 ms / p90 10917 ms / max 15420 ms。这也是"20 秒超时"这个旧设定错在哪里的直接证据：它切掉的是正常请求，不是异常请求。本轮已改为 `m2TimeoutMs = 180000`（Dead-request 保护），且语义写进 `docs/02-运行与配置/CONFIG.md`。

---

## 4. PART 13 验收实验

### 4.1 13.1 Activation Test（30 题：10 简单 / 10 中 / 10 复杂）

| 项 | 结论 |
| --- | --- |
| 模式选择是否合适 | NOT TESTED（30 题集未跑） |
| 简单题是否避免无谓 M2 | PARTIAL（offline 3 例 + sim S12 证明 DIRECT 路径不调用 M2） |
| 复杂任务是否获得足够规划 | PARTIAL（1 道 FULL 题走通，样本不足） |
| 升级 / 降级 | NOT TESTED |

### 4.2 13.2 Chapter Control Test（复杂产品设计题）

| 检查点 | 证据 | 结论 |
| --- | --- | --- |
| M1 不一上来吐完整个计划 | prompts 禁令组 + sim S1 | PASS |
| 每章都有详细蓝图 | 蓝图契约（planner / derived 两源） | PASS |
| 每章结束触发 M2 重评 | sim S2 / S3 + L2 的 checkpoint trigger | PASS |
| M2 能改下一章框架 | sim S2（改写后 `planVersion` 递增、旧章 LOCKED） | PASS |
| M1 不执行过期章节 | sim S9（目标变更后全部 LOCKED，无可执行章） | PASS |

真实题目上的整轮验证：**PARTIAL** —— `exp/v2-q2-design.md`（47 KB）是真实链路产物，但那一轮 M2 因旧超时反复中止（见 §7），章节控制没有被完整跑通一轮。

### 4.3 13.3 Convergence Test（五种信息状态）

| 场景 | 结论 |
| --- | --- |
| 信息不足 | PASS（sim S10 拒绝过早 FINAL，强制补 EXPORE 段） |
| 信息充分 | PASS（sim S1：探索 + 验证两段后 FINAL 放行并收口） |
| 多方案竞争 | PARTIAL（`candidates.ts` 能排序并解释取舍，offline 4 项；真实 M2 未产出候选对照） |
| 重要未决证据 | PASS（offline `pending evidence is an arc gap`、`open evidence blocks finalization`） |
| 进一步研究边际价值低 | PARTIAL（`convergence.ts` 用五条件近似判定，无独立的边际价值模型） |

### 4.4 13.4 Quality Regression Test（三道旧题基线）

| 项 | 结论 |
| --- | --- |
| 题目 1 B+ Tree vs Hash Index | NOT TESTED（本轮未在 v02 代码上重跑） |
| 题目 2 离线中文文档检索系统 | PARTIAL（`exp/v2-q2-design.md` 有产物，但 GRADE 对照只做了主观通读，未按 `exp/GRADE.md` 三级重评） |
| 题目 3 间歇 502 诊断 | NOT TESTED |
| 重复 / 矛盾 / 未回写 / 过度发散 / 冗长 / 过早结论 | PARTIAL（编辑闸门与收敛闸门针对性设计，见 §8 与 PART 8；缺重跑后的对照数据） |

### 4.5 13.5 M2 Control Test（M1 发现颠覆性事实）

| 步骤 | 结论 |
| --- | --- |
| 1 检测变化 | PASS（sim S9 `goal version bumped` / `goal replaced`） |
| 2 解释旧计划为何失效 | PASS（`trajectory.ts` 记录 `reason`，planner prompt 要求命名触发发现） |
| 3 锁定受影响的未来任务 | PASS（sim S9 `old chapters locked`） |
| 4 生成新 Local Blueprint | PASS（sim S2 新旧蓝图并存，旧章保留） |
| 5 计划通过校验 | PASS（`protocol.ts` 严格解析 + 失败降级 `derived`） |
| 6 释放 M1 | PASS（sim S1/S2 `host.steers` 增加） |
| 7 M1 确实执行了新框架 | PARTIAL（L1 由 steer 承载验证；真实链路未在修复后跑通） |

`If M2 only generates a suggestion while M1 continues the old task, the test fails.` → 本项在 L1 层不成立（M1 只能通过 steer 推进，旧章被 LOCKED 后不可执行）；真实链路层待重启后复核。

---

## 5. CART 十项验收

| # | 要求 | 证据 | 结论 |
| --- | --- | --- | --- |
| 1 | Planner 能渐进分解复杂任务 | `globalplan.ts` 维度 + 临时未来章；offline 4 项 | PASS（L1）/ PARTIAL（L2） |
| 2 | M1 拿到当前章的详细指令 | 蓝图契约；prompts `chapter section states the aim` / `carries tool guidance` | PASS |
| 3 | M2 能比较候选下一步 | `candidates.ts` + offline `candidates parse`、`ranking picks the higher score`、`ranking explains itself`、`a single candidate is not a comparison` | PASS（L1）/ NOT TESTED（真实 M2 产出） |
| 4 | 计划仍有效时能保持不变 | sim S3 `identical plan keeps version 1`、`counted as a keep`；offline `identical plans are not changes` | PASS |
| 5 | 轨迹记录有意义的规划决策 | `trajectory.ts` + offline 9 项（决策、当前章、临时未来、已验证发现、回滚点、已退役方向、未决问题） | PASS |
| 6 | 已否决方向不被反复重提 | `trajectory.ts` 保留 retired directions 且注入 planner prompt（`renderTrajectory`），prompt 明令 `Never re-propose a direction you already retired unless new evidence appears` | PASS（L1）/ PARTIAL（L2 未测） |
| 7 | 局部错误触发定向回滚 | `rollback.ts` R1：offline `R1 re-opens the latest delivered chapter`、`R1 honours a named chapter`、`a rollback re-opens the chapter`、`the re-opened chapter becomes executable again`、`unrelated chapters are untouched` | PASS |
| 8 | 目标大改触发全局重规划 | R2：offline `R2 re-opens the whole plan`、`a goal change justifies a global rollback`；sim S9 | PASS |
| 9 | 新信息不自动导致无谓重规划 | offline `no trigger means no replan request`、`a better path touches only the future`；sim S3 keep | PASS |
| 10 | 研究价值不足时收敛 | 五条件收敛闸门 + sim S10/S15 | PARTIAL（无独立边际价值模型，见 §4.3） |

R0（向前重规划）/ R1（局部回滚）/ R2（全局回滚）三级都在 `rollback.ts`，offline 有对应用例；`a trigger name is coerced` 保证外部触发名不会误配。

---

## 6. 自动化测试证据（L1）

```
node --test test/load.test.mjs      → 24 个模块 import 全通过
node --test test/offline.test.mjs   → 168 项，ALL OFFLINE CHECKS PASSED
node --test test/sim.test.mjs       → 70 项，ALL SIMULATION CHECKS PASSED（S1–S16）
```

重点场景（sim）：

| 场景 | 覆盖 |
| --- | --- |
| S1 | 完整弧线：开篇 → 探索 → 验证 → FINAL 收口，无多余 steer |
| S2 | 章节中改写计划：运行中章节存活、版本递增、已完成前缀保留 |
| S3 | 计划不变：版本不动、计为 keep（防 churn） |
| S4/S5 | Planning Gate 超时的有界等待 → 回退蓝图 |
| S6 | 重复帧忽略、TTFT 记录 |
| S7 | 取消不 steer、正确收口 |
| S8 | 周期唤醒非阻塞、规划在飞标记 |
| S9 | 目标变更：全部 LOCKED、无执行章 |
| S10 | 过早 FINAL 被拒 + 强制补章 + `arcGaps` 上报 |
| S11 | 开关：关 → 不编排；开 → 编排且**跨 turn 保持开启** |
| S12 | DIRECT 不调用 M2、不 steer |
| S13 | 关 → 无 COG-1 段；开 → 有开篇指令；DIRECT → 段隐藏 |
| S14 | 最终答案被编辑闸门扣住 → REVIEW 段放行 → 再收口 |
| S15 | 被阻塞的 final：turn 保持打开、阻塞条件被点名、可补段 |
| S16 | **本轮修复**：M2 的 signal 是 turn 级而非 step 级；step 边界不取消 M2；turn 结束才释放；turn 正确关闭 |

S16 的 5 项正是本轮根因修复的回归护栏。

---

## 7. 真实链路证据（L2）

### 7.1 修复前的失败形态

`traces/be7c3779-ea0e-4c41-b953-74cfd8cb6615.jsonl`（一次独立验证会话，38 条事件）：

```
cog/planner-failed  trigger=initial     reason="aborted: ABORTED Request was aborted"  planVersion=0
cog/planner-failed  trigger=checkpoint  ... ×3
cog/planner         trigger=checkpoint  latencyMs=19224  finish=stop  planVersion=0→1
cog/planner-failed  trigger=checkpoint  reason="aborted: ..."  planVersion=1
```

6 次调用，5 次中止、1 次成功（19 224 ms）。根因两条，都已修：

1. **超时值是我发明的**：`m2TimeoutMs` 曾是 20 000 ms，而真实 M2 延迟 p50 6.2 s、p90 10.9 s、最长 15.4 s（61 次采样），19.2 s 那次是长尾。现已改为 `180000`，并按你的要求把语义定为"失效请求保护，不是节奏限制"（`docs/02-运行与配置/CONFIG.md`）。
2. **M2 的生命周期绑错了对象**：原来用 step 级 `turn.signal`，step 结束就把 M2 取消。现已改成 `TurnState.lifecycle`（turn 级），只在 `finishTurn` 中止。

provider 把所有中止折叠成同一句 `ABORTED Request was aborted`，所以 `planner.ts` 现在自己区分 `timeout:` 与 `cancelled:`，`cog1_status` 里能读出到底是哪一种。

### 7.2 修复后的状态

- L1：S16 五项 + offline 三项（`m2TimeoutMs >= 120000`、`m2MaxTokens === 0`、`m2ReasoningEffort === ''`）全绿。
- L2：**NOT TESTED** —— 需要 Host 重启（§0.2）。

### 7.3 另一条真实链路事实

`traces/session-ea48bf79-….jsonl`（907 条事件，13 个 turn，61 次 M2 调用）说明规划链路本身在真实环境里是工作的：`cog/planner` 与 `cog/admit` 成对出现，章节推进正常。缺的是"修复后一轮完整 FULL 题 + 四项指标数值"，不是从零。

---

## 8. 未验证项清单（不写成 PASS）

| 项 | 为什么没做 |
| --- | --- |
| 13.1 30 题激活测试 | 需要 30 次真实调用；且 Host 未重载修复代码，先跑等于测旧代码 |
| 13.4 三道旧题重跑 | 同上；基线在 `exp/GRADE.md`（Level 3），重跑比对需要修复生效后一次性做完 |
| 四项指标的真实数值 | 依赖 13.4 的 FULL 题运行 |
| 3.4 运行中升级 / 降级 | 需要构造"中途复杂度变化"的真实题目，未构造 |
| CART #3 / #6 的真实链路证据 | M2 需能稳定产出候选对照；修复前 M2 反复中止，无法取得 |
| 修复后 live `blueprintSource=planner` | 历史上真实 M2 未稳定返回 `local_blueprint`，运行时按规则从章节内容派生（`blueprintSource=derived`）。这是设计上的容错，不是失败；但"M2 主动给出蓝图"这一理想路径仍未在 live 观察到 |
| 同题对照臂（COG-1 vs 单模型） | 需要在修复后跑两臂，成本高，本轮未做 |

---

## 9. 交付动作：重启后需复核（一次做完全部）

重启 DSH Host 后，下面 6 条应当同时成立；任何一条不成立就是回归：

| # | 复核项 | 期望 |
| --- | --- | --- |
| 1 | `cog1_inspect` 的 config | `enabled: true`、`skipSubagents: true`、`alwaysOn: false`、`trace: false`、`m2TimeoutMs: 180000` |
| 2 | 不变量 `switch actually governs` | `ok: true`（`alwaysOn: false` 生效后不再被忽略） |
| 3 | 撤销一个 turn 的实验开关 | 关掉开关 → 该会话不再编排，且**不会自动打开**（开关归用户，按会话持久） |
| 4 | 一道 FULL 题 | `cog/planner` 成功、`cog/planner-failed` 为 0；`metrics.plannerCalls > 0` |
| 5 | 四项指标 | `effectiveness` 里至少一项为非 `null` |
| 6 | 子 Agent 开销 | `skipSubagents: true` 下子 Agent 会话不被编排 |

复核通过后，§4.1 / §4.4 / §8 里的 NOT TESTED 项才具备执行条件；那份数据要单独出一轮报告，不并进本文件。

---

## 10. 本轮结论

- 规格 PART 1–16 的主体能力已经落地，L1 有 263 项断言（24 + 166 + 71）覆盖，且全部通过。
- 唯一一条"设计层面的错"是本轮定位并修掉的两处：**M2 生命周期绑到 step**、**超时值凭空发明**。两处都属于"插件不该自己发明模型参数"的同一类问题，现已按 DSH 自身设置为准。
- 真实链路层因为上面这两处修复还没生效（Host 无热重载），只能给出修复前的失败证据和修复后的 L1 证据；L2 的复核清单在 §9，6 条一次跑完。
- 验收等级：本轮**不给 Level 断言**。v01 的 Level 3 是旧架构在旧代码上的结论；v02 需要按 `exp/GRADE.md` 在同一批题目上重评后才能定级。
