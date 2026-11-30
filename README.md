# BreaSeek

**一个模型负责写，另一个模型负责规划。**

BreaSeek 是 DeepSeek Harness 的插件。打开输入框下方的 BreaSeek 开关，然后像平常一样发消息；系统会判断这次任务的复杂程度，自动选择直接回答、轻量规划或完整多章节编排。你不需要自己选模式。

> 当前版本 v3.29 · 许可证 [PolyForm Noncommercial 1.0.0](./LICENSE)（源码公开，禁止商业使用）

---

## 它解决什么问题

普通对话里，模型一边想结构一边写正文。短回答没问题，但长回答很容易出现：

- 前半段铺得太开，后面收不回来；
- 章节之间重复，或者漏掉该讲的部分；
- 查了资料，却没有真正用上；
- 写到一半才发现方向不对，但已经写了很多。

BreaSeek 的做法是把“写”和“规划”拆给两个模型，但仍然让它们完成同一次回答。

| 角色 | 是谁 | 负责什么 |
|---|---|---|
| **M1 执行模型** | 当前会话使用的模型，走 Harness 原生 Agent Loop | 真正写出用户看到的回答；调用工具、读取文件、拿到搜索原文 |
| **M2 规划模型** | 插件独立调用的第二个模型 | 观察任务目标和 M1 已经写出的内容，决定下一章写什么、是否需要调整、什么时候结束 |

M2 **不写正文**，也不另开一个聊天窗口。用户看到的始终是 M1 在同一条回答里逐章写出的内容。

## 怎么用

1. **安装并启用 BreaSeek**（安装方式见下文）。
2. 在输入框下方打开 **BreaSeek** 开关。
3. 直接发消息，不需要选择模式，也不需要额外指令。
4. 系统会自动判断复杂度：
   - 简单问题**直接回答**，不增加规划步骤；
   - 中等复杂度的任务走**轻量规划**，不会大动干戈；
   - 任务复杂时进入**完整编排**，分成多个章节推进，并在章节之间动态调整计划；
   - 不想让插件介入时，关闭开关，回到单模型直接回答。
5. 回答过程中可以正常使用 Harness 的工具、文件和搜索；这些仍由 M1 执行。

> 打开开关不等于每个问题都会规划：简单问题仍由单模型直接回答，这是刻意的设计。如果希望开关覆盖的每个问题都至少经过轻量规划，把配置里的 `switchForcesOrchestration` 设为 `true`（默认 `false`）。

## 工作原理

核心原则只有一句：**M1 先写，M2 在旁边规划，章节边界处由 M2 决定下一步。**

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant H as Harness + BreaSeek
    participant M1 as M1 执行模型
    participant M2 as M2 规划模型

    U->>H: 打开 BreaSeek，发送消息
    H->>H: 评估任务复杂度

    alt 不需要编排
        H->>M1: 直接回答
        M1-->>U: 流式输出完整回答
    else 需要编排
        H->>M1: 先写开篇
        H->>M2: 并行生成章节计划
        M1-->>U: 流式输出开篇

        loop 每个章节边界
            M1->>H: 当前章节写完
            H->>M2: 目标 + 计划 + 最近正文 + 执行状态
            M2-->>H: 继续 / 调整计划 / 收口
            H->>M1: 下一章的任务说明
        end

        H->>M1: 最终收口
        M1-->>U: 完整回答
    end
