# dsh-cairn-blackboard（Cairn 共享黑板 · DSH 插件）

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc)
![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.2-blue.svg)

把 [Cairn](https://github.com/oritera/Cairn) 的 **Fact–Intent–Hint 因果图 + OODA 状态空间搜索**接入 DeepSeek Harness（DSH）的第三方插件：自动把外部工具关键结果和子代理发现去重写入同一张黑板，驱动主代理和子代理围绕共同事实与待办推进并最终收敛，同时提供**原生可拖动的节点连线「黑板图」**。

---

> ## 项目声明（请先阅读）
>
> - **兴趣使然制作**：本项目只是作者**个人兴趣使然**制作的业余小工具，不是什么成熟商业产品，也不是 DeepSeek Harness 或 Cairn 的官方出品。
> - **后续无更新计划支持**：本插件**按现状（as-is）发布，后续无更新计划，也不提供持续维护、问题修复或技术支持**。如果它能帮到你或启发到你，直接使用或自行 fork 修改即可。
> - **欢迎大佬发 Issue 提建议**：虽然没有固定更新计划，但**非常欢迎各位大佬在 [Issues](https://github.com/777441/dsh-cairn-blackboard/issues) 提出好用的建议、新玩法或改进想法**！有空时会参考，也欢迎其他感兴趣的人在 Issue 讨论或拉自己的 fork 实现。
> - **许可证**：采用 **[MIT + No Capture License（MITNC-1.1）](https://github.com/the-shop/mitnc)**（见根目录 [LICENSE](./LICENSE)）。
>   - `NC` 指 **No Capture**，不是 NonCommercial（非受限个人/公司商用、fork、修改、转售均可）。
>   - 按官方说明，它属于 **source-available（源码可用）许可**，并非 OSI 认证的 Open Source，GitHub 会将协议显示为 `Other`。

---

## 1. 原始项目致谢与「有没有使用他的代码？」

### 原始项目 Cairn

本插件的模型与协议来自对原始项目 **[Cairn（oritera/Cairn）](https://github.com/oritera/Cairn)** 的阅读和理解：

- **Cairn 是什么**：一个基于因果图（Fact–Intent 图）和状态空间搜索的黑板协作框架，用 `origin` → 探索 → 新 `Fact` 的路径逐步逼近 `goal`。
- **本项目借用了哪些设计**：`Fact`（只有 `id` 与 `description`）、`Intent`（`from` 引用已有 Fact 且不含 `goal`、`to` 指向结论 Fact 或 `"goal"`、`worker` 认领与 `last_heartbeat_at` 心跳、`concluded_at` 收敛）、`Hint` 图外旁注、根会话树共享一张图、`heartbeat` 兼认领与续约、`conclude` 允许未认领直接收口、`reason` 规划租约、`max_intents` 截断、`complete` 建立唯一 `to="goal"` 完成边并硬停止、`reopen` 删除旧完成边并追加 `external_feedback` 纠错 Fact 边，以及 Bootstrap / Reason / Explore 的推进节奏。
- 再次感谢 Cairn 作者与设计者。本项目与 `oritera/Cairn` 无任何隶属、授权或官方背书关系。

### 有没有直接使用 Cairn 的代码？——没有，已做源码比对

结论：**本插件没有复制、转译或内嵌 Cairn 的源代码，可以独立在 MITNC-1.1 下发布**（不会与 Cairn 的 AGPL-3.0 许可证冲突）。

- **语言与实现不同**：Cairn 服务端核心是 Python（FastAPI / Pydantic / SQLite）；本插件是**纯 JavaScript**（Node ESM Cordis 插件 + 原生浏览器/DSH Client 渲染），按协议行为语义重新实现。
- **机器逐行比对结果**：插件全部源文件与 Cairn 全仓代码及文档文本比对，**≥25 字符的归一化行（含注释）重合数为 0**。
- **关于 ARTEX（也如实交代）**：原生「黑板图」的画布形态参考了 [ARTEX](https://github.com/RuoJi6/ARTEX) 探索图的视觉与交互风格。ARTEX 同样采用 AGPL-3.0，而 MITNC-1.1 与 GPL/AGPL 不兼容，因此发布前我们已将初版借鉴过布局思路的分层函数**彻底独立重写**并复核比对，最终**对 Cairn 和 ARTEX 的源码行重合均为 0**；颜色、文案、图标与拖拽渲染代码也都是独立编写的。

完整的审查方法、中间过程与比对结果见 **[docs/CODE-ORIGIN.md](./docs/CODE-ORIGIN.md)**，许可证兼容说明也在该文中。

---

## 2. 它能做什么

- **Fact–Intent–Hint 黑板**：首条真实用户消息自动形成 `origin` 和 `goal`；用 Fact（事实/线索发现/结果/负结果）、Intent（未认领待办/进行中认领/已收敛路径）、Hint 记录和组织任务推进，所有节点边都带因果来源。
- **主代理独立执行 + 子代理树共享**：
  - 不派子代理时主代理直接在图上推进；
  - 派一个或多个本地子代理时，子代理启动即分配并认领探索 Intent，**子代理运行中调工具产出的结果实时写到同一张黑板**，主代理与兄弟子代理下一步立即读到；子代理结束时自动用最终报告收口 Intent（长报告落盘 `artifacts/` 并引用路径），异常终止时释放认领防止卡死。
- **外部工具自动登记 + Observation 观察层（精炼 Fact）**：监听 DSH Host `tools/result`，自动筛选、脱敏、去重。默认采用 **Observation 优先分层**：文件写入/编辑回执、普通读取和过程性命令结果进入独立的 **Observation 证据层**（`board.meta.observations`），实时出现在下一步上下文的“最近工具观察”里供主代理/子代理吸收，**不把每条工具回执都画成 Fact 卡**；已确认的关键结论（Flag、自检/测试通过、独立外部探测结果、关键负结论或显式线索结果）才自动精炼为 Fact；模型或子代理用 `conclude` 收口方向时会自动把该 Intent 关联的工具观察挂到结论 Fact 的证据来源中。显式 `下一步线索:` / `TODO:` / `Next step:` 或阻塞错误仍可派生未认领 `lead` Intent（`from` 严格只引用合法 Fact id）；纯 UI 点击/滚动/截图回执、噪声回执与黑板自读文件默认过滤。
- **确定性历史摘要区（零额外 LLM）**：当 Fact 数量超过 `contextMaxFacts` 最近窗口时，滚出窗口的旧 Fact 按产生它的 Intent 或类别自动折叠为“历史摘要区”保留在上下文尾部（带 Fact id 范围、分类计数和代表性结论短句）。纯读取计算、不修改黑板数据也不增加 revision；独立字符预算确保**绝不挤占** Hints、Open Intents、最近工具观察、最近 Fact 和当前态势建议。完整数据始终保留在 `board.json` 与图页面中。
- **上下文压缩也不怕**：黑板存在 `board.json` 等本地文件与 Host 内存里，会话压缩不会丢失；插件每步用 `systemPrompt.context` 重新注入最新图快照（默认最近 16 条 Fact 等可调窗口，全量可随时 `cairn_board observe` 读取）。
- **收敛与硬停止**：证据充分时 `complete` 建立唯一 `to="goal"` 边进入 `completed`，阻止继续探索；用户反馈新缺口时可 `reopen` 进入新一轮。
- **原生可拖动「黑板图」**（ARTEX 风格节点连线整页，无需开外部网页也能看）：
  - **打开方式**：左侧主导航「黑板图」图标打开整页（下拉框可切换任意历史会话黑板）；或点会话标题旁的「黑板图」按钮直达当前会话黑板；
  - **两种视图**：默认「只看 Fact」（Fact 卡 + 带 `i001` 编号的事实因果线）和「Fact + Intent」（同时显示蓝色 Intent 卡，支持隐藏已收敛意图并自动重连）；
  - **交互**：点阵背景、左→右分层 DAG 自动布局、彩色贝塞尔箭头连线、运行中流动虚线、任意拖动节点且位置持久化不被轮询重置、滚轮缩放、拖空白平移、MiniMap 导航、可点击筛选的图例、点卡片弹出右侧详情抽屉（工具来源溯源、点击上下游节点跳转、复制 JSON）；
  - **实时不顿挫**：每 2.5s 按修订号增量拉取，没变化不重绘，不打断正在拖动的节点。

---

## 3. 安装与下载方式

要求：DeepSeek Harness `^0.4.0-rc.2`（已在 Desktop 打包版 `0.4.0-rc.2` 实测）。**本插件未发布 npm，也没有插件市场包**，可通过下面三种官方/原生方式安装（均已实测验证）：

### 3.1 CLI 一行命令安装（GitHub tar.gz 直链：原始链接 / 加速站链接）

`dsh plugin add` 底层就是 `pnpm add` + DSH 自动 bundle 激活，支持直接喂 `.tar.gz` 压缩包 URL（注意本仓库默认分支是 **`main`**，不是 `master`）。

**方式 A：原始链接**（本机能直连 GitHub，或已给终端配置代理如 `HTTPS_PROXY=http://127.0.0.1:7897`）：

```bash
# 桌面端（Desktop，profile 名为 desktop）
dsh plugin --profile desktop add https://github.com/777441/dsh-cairn-blackboard/archive/refs/heads/main.tar.gz

# 独立 Web 版（dsh web，profile 名为 web）
dsh plugin --profile web add https://github.com/777441/dsh-cairn-blackboard/archive/refs/heads/main.tar.gz
```

**方式 B：加速站链接**（适合无代理访问 GitHub 慢/超时的情况，用 `gh-proxy.com` 前缀包装，备选 `ghproxy.net`）：

```bash
# 桌面端（Desktop）
dsh plugin --profile desktop add https://gh-proxy.com/https://github.com/777441/dsh-cairn-blackboard/archive/refs/heads/main.tar.gz

# 独立 Web 版（dsh web）
dsh plugin --profile web add https://gh-proxy.com/https://github.com/777441/dsh-cairn-blackboard/archive/refs/heads/main.tar.gz
```

> 提示：
> - 桌面端对外部 CLI 改 `desktop` profile 的官方约束是：**先打开过一次 DSH 初始化过 profile，然后在完全退出 DSH 桌面端后执行上述命令**；执行完再启动 DSH。桌面端运行期间安装插件请用下面的 GUI 方式。
> - 该压缩包是 GitHub 自动打包的源码归档（含已构建好的 `client.js`），下载后 pnpm 安装并自动把 `dsh-cairn-blackboard` 加入当前 profile 的 bundle 列表。

### 3.2 桌面端通过离线 `.tgz` 手动安装 / 升级（GUI，不走 npm）

**首次离线安装步骤：**

1. 从 **[Releases 页面](https://github.com/777441/dsh-cairn-blackboard/releases)**（最新版本：[Release v0.2.1](https://github.com/777441/dsh-cairn-blackboard/releases/tag/v0.2.1)）下载安装包 **`dsh-cairn-blackboard-0.2.1.tgz`**：
   - **附件原始链接**：<https://github.com/777441/dsh-cairn-blackboard/releases/download/v0.2.1/dsh-cairn-blackboard-0.2.1.tgz>
   - **附件加速站链接**：<https://gh-proxy.com/https://github.com/777441/dsh-cairn-blackboard/releases/download/v0.2.1/dsh-cairn-blackboard-0.2.1.tgz>
2. 打开 DSH 桌面端：**`插件`（Plugins）→ `添加插件`**。
3. 在「**包名或地址**」输入框中填入安装包在本机的**绝对路径**（例如 `C:/Downloads/dsh-cairn-blackboard-0.2.1.tgz`；也可直接粘贴上面的 `.tgz` 下载直链）。
4. 点击安装，完成后启用插件。
5. **重启 DSH**，进入插件详情页确认版本号显示为 **`0.2.1`**（包名 `dsh-cairn-blackboard`）。

**升级到新版 `.tgz`：**

- **用 GUI 升级**：DSH 对非官方插件不显示“更新”按钮（已装过会提示“如需升级，请卸载后重新安装”）。请先在插件列表中**卸载旧版 `Cairn 共享黑板`**，再按上面步骤用新版 `.tgz` 添加。
  - 放心：黑板数据独立存放在 `~/.dsh/cairn-boards/`（或你配置的 `dataDir`），**卸载/重装插件不会删除你的历史黑板**。
- **不用 GUI、用 CLI 覆盖升级**：完全退出 DSH 桌面端后执行（Web 版把 `desktop` 换成 `web`）：

  ```bash
  # 本地 .tgz 文件
  dsh plugin --profile desktop add C:/Downloads/dsh-cairn-blackboard-0.2.1.tgz

  # 或 .tgz 下载直链（同样提供原始与加速站两种地址，任选能通的）
  dsh plugin --profile desktop add https://gh-proxy.com/https://github.com/777441/dsh-cairn-blackboard/releases/download/v0.2.1/dsh-cairn-blackboard-0.2.1.tgz
  ```

  执行完重新启动 DSH 即可。

### 3.3 本地源码目录安装 / 自己打包 `.tgz`

本插件零第三方 npm 运行时依赖，克隆下来就是可运行源码，无需 `npm install`：

```bash
# 如果 GitHub 直连慢，走本地代理 127.0.0.1:7897：
git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 \
  clone https://github.com/777441/dsh-cairn-blackboard.git
cd dsh-cairn-blackboard

# （可选）自打包 npm 格式 .tgz，生成 dsh-cairn-blackboard-0.2.1.tgz：
npm pack
```

- **本地目录安装**：`插件` → `添加插件` → 填入目录绝对路径；或在 DSH 会话里调用 `plugin_manager`（`action="install_bundle"`，`target` 填目录绝对路径）。
- **自打包 `.tgz` 安装**：把 `npm pack` 生成的 `.tgz` 绝对路径填进 `添加插件`（GUI）或 `dsh plugin --profile <profile> add <路径>`（CLI）。
- 如果也要拉取参考用的原始 Cairn 仓库（AGPL-3.0，本项目未使用其源码）：

  ```bash
  git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 \
    clone https://github.com/oritera/Cairn.git cairn-reference
  ```

安装后 Loader 行 ID 为 `cairn-blackboard`（可通过 `plugin_manager set_plugin`（`target: "include:cairn-blackboard"`）控制启停或重载本地链接代码）。修改本地链接源码后请**单独串行**重载插件，前端 `client.js` 更新后刷新一次 DSH 页面。

---

## 4. 使用方式

| 入口 | 怎么用 |
|---|---|
| 原生「黑板图」整页 | 左侧主导航点「黑板图」，或会话标题旁点「黑板图」；右上「删除此黑板」可删除选中黑板的所有本地文件（不动聊天会话本身） |
| `/cairn` 命令 | 对话框输入 `/cairn` 看 Markdown 黑板摘要与文件链接；`/cairn yaml`、`/cairn timeline`、`/cairn help` 分别输出图快照、时间线和用法 |
| `cairn_board` 模型工具 | `action="observe"` 读完整图；`propose`、`claim`、`heartbeat`、`release`、`conclude`、`record_fact`、`hint`、`reason_claim` / `reason_heartbeat` / `reason_release`、`complete`、`reopen`、`status` |
| 浏览器实时图页 | 已登录 DSH 的浏览器打开 `http://<你的GUI地址>/api/cairn-blackboard/graph`（如 `http://127.0.0.1:17201/api/cairn-blackboard/graph`） |
| 本地 `board.html` | 每个黑板目录下自动生成同款可拖动图页；`file://` 双击可离线浏览内嵌快照并拖动，点击右上角「点此打开在线实时图 ↗」跳转到在线实时版 |

### 黑板隔离与生命周期规则

- **隔离粒度**：按**根会话树**隔离——主会话和它的子代理共享一块黑板；普通会话分叉（fork）各自独立；同工作区不同会话互不串板。
- **删除与会话关系**：黑板文件**默认不随 DSH 会话归档/删除而自动删除**，需在图页面手动点「删除此黑板」（或手动删 `~/.dsh/cairn-boards/<对应目录>` 并清理 `index.json`）。只删黑板文件不影响会话；若被删板的旧会话之后继续聊，会自动重建一块空的新黑板。
- **停用插件**：关闭插件开关后自动登记与上下文注入立即停止，已生成的黑板文件原样保留在磁盘。

---

## 5. 配置

配置位于 `cordis.patch.yml` 的 `id: cairn-blackboard` 行 `config` 中（或在 profile 高优先级 patch 覆盖）。

> 注意：DSH 覆盖行配置会**整体替换 `config` 对象**，请写全要保留的键。

| 键 | 默认值 | 说明 |
|---|---|---|
| `dataDir` | `~/.dsh/cairn-boards` | 黑板数据根目录 |
| `intentTimeoutMs` | `180000` | open Intent 认领租约超时（懒过期回收） |
| `reasonTimeoutMs` | `120000` | reason 规划租约超时 |
| `maxIntentsPerReason` | `3` | 单次 `propose` 批量提案的截断上限 |
| `maxOpenIntents` | `24` | open Intent 数量上限 |
| `minSignalScore` | `4` | 工具结果写入 Fact 的信号评分阈值 |
| `factDedupeThreshold` | `0.88` | Fact 相似合并阈值 |
| `factMaxChars` | `480` | 单条自动 Fact 摘要最大字符数 |
| `autoToolFacts` | `true` | 工具自动写入（Observation 或 Fact）总开关；设为 `false` 完全关闭 |
| `toolFactMode` | `'selective'` | 工具结果提升为 Fact 的模式：`selective`（过程回执进 Observation，精炼结论才进 Fact）/ `'all'`（兼容旧版，高信号结果尽量提升为 Fact）/ `'off'`（工具结果只进 Observation） |
| `contextObservationMax` | `6` | 每次上下文注入的“最近工具观察”条数上限 |
| `contextHistoryDigest` | `true` | 是否启用确定性历史摘要区（false 则关闭） |
| `contextHistoryMaxChars` | `1400` | 历史摘要区独立最大字符预算（超预算先压缩/丢弃历史区，不挤占核心上下文） |
| `autoLeadIntents` | `true` | 从显式“下一步”文字派生线索 Intent 开关 |
| `autoConcludeSubagent` | `true` | 子代理结束时自动收口其 open Intent 开关 |
| `contextMaxFacts` | `16` | 每次模型上下文自动注入的最新 Fact 窗口条数 |
| `contextMaxChars` | `6800` | 自动注入上下文的最大字符预算 |
| `excludeTools` | `["plugin_manager", "cordis_inspect"]` | 额外按子串排除的工具名 |
| `allowTools` | `[]` | 把内置默认排除的回执类工具重新纳入精确白名单 |

---

## 6. 测试与验证

```bash
cd dsh-cairn-blackboard
npm test          # 先自动构建 client.js，再运行全部 node:test 测试（20 组）
npm run check     # 语法检查全部运行与构建脚本
npm run build:client   # 从共享源码重新生成 client.js
npm run verify:board -- <某块黑板目录>   # 独立校验磁盘黑板图不变量（from 不含 goal、无孤儿 Fact、唯一 goal 完成边、导出文件齐全）
```

测试覆盖：
- **场景一：主代理独立完成**（初始化、工具自动写板与去重、Hint、完成 `to="goal"`、硬停止、`reopen`、磁盘持久化重载与 `/cairn`）；
- **场景二：派发一个/多个本地及外部子代理协同**（运行期工具结果实时共享、正常收口与长文落盘、异常释放认领、continuable 第二 epoch 无新任务不建幽灵节点、磁盘重载零丢失）；
- **场景三：外部工具自动产生新线索并被后续行动利用**（工具产 `finding` 与 `lead` Intent → 下一上下文读到 → 自动 `claim` → 验证写新 Fact → `conclude` → `complete`）；
- 协议细则、HTTP API 鉴权/CORS/修订短路/删除安全边界、图布局与 `board.html` 渲染防注入等。

### 已知边界（如实说明）

- 进程外（`local: false`）CLI harness 子代理**内部自行执行的工具**不经过宿主 `ctx.tools`，无法逐条拦截；插件通过 `subagent/start` 与 `subagent/end` 事件、预认领任务 Intent 和最终报告 Fact 补齐。
- 无 `exec.agent` 的程序化直调工具默认不做自动写板（避免串板），可用 `cairn_board` 传显式 `board` 参数调用。
- `reason` 租约遵循 Cairn Server 语义，属于软协调租约，硬停止由 `project.status !== 'active'` 保证。
- 跨源 `file://` 直接打开的 `board.html` 不带 DSH 登录凭证，因此显示本地快照并提供在线实时链接。

---

## 7. 代码结构

```
index.js                   # Cordis Host 插件入口：钩子、systemPrompt、cairn_board 工具、/cairn 命令
client.js                  # 构建生成的 DSH 原生 Client 面板（由 scripts/build-client.mjs 产出）
src/graph.js               # Fact–Intent–Hint 状态机与协议规则、租约与超时
src/observations.js        # 工具观察层（Observation）与 Fact 证据归拢、精炼结论提升策略
src/store.js               # 子代理树归属、原子持久化、索引与安全的 deleteBoard
src/analyzer.js            # 工具结果信号评分、脱敏、去重、显式线索与错误抽取
src/export.js              # YAML / Timeline / Markdown / 上下文快照 / 自包含图页导出
src/graph-core.cjs         # 共享图模型映射与独立分层布局算法
src/graph-inline.js        # board.html 内联原生 JS 图引擎
src/client-app.js          # 原生 React 面板源码（免 JSX）
src/http-api.js            # /api/cairn-blackboard/graph 路由（鉴权走 DSH connection.fetch）
scripts/build-client.mjs   # 零打包器客户端组装脚本
scripts/verify-board.mjs   # 磁盘黑板独立校验脚本
docs/CODE-ORIGIN.md        # 源码来源审查与许可证兼容性说明
LICENSE                    # MITNC-1.1 许可证原文
```

## 许可证与致谢

- 本仓库代码与文档采用 **MIT + No Capture License (`MITNC-1.1`)** 发布，全文见 [LICENSE](./LICENSE)，上游许可证项目：<https://github.com/the-shop/mitnc>。SPDX 标识：`LicenseRef-MITNC-1.1`。
- 模型与协议思想致谢原始项目 **[Cairn](https://github.com/oritera/Cairn)**；图可视化风格灵感致谢 **[ARTEX](https://github.com/RuoJi6/ARTEX)**。两者均为 AGPL-3.0 项目，本项目未复制其源代码，详细核查记录见 [docs/CODE-ORIGIN.md](./docs/CODE-ORIGIN.md)。
