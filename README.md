# BreaSeek

**BreaSeek 是 DeepSeek Harness 的插件：让同一个用户回合里有两个模型协作——一个负责写，一个负责规划。**

它不是独立应用，也不是又一个聊天客户端。安装后，它作为 Harness 的 Host 插件运行，在原生会话、工具、附件和流式输出之上增加一条“规划器”通道。

> 当前版本：**v3.29** · 许可证：[PolyForm Noncommercial 1.0.0](./LICENSE)（源码公开，**禁止商业使用**）

---

## 它解决什么问题

普通对话里，模型一边想结构一边写正文，长回答很容易出现：前半段铺得太开、后面收不回来；章节之间重复；查了资料却没有真正用上；写到一半才发现方向错了。

BreaSeek 把这件事拆成两个角色：

| 角色 | 是什么 | 负责什么 |
|---|---|---|
| **M1** 执行模型 | 当前会话使用的模型，走 Harness 原生 Agent Loop | 真正写出用户看到的那篇回答；独占工具结果、文件、搜索来源 |
| **M2** 规划模型 | 插件通过 `ctx.llm.stream()` 独立调用的第二个模型 | 观察 M1 已经写出的内容，规划下一章、判断是否完成、决定何时收口 |

整个过程仍然发生在**一个原生 Turn** 里。不是多 Agent 并行，不是把回答拆成多个会话，也不是让另一个模型替 M1 写正文。

```
用户提问
   │
   ├─ M1 立即开始写「开篇」                 ← 不等 M2，首字优先
   │
   └─ M2 异步生成多章节计划
                     │
              章节边界（agent/turn-stopping）
                     │
              Planning Gate 决策
                     ├─ OPEN / FALLBACK → 继续写下一章
                     └─ FINAL            → 回合结束
```

## 主要能力

- **并发规划**：M2 在 M1 写作时运行，不阻塞首字输出；简单任务仍可走 DIRECT，不强行编排。
- **按章节推进**：M1 每次只写一个边界清晰的章节，M2 在边界处决定继续、改计划或收口。
- **搜索职责分离**：正式编排中，新搜索由 M2 提出，程序通过 M1 的公开工具路径批量执行；M1 独占原始来源，M2 只看状态和字符数，避免规划器被原始网页淹没。
- **完成度判断**：搜索成功不等于证据充分，更不等于目标完成；FINAL 被拒绝时会留下原因，不会静默结束。
- **原生工具与附件**：文件、代码、网页读取仍由 M1 执行；不另建工具系统。
- **结构化图表**：内置 `draw_chart`（33 种图型）与 `svg_figure`（自由示意图）两条视觉工具，生成后直接把图返回给模型审查，再通过 `publish_chart()` 发布到回答所在位置。
- **本地优先**：不引入第三方服务；运行轨迹默认只写本地，不随仓库分发。

## 环境要求

| 依赖 | 是否必需 | 说明 |
|---|---|---|
| DeepSeek Harness | 必需 | 需要支持 Host 插件与 `ctx.llm` 的版本 |
| Node.js | 随 Harness 提供 | 插件源码由 Node 24 直接剥离 TypeScript 类型运行，**没有构建步骤** |
| Python 3.10+ | 图表功能需要 | 插件安装脚本会创建独立虚拟环境，不改系统 Python |
| Graphviz | 部分图型需要 | `flow` / `decision` / `architecture` / `state_machine` / `dependency` / `tree` 需要 `dot` 命令 |

Python 依赖见 [`tools/requirements-charts.txt`](./tools/requirements-charts.txt)：numpy、matplotlib、scipy、scikit-learn、cartopy、geopandas、Pillow。地图相关功能还需要 Cartopy 数据缓存，首次使用会较慢。

## 安装

### 方式一：在 DSH 插件管理器里从 GitHub 安装

1. 打开 **设置 → 插件**。
2. 选择**从 Git 仓库安装**（不同 DSH 版本可能叫“添加插件 / 安装 bundle”）。
3. 填入仓库地址（两种写法均可）：

   ```text
   github:wwwkll/BreaSeek
   ```

   或：

   ```text
   https://github.com/wwwkll/BreaSeek
   ```

4. 如果 DSH 询问是否运行安装脚本，选择允许。安装脚本会先检查系统 Python；缺少依赖时在 `~/.breaseek/chart-python` 创建隔离环境并安装 Python 图表依赖。
5. 安装完成后**重启 Harness**，再新建一个会话。

> DSH 只负责安装 Node 插件本身；Python 包和 Graphviz 是可选图表功能的系统依赖。安装脚本会尽力自动处理 Python 依赖，但不会替你安装 Graphviz。

