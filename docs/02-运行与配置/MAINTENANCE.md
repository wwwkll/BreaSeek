# 检修与替换手册（MAINTENANCE）

这份文档面向“以后要改这套流程的人”——包括未来的我。目标是：**不必重读全部源码，也能安全地换掉工作流、定位故障、回退。**

---

**目录**

- [1. 先看哪里：检修口](#1-先看哪里检修口)
- [2. 结构：谁负责什么](#2-结构谁负责什么)
- [2.5 一个回合的完整生命周期（V2.0）](#25-一个回合的完整生命周期v20)
- [3. 换掉工作流：四步](#3-换掉工作流四步)
- [4. 不许破坏的不变量](#4-不许破坏的不变量)
- [5. 每回合开关：状态机](#5-每回合开关状态机)
- [6. 常见故障 → 定位](#6-常见故障-定位)
- [7. 测试与验证](#7-测试与验证)
- [8. 回退](#8-回退)

## 1. 先看哪里：检修口

两个只读工具，随时可调，不会打断正在进行的回合：

| 工具 | 回答什么 |
|---|---|
| `cog1_status` | 本会话的**运行态**：当前章节计划、闸门状态、规划器决策序列、每回合延迟与 token/缓存指标 |
| `cog1_inspect` | 本插件的**结构态**：挂载的是哪个 workflow、开关状态、不变量自检结果，以及每个可替换接缝对应的文件与替换方式 |

命令行等价物（在输入框直接敲）：

```
/cog1 status    人类可读的一行状态
/cog1 state     机器可读 JSON（按钮在用）
/cog1 inspect   结构态快照（等同 cog1_inspect 工具）
/cog1 on|off    为本会话的下一轮上/下开关
```

出问题时的第一动作永远是 `cog1_inspect`，看 `checks` 里哪一条 `ok: false`。

---

## 2. 结构：谁负责什么

```
cordis.patch.yml      → 插入 loader 行（enabled / mode / 各项阈值）
  └ plugin.ts         → 只做四件事：校验配置、向接缝要 workflow、注册通用表面、注册 /cog1
      └ workflows.ts  → 接缝：mode → Workflow 实现
          ├ cog       → orchestrator.ts（异步编排：M1 写作 + M2 规划 + 闸门）
          └ serial    → serial.ts（先出大纲、再一次性写完，无中途重规划）
      ├ activation.ts → 自适应启动：六维打分 → DIRECT / ASSISTED / FULL
      ├ workflowlib.ts→ 八种工作流模板 + 五种认知操作（纯数据）
      ├ globalplan.ts → Global Plan 与 L0–L3 规划深度
      ├ trajectory.ts → 规划轨迹（决策/交付/已排除/未解决/回滚点）
      ├ candidates.ts → 候选下一步打分与择优
      ├ rollback.ts   → 重规划触发器 → R0/R1/R2 定向回滚
      ├ convergence.ts→ Finalization Gate 五项判据
      ├ editorial.ts  → Final Editorial Pass（提交前的一致性修复）
      ├ effectiveness.ts → 规划有效性四项指标
      ├ switch.ts     → 用户持有的编排开关
      ├ planner.ts    → M2 的独立模型调用（契约：PlanRequest → PlanOutcome）
      ├ protocol.ts   → M2 JSON → PlanningDecision
      ├ prompts.ts    → M1 章节指令、M2 system prompt、检查点模板
      ├ observer.ts   → assistant-stream 去重累积
      ├ trace.ts      → JSONL 追踪（trace: true 时）
      ├ diagnostics.ts→ 检修口载荷与不变量检查
      └ util.ts       → 消息构造（含续写消息）
```

**设计原则**：`plugin.ts` 不认识具体策略；加一个新 workflow 不需要改它。
`orchestrator.ts` 只做调度与准入，所有判据都在独立模块里，可单独替换与单测。

---

## 2.5 一个回合的完整生命周期（V2.0）

```
用户发消息
  → 开关检查（未开则完全不介入，连提示段都不注入）
  → assessActivation(goal) → DIRECT / ASSISTED / FULL
      DIRECT：不建轨迹、不调规划器、不注入提示段；回合自然结束
      ASSISTED / FULL：继续
  → M2 初始规划 → global_plan + local_blueprint + chapters + candidates
  → 闸门准入第一章 → M1 写该章 → turn-stopping
  → 章节完成：记轨迹、记蓝图合规、检测越界
  → M2 每章重评：KEEP / 修改未来 / R0/R1/R2 回滚 / 收敛
  → 若请求 FINAL：
      ① 多章答案先跑一次 Final Editorial Pass（REVIEW 章，原地修）
      ② Finalization Gate 五个条件，未满足则放行一个针对性补章（最多 2 次）
      ③ 两者都过 → 回合结束，记录收敛准确性
```


---

## 3. 换掉工作流：四步

1. **实现**：新建模块，导出满足 `Workflow` 的对象（见 `src/workflows.ts` 的接口）：

```ts
interface Workflow {
  name: string
  attach(): () => void                       // 注册运行时监听，返回解绑函数
  sectionText(agent: any): string            // 动态系统提示段文本，空串表示不介入
  status(agent: any): Record<string, unknown> // 状态工具的输出
  extraListeners?(ctx: any): () => void       // 额外监听（如 serial 的 turn-stopping）
}
```

2. **登记**：在 `src/workflows.ts` 的 `WORKFLOWS` 里加一项，并在 `bindWorkflows` 里绑定具体类。
3. **开配置值**：在 `src/config.ts` 的 `CogConfig['mode']` 联合类型与 `resolveConfig` 的校验里加入新名字。
4. **选用**：`cordis.patch.yml` 写 `mode: <新名字>`，重装 bundle 后生效。

`mode: off` 不构造任何 workflow，`plugin.ts` 会注册一个只报 `workflow: 'off'` 的 status 工具，便于确认“确实是关着的”。

---

## 4. 不许破坏的不变量

替换任何一层时，这几条必须保持，否则会以很难查的方式坏掉：

| 不变量 | 为什么 | 检查点 |
|---|---|---|
| 续写消息必须带**非空正文** | 空内容会被适配器编码成“系统更新”，DeepSeek Messages 拒绝这种序列（`UNSUPPORTED_CONTENT`），回合当场死掉 | `diagnostics.ts` 的 `continuation carries text` |
| 章节 id 唯一 | 重复 id 会让计划替换按 id 拼接时错位，表现为章节无限增殖 | `diagnostics.ts` 的 `chapter ids unique` |
| 开关每个回合只 claim 一次 | 多 claim 会让开关跨轮泄漏 | `switch.ts` 只有 `claimTurn` 一处写入 `armed` |
| 不给 M2 自造输出上限 | 截断的 JSON 会触发修复重试并掩盖真因；上限应跟随 DSH 模型设置 | `diagnostics.ts` 的 `no output cap invented` |
| 插件默认不改模型档位 | 用户选择优先；`m1ReasoningEffort`/`m2ReasoningEffort` 默认空 | `config.ts` 默认值 |
| 监听器必须能被解绑 | 重装/禁用后残留监听会重复发消息 | 全部经 `ctx.effect` 注册 |

---

## 5. 每回合开关：状态机

```
点击开 → requestFor(id, true)        → 按钮「开」
回合开始 → claimTurn(id, turn)       → 记 armed=turn → 按钮「本轮中」
回合结束 → releaseTurn(id, turn)     → 清 armed → 按钮仍是「开」
```

要点：

- 状态以 **Host 内存为准**，按 sessionId 隔离；**同时写回 `storage`**（表 `switch`），Host 重启后由 `hydrate()` 恢复。没有这份持久化时，重启会让 Host 忘记用户的选择，而按钮仍按客户端记忆显示「开」——**按钮开着但插件不介入**正是由此产生，属于必须避免的失效。
- 开关**不自动关**：`releaseTurn` 只清 `armed`，`on` 集合保持到用户自己点关。按钮随 `useSession` 的 `running` 显示「运行中」只是心跳，不改变开关值。
- 客户端**读不到** Host 状态（`session.command()` 只返回 `{matched}`），所以按钮是「用户的意图 + 本地记忆」，真正的权威在 Host；`cog1_inspect` 的 `switchPersistence` 字段说明这次进程有没有把开关落到 `storage`（`memory-only` 表示本次无法跨重启保留）。
- 客户端每次挂载最多补发一次 `/cog1 on`（`useRef` 守卫），失败时**不清除**本地记忆——清除会把「一次失败」放大成「开关自己关了」。
- 开关是**绝对命令**：开着时该回合的激活判定不允许落在 `DIRECT`。`startTurn()` 会把 `DIRECT` 升级为 `FULL`，并在 `activation.reason` 里写明原因。否则本地关键词打分可以把用户明确要求接管的回合悄悄降级成单模型，外观上就是「按钮开着但插件没进来」。`DIRECT` 仍存在于 `alwaysOn` 的实验会话（那里没人能按按钮，auto 打分才是权威）。

---

## 6. 常见故障 → 定位

| 现象 | 先看 | 常见原因 |
|---|---|---|
| 按钮点了没反应 | `/cog1 status` 是否有回执 | `commands` 未注入 / 命令名冲突 |
| 按钮显示「开」但插件不接管 | `cog1_inspect` 的 `switch.on` 与 `switchPersistence` | Host 侧没开着：本轮进程没恢复开关（`memory-only`），或开关是在别的会话开的 |
| 回合崩溃，`UNSUPPORTED_CONTENT` | `cog1_inspect` 的续写检查 | 续写消息退化成了空内容 |
| 章节标题重复、计划版本狂涨 | `cog1_status` 的 `planVersion` / `chapters` | M2 丢进度（上下文裁剪），见 `docs/03-验收与测试/ACCEPTANCE-v01.md` F5/F6 |
| 短问题被拆成多章 | `cog1_status` 的 `historyTurns` | 无历史可依，属已知设计边界：短问答不该开 |
| 改完代码没生效 | 进程启动时间 vs 文件 mtime | 必须重装 bundle 或重启 |

---

## 7. 测试与验证

```powershell
$env:ELECTRON_RUN_AS_NODE="1"
& $env:DSH_NODE_EXECUTABLE test\load.test.mjs      # 14 个模块的加载/语法
& $env:DSH_NODE_EXECUTABLE test\offline.test.mjs   # 纯函数与模板
& $env:DSH_NODE_EXECUTABLE test\sim.test.mjs       # 用假 Host 驱动真实 Workflow 的状态机
```

改完**必须重装**（`plugin_manager` 的 `remove_bundle` + `install_bundle`），因为 Client 半边与 Host 半边的登记都发生在安装流程里；只重启不够。

真机验证脚本（三步）：点开按钮 → 观察变「开」→ 发消息 → 回合中变「本轮中」→ 回合结束自动回「关」。

---

## 8. 回退

任一层次都可单独回退：

```yaml
mode: off          # 不构造 workflow，仅保留状态工具
enabled: false     # 整个插件不注册（连状态工具都没有）
```

彻底移除：`plugin_manager` 的 `remove_bundle`，目标 `@local/cog-1`。