```

一次编排大致经历这几个阶段：

1. **判断复杂度**：任务进入时，系统先判断它需要的是直接回答、轻量规划，还是完整多章节编排。
2. **M1 先写开篇**：不让用户等规划器，M1 立即开始输出第一段。
3. **M2 并行规划**：M2 同时生成后续章节计划，不阻塞 M1 的首字输出。
4. **章节边界决策**：M1 每写完一章，M2 看到目标、当前计划、M1 最近写出的文字和执行状态，然后决定继续、重写计划或收口。
5. **最终检查**：M2 认为任务完成时才允许结束；如果判断证据不足或还有关键部分没写，会拒绝收口并继续推进。

### 搜索时谁看什么

编排模式下，搜索也做了职责分离：

- **M2 提出搜索需求**：决定这次回答还缺什么信息；
- **程序通过 M1 的公开工具路径执行搜索**：不另建一套工具系统；
- **M1 拿到搜索原文**：URL、标题、摘要、正文都进入 M1，供写作使用；
- **M2 只看状态**：是否发起、是否执行、拿到了多少结果、来源数量、是否交付给 M1，不直接读原始网页。

这样规划器不会被大量原文淹没，执行模型又不会丢失证据。

## 三种执行方式

| 方式 | 什么时候使用 | 用户看到什么 |
|---|---|---|
| **DIRECT** | 问题足够简单，或关闭了 BreaSeek 开关 | 单模型直接回答，不启动规划器 |
| **ASSISTED** | 中等复杂度；打开开关但不需要完整编排 | 轻量规划介入，通常按较少的步骤推进 |
| **FULL** | 长回答、研究、比较、多部分交付 | 完整章节计划，按章节推进，并在边界处动态调整 |

系统会自动选择；用户不需要手动切换。

## 主要能力

- **首字不等规划**：M1 先写开篇，M2 并行工作，不会因为规划拖慢开头。
- **长回答按章节推进**：每次只写一个边界清晰的章节，避免一口气写散。
- **中途可改计划**：M1 写出新内容后，M2 可以重排后续章节，而不是死守最初的大纲。
- **搜索与写作分离**：原始资料留给 M1，M2 只看状态和数量，减少规划器被噪声干扰。
- **完成度检查**：搜索成功不等于任务完成；M2 会区分“查到了”“用上了”“写完了”。
- **原生工具不另起炉灶**：文件、代码、网页读取仍然走 Harness 自己的工具路径。
- **图表能力**：内置 `draw_chart`（数据图、地图、流程图、架构图、状态机、时序图等）和 `svg_figure`（自由示意图）。模型生成图片后可以直接看到图，再通过 `publish_chart()` 发布到回答所在位置。

## 安装

### 方式一：在 DSH 插件管理器里从 GitHub 安装

1. 打开 **设置 → 插件**。
2. 选择 **从 Git 仓库安装**（不同版本可能叫“添加插件 / 安装 bundle”）。
3. 填入：

   ```text
   github:wwwkll/BreaSeek
   ```

   或：

   ```text
   https://github.com/wwwkll/BreaSeek
   ```

4. 如果 DSH 询问是否允许运行安装脚本，选择允许；这会让插件尝试准备 Python 图表环境。
5. 安装完成后**重启 Harness**，新建一个会话。

### 方式二：本地目录安装

```bash
git clone https://github.com/wwwkll/BreaSeek.git
cd BreaSeek
npm run setup        # 可选：准备 Python 图表环境
```

然后在 DSH 的 **设置 → 插件 → 添加插件** 中选择这个目录。

## 依赖与 requirements.txt

仓库根目录有 [`requirements.txt`](./requirements.txt)，内容是图表功能所需的 Python 包：

```text
numpy
matplotlib
scipy
scikit-learn
cartopy
geopandas
Pillow
```

### 会自动安装吗？

**Node 插件本身由 DSH 安装；Python 依赖会尝试自动安装，但不保证一次成功。**

- 插件带 `postinstall`：安装 Node 包时，会运行 [`scripts/setup-chart-env.mjs`](./scripts/setup-chart-env.mjs)，读取根目录的 `requirements.txt`；
- 如果系统 Python 已经有这些包，脚本直接复用，不创建新环境；
- 如果缺少依赖，脚本会在 `~/.breaseek/chart-python` 创建隔离虚拟环境并安装；
- npm / DSH 可能会把安装脚本拦下来并要求你确认，这是安全策略；允许后才会自动安装。

自动安装失败时，手动执行：

```bash
cd BreaSeek
npm run setup
```

或者用你习惯的 Python 环境：

```bash
python -m venv .venv
.venv\Scripts\activate      # Windows
# source .venv/bin/activate # macOS / Linux
pip install -r requirements.txt
```

需要 Python **3.10+**。

### Graphviz

部分图型（`flow`、`decision`、`architecture`、`state_machine`、`dependency`、`tree`）需要 Graphviz 的 `dot` 命令。它需要单独安装：

```bash
# Windows
winget install Graphviz.Graphviz

# macOS
brew install graphviz

# Ubuntu / Debian
sudo apt install graphviz
```

也可以设置 `BREASEEK_DOT` 指向已有的 `dot` 可执行文件。

> DSH 只负责安装 Node 插件；Python 包和 Graphviz 是系统级可选依赖，插件不会静默安装 Graphviz。

## 配置

默认配置在 [`cordis.patch.yml`](./cordis.patch.yml)，通常不需要修改：

```yaml
- id: cog-1
  name: '@local/cog-1'
  config:
    enabled: true
    skipSubagents: true
    switchForcesOrchestration: false
    trace: false
    traceRetentionDays: 7
```

其中 `trace` 是本地 JSONL 运行追踪，默认关闭；需要排查问题时再打开。

## 许可证

本项目采用 **PolyForm Noncommercial License 1.0.0**：

- 允许个人学习、研究、实验、爱好项目和非商业组织使用；
- 允许修改和分发，但必须保留许可证与 Required Notice；
- **不允许商业使用**，包括集成进收费产品或商业服务。

商业授权请联系仓库维护者。第三方组件（如 `vendor/nature-figure-craft/`）保留各自许可证。

---

**BreaSeek 不是 DeepSeek 官方产品。** 它是运行在 DeepSeek Harness 之上的第三方插件；Harness 本身的使用条款以官方发布为准。
