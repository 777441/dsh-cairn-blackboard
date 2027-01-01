# 代码来源与许可证兼容性审查记录

本文如实记录本项目对外部参考项目（Cairn、ARTEX）的使用边界，以及为什么可以在 `MITNC-1.1` 下发布。

## 1. 参考项目及各自许可证

| 项目 | 上游地址 | 上游许可证 | 本项目参考了什么 |
|---|---|---|---|
| **Cairn** | https://github.com/oritera/Cairn | AGPL-3.0 | 概念模型与协议语义：`Fact` / `Intent` / `Hint`、`origin`/`goal` 固定节点、Intent 的 `from`/`to`/`worker`/`last_heartbeat_at` 生命周期、claim/heartbeat/release、租约懒超时、reason 规划租约、`max_intents` 截断、`complete` 建立唯一 `to="goal"` 完成边并进入硬停止、`reopen` 删旧完成边并追加 `external_feedback` 纠错边、`Hint` 图外旁注，以及 Dispatcher 的 OODA 循环思路。 |
| **ARTEX** | https://github.com/RuoJi6/ARTEX | AGPL-3.0 | 仅参考探索图视觉风格与交互形态：点阵背景、左→右分层卡片画布、彩色图标节点卡、带标签和箭头的彩色关系线、MiniMap、图例筛选、点击节点打开详情抽屉，以及“轮询数据不变则不重绘、保留既有节点位置以免打断拖拽”这一产品交互做法。 |

## 2. 有没有直接用 Cairn 的代码？

**没有。** 具体事实：

- **语言与实现栈完全不同**：Cairn 服务端核心是 Python（FastAPI / Pydantic / SQLite，位于 `cairn/src/cairn/server/` 等目录），调度器与前端另用 TypeScript / Python；本插件从第一天起就是纯 JavaScript（DSH Host Cordis 插件 + 原生 JS/React 渲染），没有复制、转译或粘贴 Cairn 的 `.py`、`.ts`、`.tsx` 源文件。
- **复现的是思想/协议规则而非代码表达**：`claim` 同时承担认领与续约、`conclude` 允许未认领收口并保留最终 `worker`、`release` 保留最后心跳时间、`complete` 硬停止后需 `reopen` 才能再探索等规则属于功能规格与行为语义。本插件按自己的数据结构（JSON board + `meta` 扩展区）和状态函数独立编写。
- **机器比对核验**：将插件全部 `.js` / `.cjs` / `.mjs` 源文件（排除构建产物 `client.js`）与 Cairn 仓库全部 `.py` / `.ts` / `.tsx` / `.js` / `.md` 文本行做比对：
  - ≥28 字符的非注释代码行精确匹配：**0 行**；
  - 归一化（去首尾空白与前导注释符号、压缩空格）后长度 ≥25 字符的行匹配（**含代码注释与文档行**）：**0 行**。

因此本项目没有因 Cairn 代码产生 AGPL-3.0 派生/复制关系，不继承 AGPL 条款。

## 3. ARTEX 布局代码的特别说明（如实交代）

- **初版确实有借鉴结构**：第一版 `board.html` 的自动分层函数 `computeLayout` 在编写时参考了 ARTEX `exploration-graph.tsx` 里的布局实现结构（DFS 标回边 + Kahn 最长路径分层 + 4 轮左右 `sweep` 重心排序），当时扫描发现有 4 行 22 字符以上的代码行与 ARTEX 完全一致。
- **发布前已独立重写**：考虑到 ARTEX 同样是 AGPL-3.0，而 `MITNC-1.1` 与 GPL/AGPL 不兼容，本仓库发布前已将 `src/graph-core.cjs` 中的 `computeLayout` 完全重写为独立实现：
  - 分层：显式栈 DFS 识别回边剔除 → 有界轮次最长路径松弛收敛；
  - 排序：同轮按邻接节点槽位均值一次性松弛排序（非左右交替 `sweep`）；
  - 坐标居中与命名、注释全部独立编写。
- **重写后复核结果**：插件源码（不含生成物 `client.js`）与 Cairn 全部代码/文档 + ARTEX 布局组件的 **≥25 字符归一化行（含注释）精确重合数为 0**。颜色 hex、中文标签、节点分类键名、SVG 图标路径、Canvas/SVG 渲染与拖拽交互均为本项目自行编写。
- **保留的参考**：视觉风格、常见交互模式和通用的分层图布局思路属于设计灵感与方法层面，未包含 ARTEX 源代码。

## 4. 关于 MITNC-1.1 许可证

本仓库采用 **MIT + No Capture License（MITNC-1.1）**，原文见根目录 `LICENSE`，上游许可证项目：https://github.com/the-shop/mitnc 。

注意（与官方 README 一致）：
- `NC` 表示 **No Capture**（禁止特定受限主体捕获利用），**不是** Creative Commons 的 NonCommercial；对非受限个人、团队和企业，使用、复制、修改、商用、转售均自由。
- 该许可证属于 **source-available（源码可用）** 许可，而非 OSI 认证的 Open Source（GitHub 会将根目录 LICENSE 识别显示为 `Other`）。
- 官方说明其与 OSI-only 仓库以及 GPL/AGPL copyleft 不兼容——这也是本次发布前彻底清理、独立重写外部参考代码的原因。
- 按 MITNC-1.1 官方 `README.md` 的适用说明放置：根目录 `LICENSE`（版权行替换为版权人 `777441`）、`package.json` 使用 `"license": "SEE LICENSE IN LICENSE"`，源文件头部带两行 `SPDX-License-Identifier` / `Rights-Reserved` 标记，不添加任何实验性 canary 词组。

## 5. 非官方声明

- 本插件是作者个人兴趣使然制作的第三方工具，与 DeepSeek / DeepSeek Harness 团队、Cairn（oritera）团队、ARTEX（RuoJi6）作者均无隶属、授权或官方合作关系。
- 作者对参考项目的所有者和贡献者表示感谢。
