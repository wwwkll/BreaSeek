# BreaSeek

**一个模型负责写，另一个模型负责规划。**

BreaSeek 是 DeepSeek Harness 的插件。打开输入框下方的 BreaSeek 开关，像平常一样发消息即可；系统会自动判断任务复杂度，选择直接回答、轻量规划或完整多章节编排，你不需要自己选模式。

> 当前版本 v3.29 · 许可证 [PolyForm Noncommercial 1.0.0](./LICENSE)（源码公开，禁止商业使用）

## 它解决什么问题

普通对话里，模型一边想结构一边写正文。短回答没问题，但长回答很容易前半段铺得太开、后面收不回来，章节之间重复或漏讲，查了资料却没有真正用上。

BreaSeek 把「写」和「规划」拆给两个模型，但仍在同一条回答里完成：M1 负责写出你看到的每一个字（调用工具、读文件、拿搜索原文），M2 负责观察目标和 M1 已写出的内容，决定下一章写什么、要不要调整计划、什么时候结束。M2 不写正文，也不另开聊天窗口。

## 适用于 / 不适用于

**适合：**

- 需要查资料、多角度展开的长回答：调研、对比、综述、方案分析；
- 一次交付多部分内容的任务：报告、教程、带图表的分析；
- 希望结构清晰、写到中途还能根据已产出内容调整计划的长文。

**不适合：**

- 简单问答、翻译、改写、小段代码——这类问题插件会自动放行，仍然直接回答，不增加规划开销；
- 几百字就能写完、对格式有严格要求的短输出；
- 你希望完全由单个模型一口气写完的场景——关闭开关即回到原生单模型模式。

## 架构总览

![BreaSeek 项目架构图](./assets/architecture.jpg)

一次编排回答中各部分的分工：

- **编排运行层（程序）**：状态管理、异步调度、任务队列、复杂度评估、长度/收敛阀门、终止控制。客观状态全部由程序负责，模型只做决策。
- **M2 认知编排器**：方向规划、任务规划、动态发散、局部收敛、全局收敛、FINAL 判定——决定「想什么」。
- **M1 执行与表达器**：研究执行、工具调用、推理分析、流式写作、章节组织、图表生成——决定「怎么做、怎么表达」。
- **历史与记忆**：历史认知索引与历史规划详情，M2 按需检索，不默认灌进上下文。
- **工具集**：网页搜索、本地文件读取、绘图插件（Draw Charts）等，沿走 Harness 原生工具路径，结果主要供 M1 消费；M2 只看搜索状态（是否执行、拿到多少来源），不读原始网页，规划器不会被原文淹没。

核心原则一句话：**M1 先写开篇，M2 并行规划；每个章节边界处 M2 看目标、计划和 M1 最近写出的内容，决定继续、调整或收口。** 首字不等规划，中途可改计划，M2 认为完成度够了才允许结束。

## 怎么用

1. **安装并启用 BreaSeek**（安装方式见下文）。
2. 在输入框下方打开 **BreaSeek** 开关。
3. 直接发消息。系统自动判断复杂度：简单问题直接回答；中等任务走轻量规划；复杂任务进入完整编排，按章节推进并动态调整。

> 打开开关不等于每个问题都会规划，简单问题仍由单模型直接回答，这是刻意的设计。如果希望开关覆盖的每个问题都至少经过轻量规划，把配置里的 `switchForcesOrchestration` 设为 `true`（默认 `false`）。

## 安装

### 方式一：在 DSH 插件管理器里从 GitHub 安装

1. 打开 **设置 → 插件**，选择 **从 Git 仓库安装**（不同版本可能叫「添加插件 / 安装 bundle」）。
2. 填入：

   ```text
   github:wwwkll/BreaSeek
   ```

3. 如果 DSH 询问是否允许运行安装脚本，选择允许；这会让插件尝试准备 Python 图表环境。
4. 安装完成后**重启 Harness**，新建一个会话。

### 方式二：本地目录安装

```bash
git clone https://github.com/wwwkll/BreaSeek.git
cd BreaSeek
npm run setup        # 可选：准备 Python 图表环境
```

然后在 DSH 的 **设置 → 插件 → 添加插件** 中选择这个目录。

## 依赖

需要 **Python 3.10+**。图表功能依赖仓库根目录 [`requirements.txt`](./requirements.txt) 中的七个包：

```text
numpy
matplotlib
scipy
scikit-learn
cartopy
geopandas
Pillow
```

**会自动安装吗？** Node 插件本身由 DSH 安装；Python 依赖会尝试自动安装，但不保证一次成功：

- 插件带 `postinstall`：安装 Node 包时运行 [`scripts/setup-chart-env.mjs`](./scripts/setup-chart-env.mjs)，读取 `requirements.txt`；
- 系统 Python 已有这些包就直接复用，不创建新环境；
- 缺少依赖时在 `~/.breaseek/chart-python` 创建隔离虚拟环境并安装；
- npm / DSH 可能拦截安装脚本并要求确认，这是安全策略，允许后才会自动安装。

自动安装失败时手动执行 `npm run setup`，或用你自己的环境 `pip install -r requirements.txt`。

**Graphviz**：只有部分图型（流程图、决策图、架构图、状态机、依赖图、树图）需要，单独安装：

```bash
winget install Graphviz.Graphviz   # Windows
brew install graphviz              # macOS
sudo apt install graphviz          # Ubuntu / Debian
```

也可以设置 `BREASEEK_DOT` 指向已有的 `dot` 可执行文件。插件不会静默安装 Graphviz。

## 配置

常用字段（完整默认值在 [`src/config.ts`](./src/config.ts)）：

| 字段 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 插件总开关 |
| `skipSubagents` | `true` | 子代理会话不编排，只有用户驱动的会话显示开关 |
| `switchForcesOrchestration` | `false` | `true` 时开关打开的每个问题都至少走轻量规划；默认简单问题仍直接回答 |
| `trace` | `false` | 本地 JSONL 运行追踪，排查问题时打开 |
| `traceRetentionDays` | `7` | 本地追踪保留天数 |

## 许可证

本项目采用 **PolyForm Noncommercial License 1.0.0**：允许个人学习、研究、实验和非商业组织使用，允许修改和分发（须保留许可证与 Required Notice），**不允许商业使用**。商业授权请联系仓库维护者。第三方组件（如 `vendor/nature-figure-craft/`）保留各自许可证。

---

**BreaSeek 不是 DeepSeek 官方产品。** 它是运行在 DeepSeek Harness 之上的第三方插件；Harness 本身的使用条款以官方发布为准。
