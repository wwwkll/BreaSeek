# BreaSeek 文档导航

> **唯一入口。** 研发文档自 2026-12-24 起随仓库提交（`.gitignore` 不再忽略 `docs/`），仓库根目录的 `AGENTS.md` 同样纳入版本控制；`test/`、`traces/`、`exports/`、`_tmp_m2/`、`_logs/` 等本地材料仍被忽略。
>
> 本页列出 `docs/` 的目录结构、每份文档的用途与状态，以及新增文档时要遵守的约定。移动或新增文档后先改这里。

**目录**

- [目录结构](#目录结构)
- [分类说明](#分类说明)
- [各文档](#各文档)
- [研发模式 V1 快速入口](#研发模式-v1-快速入口)
- [维护约定](#维护约定)

## 目录结构

```text
docs/
├── README.md                                 本文档导航
├── 01-架构与设计/
│   ├── ARCHITECTURE.md                       架构、组件职责、状态机、API 能力矩阵
│   └── DETAIL.md                             产品简明说明：做什么、怎么用、限制
├── 02-运行与配置/
│   ├── CONFIG.md                             配置项与默认值
│   └── MAINTENANCE.md                        维护手册：改哪里、怎么验、不能碰的不变量
├── 03-验收与测试/
│   ├── ACCEPTANCE-V2.md                      统一验收报告（较新，含证据边界）
│   ├── ACCEPTANCE-v01.md                     历史验收报告（v01 基线）
│   ├── CONFORMANCE.md                        对照文档自查表
│   ├── TEST-REPORT.md                        历史测试基线（冻结于 v01）
│   └── DIAGNOSIS-V2.md                       V2.0 前置诊断：M2 为什么控制不了 M1
└── 06-研发模式V1/
    ├── CODING-MODE-V1.md                     研发模式 V1 方案定稿与技术设计
    ├── CODING-PROMPTS-V1.md                  M1、M2 分阶段提示词库
    ├── CODING-CONTEXT-V1.md                  M2 上下文、思考策略与调用约定
    ├── CODING-MATERIALS-V1.md                M2 按范围读资料的补充需求
    ├── CODING-REVIEW-V1.md                   需求复核与 DSH 复用清单
    ├── CODING-RESEARCH-HANDOFF-2026-12-24.md 完整研究与实验交接记录
    ├── CODING-BASELINE-V1.md                 G0 基线测试、既有失败与复现命令
    ├── CODING-PROBES-V1.md                   G0 宿主 API 探针：命令、续写、事件、存储、SQLite
    ├── CODING-ACCEPTANCE-V1.md               G7 验收状态、真实宿主清单、未实现与风险（当前未执行）
    ├── CODING-DELIVERY-SUMMARY-2026-12-24.md 交付总结：已实现、真实证据、未完成与下一步
    ├── coding-mode-v1.sql                    研发模式 V1 的 SQLite 设计
    ├── coding-mode-v1.check.mjs              数据库设计离线检查（16 项）
    ├── coding-prompts-v1.mjs                 提示词装配设计样例
    ├── coding-prompts-v1.check.mjs           提示词/资料装配离线检查（24 项）
    └── coding-materials-v1.mjs               需求材料读取的设计样例
```

`04-迭代记录/` 与 `05-迭代总结/` 是 `CHANGELOG.md` 约定的历史目录（04 只增不改，05 存放当前有效结论），当前工作区没有对应文件；恢复时按原编号放回，并更新本页和 `CHANGELOG.md`。

## 分类说明

| 分类 | 放什么 | 判断标准 |
|---|---|---|
| `01-架构与设计` | 插件如何运行、模块如何分工、对外形态 | 讲“现在是什么、为什么这样设计” |
| `02-运行与配置` | 配置字段、运维手册、测试命令、不可破坏的不变量 | 改代码或排查问题时先查这里 |
| `03-验收与测试` | 验收报告、一致性自查、诊断、测试基线 | 需要证明“做到了什么程度、证据边界在哪” |
| `04-迭代记录` | 逐轮迭代报告、事故复盘、回归对照 | 只增不改；新结论写新文件 |
| `05-迭代总结` | 当前有效结论、已废弃结论、限制 | 结论变化时更新 |
| `06-研发模式V1` | 研发模式的设计、提示词、上下文、资料读取、复核、研究交接、验收清单及离线样例 | 设计定稿；G0–G6 部分实现（假宿主验证），G7 未验收 |

## 各文档

| 文档 | 用途 | 状态 |
|---|---|---|
| [01-架构与设计/ARCHITECTURE.md](01-架构与设计/ARCHITECTURE.md) | 运行时架构、组件职责、状态机、M1/M2 上下文隔离、Prompt Cache、呈现层取舍 | 现行 |
| [01-架构与设计/DETAIL.md](01-架构与设计/DETAIL.md) | 产品概览：它做什么、怎么用、什么时候不该开、限制 | 现行 |
| [02-运行与配置/CONFIG.md](02-运行与配置/CONFIG.md) | `cordis.patch.yml` 中的开关、M1/M2 模型、上下文与调度配置 | 现行 |
| [02-运行与配置/MAINTENANCE.md](02-运行与配置/MAINTENANCE.md) | 检修入口、回合生命周期、换工作流步骤、不变量、故障定位、测试命令 | 现行 |
| [03-验收与测试/ACCEPTANCE-V2.md](03-验收与测试/ACCEPTANCE-V2.md) | 六阶段执行顺序、PART 对照、Planning Effectiveness、CART 验收、自动化证据 | 较新，含未验证项 |
| [03-验收与测试/ACCEPTANCE-v01.md](03-验收与测试/ACCEPTANCE-v01.md) | v01 功能验收 AC-01–AC-24、性能记录、根因与修复优先级 | 历史基线 |
| [03-验收与测试/CONFORMANCE.md](03-验收与测试/CONFORMANCE.md) | 主规格 §0–§18 与运行时修正的逐项对照自查 | 现行（对照用） |
| [03-验收与测试/TEST-REPORT.md](03-验收与测试/TEST-REPORT.md) | v01 三层测试数量与历史基线 | 冻结历史 |
| [03-验收与测试/DIAGNOSIS-V2.md](03-验收与测试/DIAGNOSIS-V2.md) | V2.0 前置诊断：控制面缺失、M2 失明、质量问题来源、升级路径 | 历史诊断 |
| [06-研发模式V1/CODING-MODE-V1.md](06-研发模式V1/CODING-MODE-V1.md) | 研发模式 V1 方案定稿与技术设计：边界、项目识别、流程、协议、并发、开发顺序、验收 | 设计定稿；G0–G6 核心已实现；CLI headless 真实模型下编码/材料任务、G5 归档与跨会话复用已见证据；v3.44 修复 review finish 被 remaining 否决，G7 未通过（桌面验收未完成） |
| [06-研发模式V1/CODING-PROMPTS-V1.md](06-研发模式V1/CODING-PROMPTS-V1.md) | 33 段 M1/M2 分阶段提示词原文与事件组合表（16 个 M1 + 17 个 M2） | 设计样本；运行时副本已逐字对齐 |
| [06-研发模式V1/CODING-CONTEXT-V1.md](06-研发模式V1/CODING-CONTEXT-V1.md) | M2 上下文维护、思考策略、时间预算、恢复与降级 | 设计定稿 |
| [06-研发模式V1/CODING-MATERIALS-V1.md](06-研发模式V1/CODING-MATERIALS-V1.md) | M2 可读范围（知识/附件/链接/文件/目录）、补读协议、失败降级 | 设计定稿；v3.38 仅显式文件部分接入 |
| [06-研发模式V1/CODING-REVIEW-V1.md](06-研发模式V1/CODING-REVIEW-V1.md) | 需求复核、DSH 能力复用依据、12 项缺口补充要求、接入验证边界 | 复核基准 |
| [06-研发模式V1/CODING-RESEARCH-HANDOFF-2026-12-24.md](06-研发模式V1/CODING-RESEARCH-HANDOFF-2026-12-24.md) | 研究过程、实验数据、已确认结论与交接信息 | 只读参考 |
| [06-研发模式V1/CODING-BASELINE-V1.md](06-研发模式V1/CODING-BASELINE-V1.md) | G0 基线：四套测试与两套设计检查的实测结果、33 项既有失败及复现命令 | 冻结基线（2026-12-24，非全绿） |
| [06-研发模式V1/CODING-PROBES-V1.md](06-研发模式V1/CODING-PROBES-V1.md) | G0 宿主 API 探针：命令与 followup、steer/取消、systemPrompt、工具事件配对、存储升版、node:sqlite、客户端回读 | 实测报告，含未验证项 |
| [06-研发模式V1/CODING-ACCEPTANCE-V1.md](06-研发模式V1/CODING-ACCEPTANCE-V1.md) | G7 验收状态、已有确定性证据、真实宿主验收清单、未实现与风险 | G7 未通过；含 v3.40–v3.44 CLI headless 探针、G5 记录与 v3.44 review finish 修复记录 |
| [06-研发模式V1/CODING-DELIVERY-SUMMARY-2026-12-24.md](06-研发模式V1/CODING-DELIVERY-SUMMARY-2026-12-24.md) | 交付总结：已实现范围、关键修复、真实宿主证据、未完成与复现验证 | 当前有效总结（v3.45，含 G7 未通过边界） |
| [06-研发模式V1/coding-mode-v1.sql](06-研发模式V1/coding-mode-v1.sql) | 数据表、关联、版本控制、知识有效性查询 | 设计样本 |
| [06-研发模式V1/coding-mode-v1.check.mjs](06-研发模式V1/coding-mode-v1.check.mjs) | SQLite 设计检查（16 项） | 可重复执行 |
| [06-研发模式V1/coding-prompts-v1.mjs](06-研发模式V1/coding-prompts-v1.mjs) | 提示词装配与回复校验样例 | 可重复执行 |
| [06-研发模式V1/coding-prompts-v1.check.mjs](06-研发模式V1/coding-prompts-v1.check.mjs) | 提示词/资料装配检查（24 项） | 可重复执行 |
| [06-研发模式V1/coding-materials-v1.mjs](06-研发模式V1/coding-materials-v1.mjs) | 资料窗口与补读协议样例 | 可重复执行 |

## 研发模式 V1 快速入口

```bash
# 在仓库根目录执行
node docs/06-研发模式V1/coding-mode-v1.check.mjs      # 16 项：SQLite 设计
node docs/06-研发模式V1/coding-prompts-v1.check.mjs   # 24 项：提示词与资料装配
```

两套检查只用合成数据与内存数据库，不启动 DSH、不调用真实模型；真实宿主能力和提速效果仍需实测。

阅读顺序：`CODING-MODE-V1.md` → `CODING-REVIEW-V1.md` → `CODING-PROMPTS-V1.md` → `CODING-CONTEXT-V1.md` → `CODING-MATERIALS-V1.md`；基线结果与既有失败见 `CODING-BASELINE-V1.md`，宿主能力与未验证项见 `CODING-PROBES-V1.md`，当前验收状态与 G7 清单见 `CODING-ACCEPTANCE-V1.md`；快速了解已交付内容、真实证据与未完成项看 `CODING-DELIVERY-SUMMARY-2026-12-24.md`；需要研究证据时回看 `CODING-RESEARCH-HANDOFF-2026-12-24.md`。

## 维护约定

1. **先选分类再命名。** 新文档放入最合适的编号目录；Markdown 文件名沿用“大写主题 + 版本”，与它配套的 SQL/脚本用同名小写（如 `coding-mode-v1.sql`、`coding-mode-v1.check.mjs`）。
2. **每篇文档顶部有目录。** 目录由 H2/H3 生成，新增或修改章节后同步；标题不要随意改名，以免已有锚点失效。
3. **链接写相对路径。** 同目录文档互相链接用文件名；跨分类引用和命令写 `docs/<分类>/<文件名>`（命令以仓库根为基准）。
4. **改完文档更新本页。** 新增、移动、重命名文档，或改动某文档的用途/状态时，同步更新上面的结构树和文档表，并搜索受影响的路径引用（正文、代码注释、`CHANGELOG.md`）。
5. **写清证据边界。** 验收与迭代文档说明实测了什么、只做了确定性测试什么、还有什么未验证；冻结的历史报告不改写结论，新结论另写文档。
6. **不要编造数据。** 检查项数量、测试结果以实际运行输出为准。
