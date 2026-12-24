# COG-1 测试报告（冻结于 v01，历史基线）

> **本文冻结在 v01 阶段**（旧架构、旧测试数量），仅作历史基线保留。
> 当前测试数量与 v02 统一验收结论请以 [ACCEPTANCE-V2.md](ACCEPTANCE-V2.md) 为准。
> 环境：DeepSeek Harness **0.2.2-rc.5**（Desktop profile，Windows 11）
> 模型：`deepseek-official / deepseek-flash`（M1 = 会话模型；M2 默认跟随 M1 路由）
> 插件：`@local/cog-1@0.1.0`，本地目录 `D:\deepseek harness\插件\cog-1`
> 日期：2026-11-27

**目录**

- [v01 时的三层测试](#v01-时的三层测试)
- [今天的数量](#今天的数量)

## v01 时的三层测试

| 层 | 内容 | 结果 |
|---|---|---|
| L0 加载 | `test/load.test.mjs`：模块逐个 import | 10/10 通过 |
| L1 离线单元 | `test/offline.test.mjs`：配置、M2 JSON 与认知字段解析、计划版本、M1/M2 模板、认知账本 | 43/43 通过 |
| L2 确定性状态机 | `test/sim.test.mjs`：用假 Host 驱动真实 `Orchestrator`，覆盖 10 个场景 | 43/43 通过 |
| L3 真实集成 | 真子代理会话 + 本会话，真实模型调用，`cog1_status` 采样 | 通过，数据见 `traces/` |

v01 的逐项实测表（T1–T12：首次响应时延、M2 真异步、提前多步规划、重规划、
回滚、收敛、编辑复核等）属于当时那一轮的采样记录，已被 v02 的统一验收
（[ACCEPTANCE-V2.md](ACCEPTANCE-V2.md) PART 1–16、§4.4、§7）取代；原始时间戳
仍在 `cog-1/traces/*.jsonl`，逐问答案在 `exp/`。

## 今天的数量

```
node  test\load.test.mjs      # 24 个模块
node  test\offline.test.mjs   # 168 项
node  test\sim.test.mjs       # 71 项（S1–S16）
```

三层合计 263 项断言，全部通过；数量统计与判定同步写在
[ACCEPTANCE-V2.md](ACCEPTANCE-V2.md) 的 §1 与 §10。