### 方式二：本地目录安装（最稳）

```bash
git clone https://github.com/wwwkll/BreaSeek.git
cd BreaSeek
npm run setup        # 可选：准备 Python 图表环境
```

然后在 DSH 的 **设置 → 插件 → 添加插件** 中选择这个目录。安装结果是链接到本目录；之后修改源码需要**重启 Harness**才会重新加载 Host 代码。

### 图表依赖

自动安装失败，或你不想让安装脚本联网时，手动执行：

```bash
cd BreaSeek
npm run setup
```

脚本会：

- 找到本机 Python 3.10+；
- 系统 Python 缺少依赖时，在 `~/.breaseek/chart-python` 创建隔离虚拟环境；
- 安装 `tools/requirements-charts.txt`；
- 检查 `dot` 是否可用，并给出对应系统的安装提示。

Graphviz 单独安装：

```bash
# Windows
winget install Graphviz.Graphviz

# macOS
brew install graphviz

# Ubuntu / Debian
sudo apt install graphviz
```

也可以设置 `BREASEEK_DOT` 指向已有的 `dot` 可执行文件。

## 使用

1. 在 Composer 中打开 **BreaSeek** 开关。
2. 正常提问。需要长回答、研究、比较或方案设计时，BreaSeek 会按章节推进；简单问题可直接回答。
3. 想查看当前计划、规划闸门和性能数据时，让助手调用 `cog1_status`。
4. 不需要编排时，关闭开关即可；插件保持加载，但当前回合交回单模型。

几个常见问题：

- **首字会不会变慢？** 不会。M1 先写开篇，M2 并行规划。
- **M2 会看到网页原文吗？** 不会。正式编排中 M2 只看到搜索结果状态、字符数和来源数；原文只进入 M1。
- **会改我的 Harness 设置吗？** 不会。插件只注册自己的工具、提示词和客户端节点。
- **长图为什么很高？** 这是图本身的纵横比；发布图按原始比例显示，不拉伸。

## 配置

默认配置在 [`cordis.patch.yml`](./cordis.patch.yml)。常用项：

```yaml
- id: cog-1
  name: '@local/cog-1'
  config:
    enabled: true
    skipSubagents: true
    trace: false          # 生产环境建议关闭 JSONL 追踪
    traceRetentionDays: 7
```

常用项如上；其余字段的默认值和校验逻辑在 [`src/config.ts`](./src/config.ts)。

## 视觉工具

BreaSeek 提供两条共享同一发布管线的视觉工具：

| 工具 | 用途 |
|---|---|
| `draw_chart` | 数据图、地图、流程图、架构图、状态机、时序图等 33 种图型 |
| `draw_chart_guide` | 首次使用某个图型前获取该图型的 schema 和示例 |
| `svg_figure` | `draw_chart` 无法表达的定性机制、空间形态、自由关系 |
| `svg_figure_guide` | 首次使用 `svg_figure` 前获取 SVG 契约 |
| `publish_chart` | 模型审查图片后，无参数发布到回答所在位置 |

流程是：生成 → 模型直接看到图 → 满意就 `publish_chart()`，不满意就重画。模型不接触本地路径、图片 ID 或 Markdown 图片行。

## 源码结构

| 路径 | 作用 |
|---|---|
| `src/plugin.ts` | 插件注册、工具与客户端资源 |
| `src/orchestrator.ts` | 回合、规划闸门、状态机 |
| `src/planner.ts` | M2 规划调用 |
| `src/prompts.ts` | M1 / M2 提示词 |
| `src/chart.ts` / `src/figure.ts` | 两个视觉工具 |
| `tools/render_server.py` | Python 图表渲染 worker |
| `client.js` | 聊天区发布图节点 |

修改 `src/*.ts` 后必须重启 Harness；只改 `client.js` 刷新页面即可。本仓库不使用构建步骤。

## 许可证

本项目采用 **PolyForm Noncommercial License 1.0.0**：

- 允许个人学习、研究、实验、爱好项目和非商业组织使用；
- 允许修改和分发，但必须保留许可证与 Required Notice；
- **不允许商业使用**，包括把它集成进收费产品或商业服务。

商业授权请联系仓库维护者。第三方组件（如 `vendor/nature-figure-craft/`）保留其各自许可证，详见对应目录。

---

**BreaSeek 不是 DeepSeek 官方产品。** 它是运行在 DeepSeek Harness 之上的第三方插件；Harness 本身的使用条款以官方发布为准。
