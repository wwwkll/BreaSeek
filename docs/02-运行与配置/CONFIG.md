# COG-1 配置项

配置写在加载器行上。默认值见括号；**所有字段都可省略**。

```yaml
# D:\Users\<you>\.dsh\profiles\<profile>\cordis.patch.yml
- id: cog-1
  name: '@local/cog-1'
  config:
    m2Model: deepseek-chat
```

> 本插件不引入 schemastery（工作区插件无法解析该包），因此设置页不会生成表单；
> 加载时的 `Config['~standard']` 会校验并补齐默认值，非法值直接报错、不会静默忽略。

**目录**

- [开关](#开关)
- [M1（执行模型）](#m1执行模型)
- [M2（规划模型）](#m2规划模型)
- [上下文与调度](#上下文与调度)
- [运行期观测（无需配置）](#运行期观测无需配置)

## 开关

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关。关掉后插件不注册任何运行时监听（连 status 工具也没有）。 |
| `skipSubagents` | `true` | 不编排子代理会话（`subagents.rootOf(agent) !== agent` 时跳过），避免和委派机制互相干扰。 |
| `alwaysOn` | `false` | 实验用：不给按钮也能编排（供没有用户的子代理会话跑质量实验）。正常使用保持 `false`，否则按钮就只是装饰。 |
| `switchForcesOrchestration` | `true` | 用户按下开关即视为「要求编排」：该回合的激活判定不允许落在 `DIRECT`，会被升级为 `FULL` 并写进 `activation.reason`。设为 `false` 才能观察开关下的原始 gate（`activation: auto` 的纯评分行为）。 |

## M1（执行模型）

| 字段 | 默认 | 说明 |
|---|---|---|
| `m1Provider` / `m1Model` | `''` | M1 路由覆盖。**空 = 使用会话里用户在模型选择器里选的路由**（推荐）。 |
| `m1FirstStageThinking` | `false` | 只给「开篇」阶段开 thinking。实现方式：回合之间用 `agent.model.select()` 选中带 reasoning effort 的路由，第一章开始前再切回不带 effort 的路由。仅当该模型确实声明了对应 effort 时才生效。 |
| `m1ReasoningEffort` | `''` | 显式固定 M1 的 reasoning effort。**空 = 完全不动你在模型选择器里的设置**（推荐）。只在做对照实验时填，例如 `off`。 |

> M1 的 thinking 之所以不能「在当前 step 立即生效」：`agent/pre-step` 的 model selection 在监听器运行前就已捕获（`dsh-agent-loop/src/agent.ts:294`），`select()` 只影响**下一个** step。COG-1 利用这一点做「上一回合结束时选中开篇配置 / 首章前切回无思考配置」。

## M2（规划模型）

| 字段 | 默认 | 说明 |
|---|---|---|
| `m2Provider` / `m2Model` | `''` | M2 路由。空 = 跟随 M1。想让规划更快更便宜，就在这里指定一个小模型。 |
| `m2ReasoningEffort` | `''` | 显式 reasoning effort id。空 = 用 Provider 默认（不加思考）。**不会**替用户猜 effort，非法值会让请求失败，所以只在该字段非空时透传。 |
| `m2MaxTokens` | `0` | 单次规划输出上限。**0 = 不发送上限**，交给 DSH 的模型设置决定。设为正数才会透传；给小的值会截断中文多章节 JSON（截断会触发一次修复重试），所以只在下限明确时才设置。 |
| `m2Temperature` | `0.8` | 规划温度，偏高以保持发散与创造性。 |
| `m2TimeoutMs` | `180000` | 失效请求保护，**不是节奏限制**。M2 在关键路径之外（等待由 `gateTimeoutMs` 单独限定），所以这里只用来回收一个永远不会返回的调用。真实观测到的规划耗时可达 19s 以上，因此取值必须远高于它；设得太小会静默取消有用的规划，而 provider 会把这种 abort 一律报成通用的 `Request was aborted`，看起来像外部取消。允许范围 1000–1800000。 |
| `m2SystemPrompt` | `''` | 覆盖内置规划器 system prompt（留空使用内置）。 |

## 上下文与调度

| 字段 | 默认 | 说明 |
|---|---|---|
| `contextTurns` | `5` | M2 上下文里包含的最近已完成回合数（规格 §8.3 的 N 轮）。 |
| `m2ContextTokenBudget` | `6000` | M2 动态上下文预算（token 估算）。超出时保留首块 + 最近若干检查点。 |
| `wakeThresholdTokens` | `500` | M1 新增多少 token 唤醒一次 M2 检查点（规格「500 token 周期唤醒」）。**只影响规划频率，不打断 M1 生成。** |
| `gateTimeoutMs` | `60000` | 章节边界最多等 M2 多久；超时走 FALLBACK（派生章节）。**这是上限，不是固定停顿**：计划 6s 到就 6s 继续。必须远大于真实规划延迟——实测 p50 ≈ 6s、p90 ≈ 11s、最长 ≈ 19s，provider 慢时还会更久；设成 4s 会让闸门每次都超时、每轮都用派生计划兜底，外观上就退化成"普通单模型回答"。允许范围 200–60000。 |
| `maxChapters` | `12` | 单回合最多执行章节数（防失控）。 |
| `maxPlanRounds` | `30` | 单回合最多规划请求数。 |
| `dynamicResourceScheduling` | `true` | 动态资源调度：M2 连续返回 `KEEP_PLAN` 时把唤醒阈值提高到 1×–4×，一旦真的改计划就回到基准；关闭则固定用 `wakeThresholdTokens`。**不会**关闭异步/闸门等核心机制。 |
| `debug` | `false` | 把规划决策、计划版本、准入日志打到 Host logger（`debug` 级别）。 |

## 运行期观测（无需配置）

`cog1_status` 工具返回：

```json
{
  "plugin": "cog-1", "enabled": true, "orchestrated": true,
  "planning": false, "plannerError": null,
  "turn": {
    "turn": 1, "goalVersion": 1, "planVersion": 2, "gate": "OPEN",
    "chapters": [{ "id": "C2", "title": "…", "status": "COMMITTED", "strategy": "ANALYZE" }],
    "answerTokens": 812,
    "metrics": {
      "ttftMs": 640, "firstChapterAt": 5203, "chaptersCompleted": 1, "steers": 1,
      "plannerCalls": 3, "plannerFailures": 0, "plannerPlanUpdates": 1,
      "plannerLatencyMs": [1785, 903, 811], "gateWaitMs": [120],
      "fallbacks": 0,
      "cacheReadTokens": 1024, "inputTokens": 882, "outputTokens": 370,
      "plannerInputTokens": 5412, "plannerOutputTokens": 1180, "plannerCacheReadTokens": 33792,
      "decisions": ["MODIFY_PLAN", "KEEP_PLAN"]
    }
  }
}
```

`inputTokens / outputTokens / cacheReadTokens / cacheWriteTokens` 是 **M1** 会话请求的用量
（取观测到的最近一次 attempt）；`planner*` 三项是 **M2** 整个回合的累计用量。
`plannerError` 是诊断字段：路由错误、Provider 拒绝、超时都会写在这里，而不是把异常抛进 M1 的生成路径。
