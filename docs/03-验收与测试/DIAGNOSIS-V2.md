# V2.0 前置诊断：M2 为什么控制不了 M1

依据：PART 12 Phase 0 的要求——先诊断，找出 Prompt / JSON 协议 / Orchestrator / Planning Gate 哪一层失效，再做最小改动。
所有结论附源码位置；未经代码证实的推断单独标注。

---

**目录**

- [0. 一句话结论](#0-一句话结论)
- [1. 控制面缺失（最重要）](#1-控制面缺失最重要)
  - [1.1 协议层丢弃结构化字段](#11-协议层丢弃结构化字段)
  - [1.2 顶层协议不识别 V2.0 结构](#12-顶层协议不识别-v20-结构)
  - [1.3 M1 实际收到的只有一句话](#13-m1-实际收到的只有一句话)
  - [1.4 M2 被 prompt 明确要求写短](#14-m2-被-prompt-明确要求写短)
- [2. M2 的失明（控制力的另一半）](#2-m2-的失明控制力的另一半)
  - [2.1 历史恒为空](#21-历史恒为空)
  - [2.2 计划历史被裁剪，头部冻结](#22-计划历史被裁剪头部冻结)
- [3. 质量问题的形态学来源（对应 GRADE.md）](#3-质量问题的形态学来源对应-grademd)
- [4. 最小安全升级路径（按依赖排序）](#4-最小安全升级路径按依赖排序)
- [5. 未验证项（须在实现时实测）](#5-未验证项须在实现时实测)

## 0. 一句话结论

M2 不是"不够聪明"，而是**没有控制面**：V2.0 设想的蓝图字段在协议层被丢弃，M1 收到的只有一句 aim；同时 M2 本身是"失明"的（无历史、计划历史被裁剪）。两件事叠加，M2 只能反复重画计划，而重画的产物又只能以"追加"的形式落地。

---

## 1. 控制面缺失（最重要）

### 1.1 协议层丢弃结构化字段

`src/protocol.ts:57-72` 的 `asChapter` 只读取四个字段：

```ts
title ?? name        // 标题
objective ?? task ?? goal   // 目标
stage_id ?? id ?? chapter_id // id
strategy / status
```

V2.0 PART 6.2 要求的十二项（Questions to Answer、Required Analysis Dimensions、Research Requirements、Required Content、Expected Findings、Content to Avoid、Completion Criteria、Relationship to Previous/Future Chapters）**没有任何一项被解析**。即使 M2 输出它们，也会在 `asChapters` 里被静默丢弃。

### 1.2 顶层协议不识别 V2.0 结构

`src/protocol.ts:107-121` 只接受：

- `chapters` / `future_stages` / `future_chapters` / `stages`
- `decision`、`planning_gate`/`gate`、`final`、`next_stage_id`、`execution_instruction`

V2.0 PART 11 的 `activation`（mode/planning_level）、`global_plan`、`local_blueprint`、`planning_control` **全部不在解析范围内**。后果是一种特别难查的失败：`parseDecision` 返回 `ok: true`（因为能找到 JSON 对象），但结构化内容全丢，表面上像"M2 保守地没规划"。

### 1.3 M1 实际收到的只有一句话

`src/prompts.ts:142-148` 的 `executorSection` 把蓝图压成：

```
Aim of this part: ${chapter.objective}
Approach: ${chapter.strategy} — ${guidance}
```

`guidance` 来自 `strategyGuidance()`（`prompts.ts:76-100`），是按 strategy 枚举的固定句子，与具体章节内容无关。所以 M1 每章拿到的"任务说明"= 一句 objective + 一句策略套话。这不是"控制"，这是"提示"。

### 1.4 M2 被 prompt 明确要求写短

`src/prompts.ts:43`：

> Keep it compact: short titles, one-sentence objectives, at most 6 chapters … Prefer shorter over complete — you are rationed to a few hundred output tokens.

即便补齐了协议，这条指令也会压制 Global Plan 的产出。`prompts.ts:10` 的 system prompt 仍是 v1 的 "Creative Planner and Cognitive Director"，不是 V2.0 的 "Adaptive Cognitive Architect"。**V2.0 的 prompt 从未被写入。**

---

## 2. M2 的失明（控制力的另一半）

### 2.1 历史恒为空

`src/orchestrator.ts:436-439` 只在 `finishTurn` 里写 history：

```ts
if (turn.goal !== '' && turn.observer.answer !== '') {
  state.history.push({ goal: turn.goal, answer: turn.observer.answer })
}
```

而回合在早期几乎从不走 `finishTurn`（`UNSUPPORTED_CONTENT` 等），实测 `cog1_inspect` 反复返回 `historyTurns: 0`。M2 于是每轮都只看到一句孤立的目标，把"我们的插件"当成陌生插件去猜（`cog1_status` 的 hypotheses 里出现过 "It is a UI switch in the user's own product"）。

### 2.2 计划历史被裁剪，头部冻结

`src/orchestrator.ts:830-841` 的 `buildTranscript` 在首次构建后不再更新头部；头部包含 `initialPlanBlock`，即**规划第 0 版**的计划。`pruneTranscript`（`orchestrator.ts:873-889`）在超出 `m2ContextTokenBudget`（默认 6000）时只保留头部两条 + 尾部若干检查点，中间的 `MODIFY_PLAN` 理由整段丢弃。

实测证据：某一轮 `planVersion` 涨到 12、章节出现 `C2`/`C2-2`/`C2-3`/`C2-4` 四条同义标题，规划器还在假设清单里声称"需要一份摘要"。

---

## 3. 质量问题的形态学来源（对应 GRADE.md）

三题实测（`exp/q1-fact.md`、`exp/q2-design.md`、`exp/q3-diag.md`，评审见 `exp/GRADE.md`）都是 Level 3，共同缺陷是：

- 同一结论换框架重讲（题一 1/3 篇幅）；
- 中途修正只追加、不回写（题二三组冲突数值：`2 核 8 G` vs `4C16G`、`30–60 分钟` vs `5.5 小时`、`0.65/0.80` vs `0.70/0.85`）；
- 排队算术口径漂移（题三 P99 当均值、ρ 混用）。

这不是三个独立的模型失误。**分章追加的形态决定了只能追加**：M1 每章只被要求"写下一段"，插件没有任何机制让它回改已写出的段。于是"发现前面错了"只能表现为"在后面再写一段纠错"，而读者必须自己裁决两个版本。PART 8 的 Final Editorial Pass 正是缺的那一环——现在代码里不存在。

---

## 4. 最小安全升级路径（按依赖排序）

| 顺序 | 改动 | 为什么必须排在前面 | 影响面 |
|---|---|---|---|
| 1 | `protocol.ts` 接受 `global_plan` / `local_blueprint` / `activation` | 不先扩协议，后面所有蓝图都无处落地 | 单文件，向后兼容旧字段 |
| 2 | `Chapter` 增加蓝图字段，`executorSection` 渲染完整蓝图 | M1 拿到可执行的合同而非一句话 | `plan.ts` + `prompts.ts` |
| 3 | 换 M2 system prompt 为 Adaptive Cognitive Architect，去掉"写短"指令 | 否则新协议也会被"求短"压回原形 | 单文件常量 |
| 4 | 修复 M2 失明：history 在回合结束可靠写入；头部改为"当前计划快照"而非第 0 版 | 否则蓝图再全，M2 仍在半盲重画 | `orchestrator.ts` 两处 |
| 5 | Complexity Gate（DIRECT / ASSISTED / FULL） | 先解决"短问题被拆十段" | 新增模块，默认保守 |
| 6 | Final Editorial Pass | 解决 GRADE 里的一致性缺陷 | 新增一步 |

前 4 项是"让 M2 有能力控制"，后 2 项是"让它用得对"。

---

## 5. 未验证项（须在实现时实测）

- `agent.model.select()` 能否在 M2 与 M1 使用不同 reasoning effort：`deepseek-flash` 声明了 `off/low/high/max`（`list_subagent_models` 已确认），但 M1 章节级关思考的生效时机仍是"下一 step"，未在真机验证。
- `subagent` 工具的显式 `reasoning_effort` 在当前会话被拒（`child LLM route ... not allowed`），需要先确立 model-selection policy 才能用于实验。
- Final Editorial Pass 若采用"重写已写段落"，与 DSH 的 append-only 分章渲染是否冲突，未验证。
