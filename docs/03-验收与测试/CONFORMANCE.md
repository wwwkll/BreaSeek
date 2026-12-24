# COG-1 对照文档自查表

这份表是**逐节点**把规格（`writing-block (2).md`，§0–§18 + 三份补充规范 + 运行时模板）与实现、实测行为对了一遍的结果。
判定只有四种：✅ 符合 / ⚠️ 部分符合（写明差在哪）/ ❌ 不符合（写明原因）/ 🚫 受上游限制。

> 本轮（第二轮）根据用户反馈修掉的三类问题，已用 **① ② ③** 标出：
> ① 分段感与段尾/段首总结 ② M2 认知链路过浅 ③ 控制文本泄漏到会话里。

---

**目录**

- [A. 主规格 §0–§18](#a-主规格-018)
- [B. 运行时架构修正（Critical Runtime Architecture Corrections）](#b-运行时架构修正critical-runtime-architecture-corrections)
- [C. 边界与可靠性（Final Runtime Edge Cases）](#c-边界与可靠性final-runtime-edge-cases)
- [D. 章节化生成与周期唤醒（Chapter-based Generation）](#d-章节化生成与周期唤醒chapter-based-generation)
- [E. 运行时 Prompt 模板](#e-运行时-prompt-模板)
- [F. 仍需上游或额外工作的项](#f-仍需上游或额外工作的项)

## A. 主规格 §0–§18

| 文档节点 | 要求 | 实现 | 判定 |
|---|---|---|---|
| §1 十项核心原则 | 首字优先、异步、多步、动态调整、闸门、单答案、隔离、M2 轻量开放、围绕目标、以质量为优化目标 | 全部有对应机制；单答案见 §10 的限制 | ⚠️（§10 见下） |
| §2.1 M1 职责 | 立即开始、只执行已许可任务、完成即停、保持连贯、不重复、不越权 | 由动态 section + `turn-stopping` 准入实现；**①本轮** 新增「禁止段尾总结/段首回顾/宣告计划」的硬规则 | ✅ |
| §2.1 M1 Thinking 默认关闭 | 用户可配，默认关 | `m1FirstStageThinking` 默认 false；跨 step 生效语义已文档化 | ✅ |
| §2.2 M2 职责 1–13 | 理解目标、提前规划、观察输出、判断进度、决定阶段、控制锁定/放行、决定收敛 | 13 条全部落到 `planner` + `gate` + `applyDecision` | ✅ |
| §2.2 M2 认知风格 | 开放、有创造性、敢质疑、找遗漏、反直觉、跨域、不盲从、给理由、优先认知增量 | prompt 层已按此写；**②本轮** 增加 hypotheses / directions / review 三个结构化字段，使「质疑」和「找遗漏」成为可检验的数据而不是形容词 | ✅ 本轮加强 |
| §2.2 M2 Thinking 强制关闭 | 不加思考 | `m2ReasoningEffort` 默认空 = 适配器默认；不猜 effort | ✅ |
| §3.1 正确运行方式 13 步 | 初始化→M1 开写→M2 并行→提前规划→执行→观察→准备→完成→判断→放行/锁定→继续 | 全链路实现；实测 1 个回合 4–14 次 M2 调用 | ✅ |
| §3.2 多步规划 + 增量 | 一次规划多步；允许增删改序合并拆分回退；**每次只做增量调整** | 多步 ✅；增删改序 ✅（`replaceFuture` + `samePlan`）；「增量」是**整份未来计划替换**，不是 diff 合并 | ⚠️ 语义已够用，但不是严格 diff |
| §4.1 为什么需要闸门 | 锁定 4/5、要求先总结、调整后放行 | `LOCKED` + `REQUEST_SUMMARY` 决策 + 重新规划 + 放行 | ✅ |
| §4.2 OPEN/HOLD/FALLBACK/FINAL | 四态语义 | 四态齐全；**HOLD 只在「用户改目标」时出现**，普通章节点用 OPEN | ⚠️ HOLD 使用面比文档窄 |
| §4.3 执行控制原则 | 不中断当前阶段、完成后检查、OPEN 立即、HOLD 等待、FALLBACK 用已批准备选、FINAL 结束 | 全部遵守；不 steer 打断生成 | ✅ |
| §4.4 规划版本控制 | 每份计划独立版本、防止旧计划被执行 | `planVersion` + 准入只读当前版本 + 已完成前缀不被重写 | ✅ |
| §5 直接观察 M1 真实输出 | 不额外让 M1 总结；优先级 1–4 | `StreamObserver` 直接吃 text-delta；无额外总结调用 | ✅ |
| §6.1–6.6 六类认知阶段 | 调研/发散/分析/收敛/反向验证/最终综合，可自由循环 | 策略枚举包含全部 6 类 + REVIEW；**②本轮** 由运行期强制「先发散、再验证，才能 FINAL」 | ✅ 本轮加强 |
| §7.1–7.7 创造性能力 | 目标导向、信息增益、假设管理、多路径、对抗验证、问题重构、创造性改向 | 假设管理（`hypotheses` 增改）、多路径（`directions` 2–3 个）、对抗验证（VERIFY/CHALLENGE + 强制 arc）已数据化；信息增益通过「重复计划不算修改 + 动态唤醒阈值」近似 | ⚠️ 信息增益是启发式，非显式估值 |
| §8 上下文隔离 | M1 全量、M2 精简、N 轮可配、token 预算、不含原始网页/文件/工具日志 | `buildTranscript` 独立构造；`contextTurns`、`m2ContextTokenBudget` 生效 | ✅ |
| §8.4 Prompt Cache | 稳定前缀 + 动态尾部、最新输出在最后、增量更新、记录命中 | 转录只追加；超预算才裁剪；M1 最新输出永远最后；`plannerCacheReadTokens` 单独计量 | ✅ |
| §9 M2 System Prompt 原则 | 精简、开放、不塞业务规则 | 重写后仍简短，但**②本轮** 增加了输出契约字段（thinking/hypotheses/directions/search/review），属于「结构化契约」不是业务规则 | ✅ |
| §10 单条 Assistant Message | 一个用户问题对应一条逻辑回答；M2 指令不显示；中间阶段不标记为最终 | 同一 Turn、同一用户消息；**③本轮** 控制消息改为空内容，会话里不再出现任何 COG-1 指令文本 | ⚠️ 仍是同一回合内多段可见内容块（Chat 按 step 渲染，见 CONFORMANCE §E-7） |
| §10 控制状态 | CONTINUE/STAGE_COMPLETE/YIELD/RESUME/FINAL 走结构化通道 | 用 `agent/steer` + `turn-stopping` 表达，不是文本关键词 | ✅ |
| §11 任务字段 | task_id/plan_version/stage/status/dependencies/execution_permission | 前 5 项有；**dependencies 未实现**（单链章节不需要） | ⚠️ |
| §11 并发处理 | 并发状态、旧版本、重复事件、取消、超时、提前完成、改目标、用户停止 | 全部覆盖（单飞、版本校验、去重、abort、超时、`samePlan`、`updateGoal`、取消） | ✅ |
| §12 配置项 | 模型/Thinking/N 轮/预算/动态资源/闸门超时/轮数/任务数/调试/等待展示 | 除「等待状态展示 UI」外全部实现 | ⚠️ 无等待态 UI |
| §13 逻辑组件 8 个 | Turn Controller / M1 Executor / M2 Planner / Gate / Context / Cognitive / Scheduler / Convergence | 映射到 `orchestrator` / 原生 loop / `planner` / `gate` / `prompts` / `cognition` / `triggerPlanning` / `applyDecision` | ✅（文件更少，符合「不要机械拆模块」） |
| §14 开发阶段 1–4 | 架构调查→MVP→认知能力→质量验证 | Phase 1/2/3 完成；Phase 4 只做了小样本 | ⚠️ 无系统 benchmark |
| §15 T1–T15 | 15 项验收 | 见 TEST-REPORT §1（13 项通过，T12 数值待重采、T15 未定量） | ⚠️ |
| §16 A/B/C Benchmark | 三种模式对比 11 项指标 | **未执行** | ❌ 明确未做 |
| §17 交付物 10 项 | 可安装插件、源码、配置、说明、架构图、状态机、API 说明、测试报告、性能数据、限制 | 全部有；「性能数据」是小样本 | ⚠️ |

## B. 运行时架构修正（Critical Runtime Architecture Corrections）

| 文档节点 | 要求 | 实现 | 判定 |
|---|---|---|---|
| §1 尊重原生 Turn/Step | 不假设多次生成合成一条 Session Message；在表现层聚合；保留原生事件 | 保留原生事件、不写自定义 Session 事件；聚合仍是已知限制 | ⚠️ |
| §2 原生生命周期钩子 | `agent/assistant-stream` / `agent/pre-step` / `session/event` / `ctx.llm.stream()` / `inject|steer|followup` | 用了 4 个；`session/event` 未用（不需要，状态为派生态） | ✅ |
| §3 用 pre-step 实现闸门 | 且明确 reject ≠ HOLD | 插件从不 reject；HOLD 用「不 steer + 重规划」实现 | ✅ |
| §4 直接流式观察 + 事件驱动批处理 | 不每 token 调用 M2；去重 | 500 token 阈值 / 章节边界 / 改目标三种触发；按 index 去重 | ✅ |
| §5 稳定 M2 前缀 | 追加式、不复写已提交历史 | 只 push；裁剪只在超预算时 | ✅ |
| §6 真异步 | M2 可在 M1 执行中规划；M1 不等 M2 | 实测与 S8 断言 | ✅ |
| §7 回合级呈现 | 不伪造 Session 事件 | 同上（表现层限制保留） | ⚠️ |
| §8 能力矩阵 | 编码前给矩阵 | ARCHITECTURE §4（带源码行号） | ✅ |
| §9 优先完整闭环 | 12 步最小成功原型 | 12 步全部跑通（本会话即实例） | ✅ |

## C. 边界与可靠性（Final Runtime Edge Cases）

| 文档节点 | 要求 | 实现 | 判定 |
|---|---|---|---|
| §1 初始生成不等初始规划 | M1 先给有界开篇 | 初始规划 `void` 触发；开篇指令有界 | ✅ |
| §2 可靠阶段边界 | 不靠 M1「自愿」；考虑预算/生命周期事件 | 边界在 `turn-stopping`；**没有** per-step token 预算（因接口限制，见 TEST-REPORT L2） | ⚠️ |
| §3 观察/规划/准入分离 | 三件事独立 | `onStream` / `triggerPlanning` / `onTurnStopping` | ✅ |
| §4 不可信内容隔离 | 引用内容不得改写控制 | M2 prompt 明文规定；控制权在 Host | ✅ |
| §5 用户干预与目标版本 | goal versioning、失效、取消传播、按最新请求重规划 | `goalVersion` + `LOCKED` + abort + 重规划 | ✅ |
| §6 跨阶段连续性 | 不重复开头/结论、术语一致、必要时修正而不否认 | **①本轮** 从「提示」升级为显式禁令 + 「就地更正」要求 | ✅ |
| §7 七条最终可靠性条件 | 无重复文本、无过期执行、无无限等待、无提前关闭、无泄露、取消后不执行、不丢历史、不可信内容不越权 | 全部有对应断言（S1–S10） | ✅ |

## D. 章节化生成与周期唤醒（Chapter-based Generation）

| 文档节点 | 要求 | 实现 | 判定 |
|---|---|---|---|
| §1 按章节生成 | M2 定结构、M1 一次一章、不自动续章、Orchestrator 强制边界、M2 审阅后放行 | 全部实现 | ✅ |
| §2 M1 配置 | 两种思考模式；恢复时带上文/当前章目标/最新指令；优先级 1–3 | 优先级写在 `M1_RULES`；**①本轮** 明确了「最新用户指令 > 最新 M2 计划 > 自己的旧分析」 | ✅ |
| §3 M2 周期唤醒 | 500 token 可配；观察连续、调用周期；M2 运行中不并发；不丢文本 | 阈值可配 + 单飞 + `queuedTrigger` 排空 + 观察去重 | ✅ |
| §4 规划决策类型 9 种 | KEEP/MODIFY/ADD/REMOVE/REORDER/REQUEST_SUMMARY/REDIRECT/CONVERGE/FINAL | **②本轮** 让 REQUEST_SUMMARY / REDIRECT / VERIFY / CONVERGE 在不带章节列表时也真正改变执行（生成对应类型的已批准部分），此前只认章节数组 | ✅ 本轮修正 |
| §5 上下文连续性 | M1 保留足够上文；M2 独立精简；最新输出在最后；保持缓存 | 同上 | ✅ |
| §6 用户中断 | 用原生中断机制；捕获最新输出；失效后续任务；按新指令重规划 | 全链路实现 | ✅ |
| §7 最终验收 14 步 | 从 M1 立即开始到「UI 一条连续回答」 | 1–13 步通过；第 14 步受 Chat 渲染限制 | ⚠️ |

## E. 运行时 Prompt 模板

| 文档节点 | 要求 | 实现 | 判定 |
|---|---|---|---|
| §1 M1 System Prompt | 角色/职责/执行规则/规划权威/输出规则；「只生成当前章、不到期不越权、不输出控制信息」 | 重写为 `M1_RULES` + 分段 section；**①③** 禁止总结/回顾/控制文本 | ✅ |
| §2 M2 System Prompt | 角色/核心行为/规划原则/认知策略/控制权/效率 | 重写；新增「每轮先想三问」和认知弧 | ✅ |
| §3 M1 初始生成 Prompt | 立即开始、给初步判断、不试图完成整题、到边界停下 | 有界开篇 + 「不要宣告计划」 | ✅ |
| §4 M1 续章 Prompt | 自然衔接、不重复、按最新指令、到边界停 | 已合并进 `M1_RULES` + 分段 section | ✅ |
| §5 M2 输出 Schema | 机器可读、被 Orchestrator 校验 | JSON 提取 + 宽校验 + 一次修复重试 + 默认值补全 | ✅ |
| §6 推理配置管理 | M1/M2 配置分离；周期唤醒参数可配 | 独立配置项 | ✅ |
| §7 实现注记 | 不要只靠 prompt；用原生 API 强制 | 边界/准入/版本/取消都在代码里强制 | ✅ |

## F. 仍需上游或额外工作的项

| 项 | 性质 | 原因 |
|---|---|---|
| 字面单气泡 | 🚫 上游 | Chat 每个 step 一个节点；一个 target 只能注册一个 group definition |
| 每阶段硬 token 预算 | 🚫 上游接口 | 只能创建 agent 时固定或走已废弃的 `agent/request` |
| 计划持久化 | 🚫 上游接口 | 自定义 Session 事件类型不支持 |
| 设置页表单 | 🚫 打包方式 | 工作区插件无法解析 schemastery |
| §16 A/B/C benchmark | ⏳ 未做 | 需要多轮采样与评分 |
| 等待态 UI | ⏳ 未做 | 需要 Client 面板与 Host→Client 数据通道 |
