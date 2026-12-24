# 研发模式 V1 基线测试与失败清单（G0）

**结论**　本报告冻结 2026-12-24 17:52–17:59（+08:00）在当前 `cog-1` 工作区实测的 G0 基线。四套既有测试中：`load` 全绿（24/24）；`offline` 178 通过 / 15 失败；`sim` 65 通过 / 14 失败；`classify` 58 通过 / 4 失败；两套设计检查全绿（SQLite 16/16、提示词与资料装配 24/24）。**33 项测试失败是当前基线的既有失败，与[研究交接 §11.2](CODING-RESEARCH-HANDOFF-2026-12-24.md#112-插件原有检查基线)记录的数量和失败项一致，不是全绿，也不能归入后续研发实验的新增失败。** 基线执行者未改产品代码、测试或其它文档，只新增本报告。

**证据边界**　本报告只证明“当前工作区、当前测试快照下哪些命令通过、哪些失败”，不证明失败项的根因归属，也不证明真实模型行为或研发模式 V1 已接入运行时。失败摘要中的归因是断言文本与当前源码的对照观察，除明确标注外未做逐项根因确认。

**目录**

- [1. 环境、版本与命令](#1-环境版本与命令)
- [2. 结果总览](#2-结果总览)
- [3. 设计检查](#3-设计检查)
- [4. 既有失败清单](#4-既有失败清单)
  - [4.1 offline：15 项](#41-offline15-项)
  - [4.2 sim：14 项](#42-sim14-项)
  - [4.3 classify：4 项](#43-classify4-项)
- [5. 既有失败判定与证据对照](#5-既有失败判定与证据对照)
- [6. 未解决项、边界与阻塞](#6-未解决项边界与阻塞)
- [7. 复现命令](#7-复现命令)

## 1. 环境、版本与命令

| 项 | 值 |
|---|---|
| 工作目录（cwd） | `D:\deepseek harness\插件\cog-1` |
| 执行时间 | 2026-12-24 17:52–17:59 +08:00 |
| Git HEAD | `7f708d71ba9696b908e08c68fc81771b4ecfe7aa`（Hand M2 context to the model and speed up planning and charts） |
| 工作区状态 | 非干净：`client.js`、`src/plugin.ts`、`src/workflows.ts`、`.gitignore` 有未提交改动；`test/`、`docs/` 被 `.gitignore` 忽略；另有未跟踪/已暂存的 `_tmp_m2/`。基线针对此工作区，不是干净 checkout |
| OS / Shell | Windows 10（10.0.19045）；PowerShell 5.1.19041.5848 |
| 主用 Node | `$env:DSH_NODE_EXECUTABLE` = `D:\deepseek harness\DeepSeek Harness.exe`，加 `$env:ELECTRON_RUN_AS_NODE="1"`，`--version` 为 **v24.21.0**（Electron 以 Node 方式运行） |
| 对照 Node | PATH 中的 `node`，**v24.15.0** |
| 测试脚本来源 | `package.json` 的 `scripts` 只有 `setup` 与 `postinstall`，**没有 `test` 脚本**；四套测试与两套检查按 `AGENTS.md` 与 `docs/02-运行与配置/MAINTENANCE.md` 第 7 节直接执行 |

主用命令（PowerShell，仓库根）：

```powershell
$env:ELECTRON_RUN_AS_NODE="1"
& $env:DSH_NODE_EXECUTABLE test\load.test.mjs
& $env:DSH_NODE_EXECUTABLE test\offline.test.mjs
& $env:DSH_NODE_EXECUTABLE test\sim.test.mjs
& $env:DSH_NODE_EXECUTABLE test\classify.test.mjs
& $env:DSH_NODE_EXECUTABLE docs\06-研发模式V1\coding-mode-v1.check.mjs
& $env:DSH_NODE_EXECUTABLE docs\06-研发模式V1\coding-prompts-v1.check.mjs
```

**命令侧诊断（不是测试失败）**

- 首次尝试用 `*> 文件` 或 `$out = & $env:DSH_NODE_EXECUTABLE ...` 捕获输出时，得到空输出和空退出码；改用 `... 2>&1 | Tee-Object -Variable out | Out-Null` 后命令、退出码和计数均正常。这是该 Shell/Electron 子进程的输出捕获方式问题，不是测试或环境失败。
- 对照 Node v24.15.0 下重跑四套测试（`node test\<套件>.test.mjs`），**通过/失败数与失败项与主用 Node 完全一致**；`node --experimental-transform-types test\classify.test.mjs` 也得到 58 通过 / 4 失败。`classify` 在三种调用形态下同为 4 项失败，说明失败不是 Node 版本或 `--experimental-transform-types` 开关造成的。
- 研究交接 §11.2 记录其基线用 `node --experimental-transform-types`（Node v24.15.0）；本次主用命令按 `MAINTENANCE.md` 的 DSH Node 形式，二者结果一致。

## 2. 结果总览

主用 Node（DSH 随包 v24.21.0）实测：

| 检查 | 命令 | 退出码 | 通过 | 失败 | 判定 |
|---|---|---|---:|---:|---|
| load | `test\load.test.mjs` | 0 | 24 | 0 | 全绿：24 个模块加载/语法通过 |
| offline | `test\offline.test.mjs` | 1 | 178 | 15 | **不全绿**：15 项失败，见 §4.1 |
| sim | `test\sim.test.mjs` | 1 | 65 | 14 | **不全绿**：14 项失败，见 §4.2 |
| classify | `test\classify.test.mjs` | 1 | 58 | 4 | **不全绿**：4 项失败，见 §4.3 |
| coding-mode-v1.check | `docs\06-研发模式V1\coding-mode-v1.check.mjs` | 0 | 16 | 0 | 全绿：SQLite 设计当前 16 项 |
| coding-prompts-v1.check | `docs\06-研发模式V1\coding-prompts-v1.check.mjs` | 0 | 24 | 0 | 全绿：提示词/资料装配当前 24 项 |

对照 Node（PATH `node` v24.15.0）结果：`load` 24/0 退出 0；`offline` 178/15 退出 1；`sim` 65/14 退出 1；`classify` 58/4 退出 1；两套设计检查同为 16/0 与 24/0、退出 0。

## 3. 设计检查

| 检查 | 首次快照（约 17:53–17:54） | 17:58 最终快照 | 退出码 | 当前文件（SHA-256 前 16 位） |
|---|---|---|---|---|
| SQLite 设计 | 14/14 通过 | **16/16 通过** | 0 | `coding-mode-v1.sql` `B510AEFC9C92CF2E`；`coding-mode-v1.check.mjs` `0A69A5B889964670`（17:58:50 复跑，仍 16/16） |
| 提示词/资料装配 | 23/23 通过 | **24/24 通过** | 0 | `coding-prompts-v1.mjs` `601FC582BDC4AC0A`；`coding-prompts-v1.check.mjs` `2475309476EEF392`；`coding-materials-v1.mjs` `F1334725BE8F775C`；`CODING-PROMPTS-V1.md` `7AB45C03414B08D4` |

**计数说明**：任务描述里的“14 SQL / 23 prompt”是首次快照（约 17:53–17:54）的结果；`task-3` 在 17:54–17:58 并发补齐了“继续/插话/模式状态”等内容（新增 SQL 检查第 14、15 项与提示词检查第 5 项，原最后一项序号后移），最终快照为 **16 SQL / 24 prompt**，与更新后的 `AGENTS.md`、`docs/README.md` 一致。设计侧已收口；本报告以 17:58:50 / 17:59:00 两次复跑（均 16/16、24/24 通过）为当前基线，并保留初始 14/23 记录。若设计文件后续再变动，计数与哈希需重跑更新。

## 4. 既有失败清单

以下失败项均按实测输出逐条保留；括号内为测试输出的失败详情（若有）或断言与当前源码的对照观察。

### 4.1 offline：15 项

命令：`& $env:DSH_NODE_EXECUTABLE test\offline.test.mjs`，退出码 1，178 通过 / 15 失败（共 193 条断言）。

| # | 失败项 | 观察 / 断言对照 |
|---:|---|---|
| 1 | `config defaults` | 断言 `resolveConfig({m2MaxTokens:700,wakeThresholdTokens:300})` 的 `m2MaxTokens === 700`；当前 `m2MaxTokens` 为废弃字段、即使配置也强制为 `0`（`wakeThresholdTokens` 300、`gateTimeoutMs` 60000、`contextTurns` 5 均匹配） |
| 2 | `config invents no M2 reasoning effort` | 断言默认 `m2ReasoningEffort === ''`；当前默认 `'off'` |
| 3 | `rules forbid closing summaries` | 断言 opening 含 `Never end a part with a summary`；当前文本无此句（`summary` 也不出现） |
| 4 | `rules forbid opening recaps` | 断言 opening 含 `Never begin a part by restating`；当前文本无此句（`restating` 不出现） |
| 5 | `chapter section carries tool guidance` | 断言章节段含 `Gather missing evidence with tools`；当前文本无此句（`tools` 不出现） |
| 6 | `explore guidance asks for candidates` | 断言 EXPLORE 段含 `2-3 genuinely different candidate directions`；当前文本无此精确句（`candidate directions` 仍在） |
| 7 | `checkpoint shows the cognitive ledger` | 断言 checkpoint 含 `Hypotheses:` 与 `Arc so far`；当前 checkpoint 用 `Open hypotheses:` 等新文案，两串均不出现（`renderCognition` 自身仍含 `Arc so far`，相关旧用例通过） |
| 8 | `an open question without divergence blocks finalization` | 断言 `needsAlternatives: true` 且无方向/探索时 `blockers` 含 `alternative_coverage`；当前 `convergence.ts` 中 `alternative_coverage` 恒为 `ok: true`（仅作复核线索，不再作为交付阻塞） |
| 9 | `the brief forbids appending` | 断言 `brief.avoid` 含 `instead of editing`；当前 `editorialBrief` 的 `avoid` 无此串 |
| 10 | `initial plan block demands divergence` | 断言 `initialPlanBlock` 含 `genuinely different candidates`；当前无此串 |
| 11 | `the planner is told not to over-plan` | 断言初始规划块含 `Do not over-plan a simple question`；当前无此串 |
| 12 | `the planner must state the global framework` | 断言初始规划块含 `global framework`；当前无此串 |
| 13 | `M2 thinking follows the adapter by default` | 断言默认 `m2ReasoningEffort === ''`；实际 `'off'` |
| 14 | `the switch forces orchestration by default` | 断言 `resolveConfig({}).switchForcesOrchestration === true`；当前默认 `false` |
| 15 | `a switched-on turn is never answered as DIRECT` | 旧源码检查期望含 `activation.mode = 'FULL'` 等；当前 `startTurn` 在开关开启把 `DIRECT` 升级为 `ASSISTED`（并含 `switchForcesOrchestration`、`userSwitch` 等），故断言不成立 |

### 4.2 sim：14 项

命令：`& $env:DSH_NODE_EXECUTABLE test\sim.test.mjs`，退出码 1，65 通过 / 14 失败；运行未中断，执行到 S17 结束。

| # | 失败项（场景） | 输出详情 / 观察 |
|---:|---|---|
| 1 | `S1 continuation carries no instructions` | 断言续写 steer 文本 `<120` 字符且不含 `chapter|strategy|write about|must `；当前 steer 不满足（测试未打印详情） |
| 2 | `S1 planner usage recorded` | 期望 4 次规划调用；实际 **7** 次（`— 7`） |
| 3 | `S2 running chapter survives a mid-chapter rewrite` | 期望只剩 `C1b`(RUNNING) 且共 2 章；实际 `C1`(RUNNING)、`C2`(TENTATIVE)、`C1b`(COMMITTED)、`C2b`(COMMITTED) 共 4 章 |
| 4 | `S2 plan version bumped by the rewrite` | 期望 `planVersion === 3`；实际 **2** |
| 5 | `S10 a forced exploration part was admitted` | 期望 `forcedArc === 1` 且存在 `EXPLORE`(RUNNING) 章；实际仅 `C1`(RUNNING)，未强制派出探索章 |
| 6 | `S12 DIRECT closes without steering` | 断言 `host.steers.length === 0` 不成立（DIRECT 回合仍有 steer） |
| 7 | `S12 DIRECT finishes the turn` | 断言 `status.turn === null` 不成立（DIRECT 回合结束后 turn 未关闭） |
| 8 | `S13 a DIRECT turn hides the section again` | 期望 `directText === ''`；实际为 `[COG-1 · executor]`（`alwaysOn` 的 DIRECT 回合仍带静态执行段） |
| 9 | `S14 the final is held for the editorial pass` | 期望 `status.turn !== null && editorialRan === true`；实际输出 `null`（turn 已关闭，未挂起等待编辑复核） |
| 10 | `S14 a REVIEW part is admitted` | 期望存在 `REVIEW` 策略章；实际 `null`（turn 已关闭） |
| 11 | `S14 the review part is running, not the final` | 同上，无 `REVIEW`(RUNNING) 章 |
| 12 | `S15 the turn is still open after a blocked final` | 期望 `status.turn !== null`；实际已为 `null`（FINAL 未被阻塞） |
| 13 | `S15 the unmet condition is named` | 期望 `verdict.blockers` 含 `alternative_coverage`；实际 `verdict` 为 `null`（turn 已关闭；且当前 `alternative_coverage` 不阻塞） |
| 14 | `S15 a part targeting the condition is admitted` | 期望存在 `EXPLORE` 章；实际 `null`（turn 已关闭） |

### 4.3 classify：4 项

命令：`& $env:DSH_NODE_EXECUTABLE test\classify.test.mjs`，退出码 1，58 通过 / 4 失败。C9 与 C13 各有 2 项失败；C9 的 `turn stays open after the forced chapter`、C13 的前 4 项检查（强制续写章存在、turn 未关闭、已 steer、M2 上下文含 bounded opening）均通过。

| # | 失败项 | 输出详情 / 观察 |
|---:|---|---|
| 1 | `C9 openEnded FINAL without divergence forces one EXPLORE chapter` | 期望找到 `Open the missing alternative` 的 EXPLORE 章；实际章节列表为 `[]` |
| 2 | `C9 forced chapter demands new concrete material` | 期望强制章 steer 含 `not restatements`；因强制章未产生，取到的 steer 为空串 |
| 3 | `C13 continuation chapter delivered` | 期望 `K1` 状态 `COMPLETED`；实际未出现（`K1` 已派出并 steer，但未标记完成） |
| 4 | `C13 whole-turn FINAL is re-asked and accepted after the forced chapter` | 期望 `turn == null && planCalls === 8`；实际 `turn=null`（已接受/关闭）但 `planCalls=7` |

## 5. 既有失败判定与证据对照

1. **与研究交接 §11.2 逐项一致。** [CODING-RESEARCH-HANDOFF-2026-12-24.md §11.2](CODING-RESEARCH-HANDOFF-2026-12-24.md#112-插件原有检查基线)（Node.js v24.15.0，`node --experimental-transform-types`）记录：`load` 24 项通过；`offline` 15 项断言失败；`classify` 4 项断言失败，涉及 C9、C13；`sim` 运行结束、14 项检查失败。本次实测的数量、套件与失败项名称与此完全吻合（offline 15、classify 4（C9/C13）、sim 14、load 24）。因此这 **33 项失败判定为当前基线既有失败**，不是本次 G0 基线执行新引入的失败。
2. **不是 Node/环境差异。** DSH 随包 Node v24.21.0 与 PATH node v24.15.0（含/不含 `--experimental-transform-types`）得到完全相同的计数与失败项；所有命令均实际执行到结束并给出退出码，没有因环境失败的套件。
3. **失败性质分两类，但均未逐项签字确认。**
   - **断言/文案与当前源码漂移（较明确）**：offline 的 `m2MaxTokens` 废弃字段、`m2ReasoningEffort` 默认 `'off'`、`switchForcesOrchestration` 默认 `false`、`DIRECT` 升级为 `ASSISTED` 而非 `FULL`、`alternative_coverage` 不再阻塞、9 项提示词旧文案断言；sim 的 S14（编辑复核不再挂起 FINAL）、S15（`alternative_coverage` 不阻塞）、S13（DIRECT 仍带执行段）与部分 S1/S2/S10/S12 行为；classify C9（强制探索章不再出现）与 C13 的 `planCalls=7`。
   - **需负责人确认是设计变更还是回归的项**：`S1 continuation carries no instructions`、`S1 planner usage recorded`（7 vs 4）、`S2 running chapter survives a mid-chapter rewrite`（4 章 vs 2 章）、`S2 plan version bumped`（2 vs 3）、`S12 DIRECT closes without steering` / `DIRECT finishes the turn`、`C13 continuation chapter delivered`。这些项与当前实现的行为不一致，但本基线只记录现象，不判定其是否为预期变更，也不据此提出修复。
4. **不要与 `CHANGELOG.md` 的计数直接对比。** `CHANGELOG.md` v3.33 记录 `offline` 328 通过/2 失败、`sim` 80 通过/6 失败等，与当前本地 `test/` 快照（`test/offline.test.mjs` 共 193 条断言、文件修改时间 2026-12-03；`sim` 2026-12-07；`classify` 2026-12-10）不一致。`test/` 被 `.gitignore` 忽略，不随仓库发布，当前快照很可能是较早版本；与研究交接 §11.2 匹配的才是本工作区基线。按 `AGENTS.md`，后续应把本清单作为逐条对比基线，不得写成全绿，也不得靠删用例、放宽阈值制造通过。
5. **本基线未改任何产品代码、测试或设计文件**；`docs/06-研发模式V1` 的 16/24 计数变化来自 `task-3` 的并发编辑，不是本执行者改动。

## 6. 未解决项、边界与阻塞

- **未验证**：真实模型/宿主/浏览器行为、研发模式 V1 运行时接入、失败项的真实业务影响；本报告只做确定性测试与离线检查。
- **设计侧已收口**：`task-3` 已确认 SQL 16 项、提示词 24 项通过；17:59:00 复跑仍为 16/16、24/24、退出 0，文件哈希与第 3 节一致。后续若再改设计/SQL/检查，需重跑并更新第 3 节与哈希。
- **逐项根因未确认**：§5.3 第二类失败项（S1/S2/S12 部分、C13）未逐项归因；在把它们当作“预期行为”之前，建议由对应负责人确认，避免把真实回归并入既有失败。
- **测试快照版本风险**：`test/` 是本地忽略目录，缺少 Git 可追溯版本；当前 `CHANGELOG.md` 与本地测试计数不一致。本报告记录了四个测试文件的 SHA-256 前 16 位以供比对：`load` `FFF136FD55B3DA4F`、`offline` `8DE2B94164F7456F`、`sim` `845D13C2952BF7D3`、`classify` `B716697F9CB842C5`。
- **未做文档导航更新**：按本任务写范围（仅本报告），未改 `docs/README.md` 或 `AGENTS.md`。`docs/README.md` 已更新两套检查的 16/24 计数，但尚未把本报告登记进 `06-研发模式V1` 清单与快速入口；该登记需由有写权限的 `task-3`/lead 补上。
- **环境阻塞**：无。全部六条命令均成功启动并结束（测试失败为断言失败，非环境错误）。

## 7. 复现命令

```powershell
# 仓库根：D:\deepseek harness\插件\cog-1
$env:ELECTRON_RUN_AS_NODE="1"

# 四套既有测试（DSH 随包 Node v24.21.0）
& $env:DSH_NODE_EXECUTABLE test\load.test.mjs      # 期望：24 通过 / 0 失败，exit 0
& $env:DSH_NODE_EXECUTABLE test\offline.test.mjs   # 当前基线：178 通过 / 15 失败，exit 1
& $env:DSH_NODE_EXECUTABLE test\sim.test.mjs       # 当前基线：65 通过 / 14 失败，exit 1
& $env:DSH_NODE_EXECUTABLE test\classify.test.mjs  # 当前基线：58 通过 / 4 失败，exit 1

# 两套设计检查（当前 16 / 24 项）
& $env:DSH_NODE_EXECUTABLE docs\06-研发模式V1\coding-mode-v1.check.mjs
& $env:DSH_NODE_EXECUTABLE docs\06-研发模式V1\coding-prompts-v1.check.mjs

# 等价对照（PATH node v24.15.0；结果与上面一致）
node test\load.test.mjs
node test\offline.test.mjs
node test\sim.test.mjs
node test\classify.test.mjs
node docs\06-研发模式V1\coding-mode-v1.check.mjs
node docs\06-研发模式V1\coding-prompts-v1.check.mjs
```

在本机 PowerShell 中捕获输出时，用 `... 2>&1 | Tee-Object -Variable out | Out-Null` 再检查 `$LASTEXITCODE` 与 `$out`；直接 `$out = & $env:DSH_NODE_EXECUTABLE ...` 可能拿到空输出。

---

**相关文档**：[研究交接 §11.2 插件原有检查基线](CODING-RESEARCH-HANDOFF-2026-12-24.md#112-插件原有检查基线)、[研发模式 V1 技术设计](CODING-MODE-V1.md)、[需求复核](CODING-REVIEW-V1.md)、[MAINTENANCE 测试节](../02-运行与配置/MAINTENANCE.md#7-测试与验证)、[`AGENTS.md`](../../AGENTS.md)。
