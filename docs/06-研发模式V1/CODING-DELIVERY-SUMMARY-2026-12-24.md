# 研发模式 V1 交付总结（2026-12-24）

> 本文汇总 BreaSeek COG-1「研发模式 V1」截至 v3.45 的实际交付、真实宿主证据、尚未解决的问题和验证方式。设计与细则仍以 [CODING-MODE-V1.md](CODING-MODE-V1.md) 为准，逐项验收记录见 [CODING-ACCEPTANCE-V1.md](CODING-ACCEPTANCE-V1.md)。**G7 桌面验收尚未整体通过，本文不把局部实测写成全量验收。**

**目录**

- [结论](#结论)
- [已实现范围](#已实现范围)
- [关键问题与修复](#关键问题与修复)
- [真实宿主证据](#真实宿主证据)
- [确定性测试与基线](#确定性测试与基线)
- [未完成与已知风险](#未完成与已知风险)
- [如何复现验证](#如何复现验证)
- [证据边界](#证据边界)

## 结论

- 开发模式主链路已经可用：**三档模式 → M2 start → M1 执行/只读调查 → 证据采集 → M2 review → 落库/指标**；桌面真实宿主已多次跑通 `review finish + task done`。
- 知识归档与跨会话复用已在真实 CLI headless 宿主跑通；桌面常驻下的知识归档尚未验收。
- v3.44 修复了「start 的 `remaining` 非空导致 review `finish` 被程序否决」的核心缺陷，并已在桌面真实任务 `t-9cd098ea` 复测通过（`remaining` 非空、`review:true`、`fallbacks:0`）。
- **当前最影响体验的问题**：review 截止只有 3 秒，真实模型延迟约 1.2–3.0 秒，已实测一次超时导致 fallback（`t-5f1f7c6f`，3006ms）。这是下一步应优先处理的可靠性问题。
- G6 资料只支持显式文件；附件、目录、URL 未做；桌面 UI 的 Continue/重启/插话/提醒/知识归档/真实流事件仍未完整验收。

## 已实现范围

| 模块 | 实现位置 | 状态 |
|---|---|---|
| 三档模式（关闭/研究/开发）、`/cog1` 命令、研发提示词章节 | `src/plugin.ts`、`src/switch.ts`、`src/dev/prompts.ts` | 已实现；桌面已实际切换 dev |
| 阶段循环：start → M1 → review → next/revise/finish/needs_user/fallback | `src/dev/controller.ts` | 已实现；桌面多次跑通 |
| Continue 恢复、用户插话/代次/`target`、重启对账 | `src/dev/controller.ts` | 假宿主测试覆盖；桌面未完整验收 |
| 项目/工作区身份、越界与写冲突 | `src/dev/scope.ts`、`src/dev/observations.ts` | 假宿主测试覆盖 |
| SQLite 状态（任务/阶段/证据/知识/锁） | `src/dev/store.ts`、`src/dev/schema.ts` | 桌面真实 `~/.dsh/storages/cog1-dev.sqlite` 已写入 |
| 知识归档、证据校验、隔离、导出、跨会话共享 | `src/dev/knowledge.ts` | 假宿主 + CLI headless 真实归档/复用；桌面归档未验收 |
| 提醒与指标 | `src/dev/advice.ts`、`src/dev/metrics.ts` | 指标在桌面真实落盘；提醒未在桌面实测 |
| 显式文件资料（反引号/`@path`）与补读、核心 `read` 代读 | `src/dev/materials.ts`、`material-runtime.ts`、`material-host.ts` | CLI headless 真实材料任务通过；桌面未验收 |
| 提示词与协议校验 | `src/dev/prompt-text.ts`、`src/dev/prompts.ts` | 设计检查 24/24；运行时副本与设计一致 |
| 附件、目录、URL、知识目录 | — | **未实现** |

## 关键问题与修复

1. **M2 消息 content 字符串导致 TRANSPORT**
   - 根因：编码模式把 `content` 传成字符串，provider 适配器按 `ContentBlock[]` 序列化失败，被包装成 `TRANSPORT`。
   - 修复：`src/planner.ts` 在调用前把字符串规范化为 `[{type:'text',text}]`；块数组原样保留，并新增 `dev-planner` 测试。

2. **headless 无 `agent/assistant-stream`**
   - 修复：`DevController` 监听 `session/event` 的 `assistant/message` 作为交付正文兜底；流式文本优先。

3. **材料代读在核心 `ctx.tools` 上失败**
   - 根因：无 batch facade 时 `ctx.tools.execute` 是单次调用，不是 `{calls:[...]}` 批次。
   - 修复：`material-host.ts` 按 `tools.resolve` 是否存在选择 batch 或核心单次 `execute`；按 `file_path` + `meta.lines/totalLines` 分页，仍截断则标记未完成并保留缺口。

4. **纯材料派工工作区为空 / 材料号不能进证据引用**
   - 修复：程序绑定当前工作区；review/start 的 `evidenceIds` 允许引用 `D*/B*` 材料号。

5. **review `finish` 被 start 的 `remaining` 静态否决（已修复，桌面已复测）**
   - 旧逻辑：`controller.ts` 把 `assignment.remaining` 作为 `allow.actionable`，`checkReply` 要求 `finish` 时 `actionable.length === 0`。只要 start 写了非空 `remaining`，review 返回 `finish` 就必被判无效，随后 fallback 又覆盖 stage report，表现为「M2 写了但没写进来」。
   - 实测 `t-124c501e`：`start ok=true 1741ms`、`review ok=true 1950ms`、`fallbacks=1`、最终 `accepted {text, fallback:true}`；M1 回答到 fallback 约 1.99s，排除超时。
   - v3.44 修复（提交 `24ad517`）：`finish` 只要求 `delivered=true`；`remaining` 仅作计划提示。补充 `dev-controller` 回归和 `dev-prompts` 校验断言，并同步设计样例。
   - 复测 `t-9cd098ea`：start `remaining` 非空（两项），回答后 review 返回 `finish` 被接受，`fallbacks=0`、任务 `done`。

6. **review 3 秒超时（未修复，下一步优先）**
   - `M2_DEADLINE_MS.review = 3000`、`start = 4000` 写死在 `src/dev/prompts.ts`；`maxReviewMs` 未暴露到插件配置。
   - 实测 `t-5f1f7c6f`：`review ok=false 3006ms reason="timeout: no planner reply within 3000ms"`，`fallbacks=1`；`t-d72afd1f` 的 review 也用了 2977ms，已贴线。真实 DeepSeek 延迟在成功任务中 review 约 1.2–3.0 秒、start 约 1.6–3.3 秒。
   - 建议：把 review 截止提高到 8–10 秒（start 相应放宽），或做成配置项并允许用户调整；不建议简单重试（延迟翻倍）。

## 真实宿主证据

### 桌面真实宿主（`~/.dsh`，v3.44 重载后）

| 任务 | 输入/目标 | remaining | 结果 | M2 调用 |
|---|---|---|---|---|
| `t-02c4df3e` | “m2没启动啊？我开了开发模式” | `[]` | `done`；`investigate:accepted`；review `finish` | start 2263ms、review 1753ms |
| `t-add32ee8`（session-11411） | “1” | `[]` | `done`；`investigate:accepted`；review `finish` | start 1888ms、review 1192ms；总 65.4s（M1 调查较久） |
| `t-c43c7d92` | “现在呢成功了么…” | `[]` | `done`；`verify:accepted`；review `finish` | start 2166ms、review 1930ms |
| `t-d72afd1f` | “先排查 review 为什么会被 remaining 否决…” | `[]` | `done`；`investigate:accepted`；review `finish` | start 1627ms、review 2977ms |
| `t-124c501e` | “好几轮了…review 就没启动” | 非空 | `done` 但 **fallback**；review 未落盘 | start 1741ms、review ok 1950ms、`fallbacks=1` |
| `t-9cd098ea` | “你都帮我弄好…在那个对话里发消息” | 非空 | `done`；review `finish` 被接受 | start 3258ms、review 1941ms、`fallbacks=0` |
| `t-5f1f7c6f` | “验证” | `[]` | `done` 但 **fallback**（超时） | start 2138ms、review 失败 3006ms、`fallbacks=1` |
| `t-7b7072db` | “你有的啊 自己找” | `[]` | `cancelled`（用户切换/停止）；无 review | — |

结论：桌面真实宿主已完成 **M2 start/review、M1 执行、证据、任务 done、指标落盘**；v3.44 的 `remaining` 修复已由 `t-9cd098ea` 在桌面复测通过。桌面 UI 的 Continue、重建会话、插话、提醒、知识归档与真实流事件仍未系统验收。

### CLI headless 真实模型（临时 `DSH_HOME`，非桌面）

- 只读核实任务：`task=done`、`verify:accepted`、review `finish`。
- 显式文件材料任务：`hello.txt` 经 `read` 代读为 D1/B1，报告引用 D1；材料代读未计入 M1 证据。
- 实现任务：证据 `test/change/test`、`observed_file`/`file_state`、`metrics/<tid>.json` 落盘；总 5.4s。
- 知识归档：进程存活 12s 时发布 1 条 `knowledge` 并关联 2 条证据；第二会话 M2 `shared` 实际收到该知识（跨会话复用）。
- 已知限制：headless 一次性进程在复核结束后立即退出会截断后台归档（首个任务 `knowledge=0`）。

## 确定性测试与基线

- `test/dev-*` 共 **150 项通过**（store 11、scope 42、observations 24、prompts 5、controller 24、knowledge 16、advice 7、material-runtime 13、plugin-apply 6、planner 2）；`load` 通过。
- 设计检查：`coding-mode-v1.check.mjs` **16/16**；`coding-prompts-v1.check.mjs` **24/24**。
- 既有基线未修复：`offline` 15、`sim` 14、`classify` 4 项失败，与 [CODING-BASELINE-V1.md](CODING-BASELINE-V1.md) 一致，不是本轮引入。
- `test/`、`traces/` 等仍被 `.gitignore` 忽略，不在仓库内；干净克隆需另取测试材料。

## 未完成与已知风险

1. **review 超时**：3 秒上限偏紧，已实测超时 fallback；需放宽或配置化。
2. **复核失败可观测性**：review `ok=true` 只代表 provider 取回文本；JSON 解析失败或形状无效仍走 fallback，被拒原文与失败原因未落盘，stage report 随后被 fallback 覆盖。
3. **G7 桌面项**：模式切换 UI、Continue 按钮与中断恢复、重启恢复、真实 `agent/assistant-stream`、`steer`/`followup` 时序、真实插话、提醒、知识归档/失效/隔离/撤回、真实提速未验收。
4. **G6 资料**：附件、目录、URL、知识目录未实现；仅支持用户消息反引号/`@path` 的显式工作区文件。
5. **归档时机**：后台归档不阻塞交付；一次性进程退出会丢失；桌面常驻是否足够完成未验收。
6. **研究模式 recovery**：材料代读已兼容无 batch facade；`src/research.ts` 的 `recoverResearch` 仍按 batch `calls` 调用 `tools.execute`，真实宿主可用性未验证。
7. **跨会话发消息未完成**：`send_message` 对普通会话 `session-11411aee…` 报 `no supported continuation state and cannot be resumed`；本机桌面自带 CLI 的 headless `--session-id` 可恢复普通会话，但本轮未使用（用户已停止该方向）。因此「在另一个对话发消息」的需求未交付。
8. **误删恢复**：此前事故中 `.cache` / `.codex` 的部分内容未恢复。

## 如何复现验证

```bash
# 在 cog-1 仓库根目录执行
node test/load.test.mjs
node test/dev-controller.test.mjs      # 24 项，含 remaining 非空 finish
node test/dev-prompts.test.mjs
node docs/06-研发模式V1/coding-mode-v1.check.mjs
node docs/06-研发模式V1/coding-prompts-v1.check.mjs
node test/offline.test.mjs             # 既有 15 失败
node test/sim.test.mjs                 # 既有 14 失败
node test/classify.test.mjs            # 既有 4 失败
```

桌面任务核对（只读）：

```powershell
@'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
const dir = process.env.USERPROFILE + '\\.dsh\\storages'
const db = new DatabaseSync(dir + '\\cog1-dev.sqlite', { readOnly: true })
const t = db.prepare('select tid,state,plan_rev from task order by rowid desc limit 1').get()
const st = db.prepare('select kind,state from stage where tid=?').all(t.tid)
console.log('task', t.state, 'plan_rev', t.plan_rev, 'stages', st.map(s => s.kind + ':' + s.state).join(','))
const m = readdirSync(dir + '\\metrics').filter(f => f.startsWith(t.tid)).map(f => JSON.parse(readFileSync(dir + '\\metrics\\' + f, 'utf8')))[0]
if (m) console.log('metrics', m.status, 'm2', m.m2.calls.map(c => c.op + ':' + c.ok + ':' + c.durationMs + 'ms').join(', '), 'fallbacks', m.m2.fallbacks)
db.close()
'@ | node --input-type=module -
```

## 证据边界

- 桌面实测由运行中的 DSH 桌面宿主 + 真实 DeepSeek 模型产生，环境为 `~/.dsh`，test hook 不再参与桌面任务；任务数据来自 `~/.dsh/storages/cog1-dev.sqlite` 与 `~/.dsh/storages/metrics/`。轨迹文件与测试材料未提交。
- CLI 实测使用临时 `DSH_HOME`、临时合成工作区与真实模型；临时目录已删除。
- 确定性测试只证明控制流、状态机和边界行为，不证明真实模型判断质量、真实提速或桌面 UI 行为。
- 本文中的耗时、token、任务状态均来自实际落盘的 metrics / SQLite / 会话日志，未估算或补造。
