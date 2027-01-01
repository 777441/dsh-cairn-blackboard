# Cairn 共享黑板使用指南

本插件把 Cairn 的状态空间搜索模型接入 DeepSeek Harness：以 `Fact`、`Intent`、`Hint` 三类原语构成共享因果图，让主代理与子代理通过读图协同（Stigmergy），按 Bootstrap → Reason → Explore 的 OODA 循环向 `goal` 收敛。

## 你会看到什么（去哪用）

0. **原生可拖动「黑板图」整页（ARTEX 风格，无需外部网页）**：
   - 打开方式一：点击 DSH **左侧主导航的「黑板图」图标**（网络连线图标），打开完整的 Fact–Intent 图面板，顶部下拉框可切换任意历史会话的黑板。
   - 打开方式二：在任意会话标题旁点击 **「黑板图」** 按钮，直接跳到该会话所属根会话树的共享黑板图。
   - 图形与交互（参考 ARTEX `ExplorationGraph`）：
     - **只看 Fact（默认）**：只画彩色 Fact 卡片（起点 slate、Goal 绿、事实/结果琥珀、线索发现玫红、负结果红、Hint 紫），Intent 结论自动合并成标注 `i001` 编号的因果箭头连线；未收敛的 open Intent 以蓝色虚线指向 `goal`。
     - **Fact + Intent**：切换显示蓝色 Intent 卡片（未认领/进行中/已收敛徽标，进行中的 Intent 带脉冲呼吸点与流动虚线），卡片按 `Fact → Intent → Fact` 连接，可勾选「隐藏已收敛意图」并自动把上下游 Fact 重新直连。
     - **拖拽与画布**：任意拖动节点整理布局（位置持久化到 `localStorage`，后续自动轮询绝不重置你的手动位置）、滚轮以鼠标为中心缩放、拖空白平移、右下角 MiniMap 点击/拖动导航、左下缩放/适配控件、「自动整理」一键按分层 DAG（最长路径 + 重心排序减交叉）重排。
     - **详情溯源**：单击卡片打开右侧详情抽屉，查看完整描述、状态、worker、所有可追溯工具来源（工具名/callId/执行者/参数/摘录）与上下游关联节点（点击即跳转居中），并可一键复制原始 JSON。
     - **实时与无顿挫**：每 2.5s 带 `revision` 比对轮询 Host API，无变化直接跳过，绝不打断拖拽；图数据签名不变不重绘。页面隐藏或切回对话时不做无效请求。
   - 浏览器在线版：在已登录 DSH 的浏览器打开 `http://127.0.0.1:17201/api/cairn-blackboard/graph`（端口随当前 GUI 地址），或本地 `board.html` 离线快照页的「点此打开在线实时图 ↗」链接。本地 `file://` 直接双击时显示内嵌快照且可自由拖动浏览（因 DSH 接口需登录会话凭证，跨源 `file://` 不携带凭证，离线状态不自动轮询）。

1. **模型每步自动吸收最新黑板**：动态上下文 `cairn:graph` 包含当前身份（`worker`）、origin/goal（单行精简）、最新 Fact（带 `[via 工具 by 执行者]` 来源标签）、未认领与已认领 Intent、Hint、近期收敛路径和下一步态势建议。工具与子代理发现一旦写入，下一步立即读到。
2. **外部工具自动登记**：Host 的 `tools/result` 钩子自动筛选有信号的命令、搜索/抓取、MCP/插件工具结果和文件改动，写入带来源佐证的 Fact；重复结果合并来源而不反复建点。显式 `下一步线索: …` / `TODO: …` / `Next step: …` 与网络/超时/鉴权阻塞错误会额外生成未认领 `lead` Intent。纯 UI 点击/滚动/截图回执、历史检索回执、`plugin_manager`、噪声占位文本和读黑板自身文件的 I/O 默认过滤。
3. **子代理共享而非各自记账**：子代理启动时生成已认领探索 Intent；它执行工具的产出实时挂到同一块黑板并刷新认领心跳；正常结束时最终报告收口其 open Intent（长文保存到 `artifacts/` 并在 Fact 来源中引用），异常结束时释放认领并写协调 Hint。无新任务的续轮收尾汇报只作为来源追加到已有结论 Fact，不重复建节点。
4. **人类查看入口（精确方式）**：
   - 在对话框输入 **`/cairn`**：查看 Markdown 黑板、四个数据文件完整路径以及可点击的 `file:///` `board.html` 链接；`/cairn yaml`、`/cairn timeline`、`/cairn help` 分别输出图快照、时间线和用法。
   - 用浏览器打开数据目录里的 **`board.html`**（默认 `~/.dsh/cairn-boards/<根会话目录>/board.html`）：
     - 三栏：Facts（可展开每条“可追溯来源”）｜ **Intents（本栏顶部有筛选框，按描述、Fact id 或 worker 过滤本栏卡片）** ｜ Hints；origin/goal 在页头以折叠条呈现。
     - `active` 时每 4 秒自动更新并**保留筛选词、输入焦点、展开的详情和滚动位置**（`http` 下局部更新，`file://` 下用 `sessionStorage` 保持且输入筛选时不打断）；`stopped` 与 `completed` 停止自动刷新并分别显示正确状态文案。
   - 模型可读 `cairn_board`（`action="observe"` 输出也会列出全部文件完整路径）。

## 常用模型动作（`cairn_board`）

- `observe`：读完整图；支持 `format: markdown | yaml | timeline | json`。
- `propose`：`from`（非 `goal` 的已有 Fact ids）+ `description` 或 `intents[]`；超量部分按 Cairn Reason 契约截断，重复 open Intent 自动合并。
- `claim` / `heartbeat` / `release`：管理 Intent 认领与心跳租约。所有非自身工具活动也会自动为当前 worker 的认领续心跳。
- `conclude`：`intentId` + 增量 `description`；若已有高度一致的 Fact，直接复用该 Fact 并追加来源，避免重复节点。
- `record_fact`：登记增量确认事实（内部仍挂到一条已结论探索边，保证因果图无孤儿 Fact）。
- `complete`：用 `from` 证据 Fact ids 与 `description` 建立唯一的 `to="goal"` 完成边，项目进入 `completed` 硬停止。
- `reopen`：仅在 `completed` 时可用，按 Cairn 规则移除旧完成边、追加纠错 Fact 和 `external_feedback` 已结论 Intent，恢复 `active`。在已完成项目上误调用探索类 action 时，错误信息会直接提示使用 `reopen`（无需再 `observe` 一圈）。

## 配置在哪里改

插件未导出强制设置表单 schema，参数在 `cordis.patch.yml`（或 profile 更高优先级的同名行覆盖 patch）的 `id: cairn-blackboard` 行 `config` 中调整：

- `dataDir`：黑板文件目录，默认留空使用 `~/.dsh/cairn-boards`；
- `intentTimeoutMs`（默认 180000）/ `reasonTimeoutMs`（默认 120000）：Intent 与 reason 租约超时；
- `autoToolFacts` / `autoLeadIntents` / `autoConcludeSubagent`：自动登记、线索派生与子代理自动收口开关；
- `excludeTools`（额外排除子串）与 `allowTools`（若需把内置默认排除的某些回执类工具重新纳入）。

注意：DSH 同名行覆盖会替换**整个** `config` 对象，因此覆盖时请写全要保留的键。详细字段表见项目根目录 `README.md` 第 4 节。

## 停用与卸载行为

关闭该插件开关后：自动工具/子代理登记、模型上下文注入、`cairn_board` 工具与 `/cairn` 命令立即停止；**已经生成的 `board.json`、`graph.yaml`、`timeline.md`、`board.html` 和 `artifacts/` 文件原样保留在磁盘上**，不会被删除。

## 边界说明

- 进程外 CLI（`local: false` 外部 harness 子代理）**内部**自行执行的工具不经过 DSH `ctx.tools`，Host 无法逐条拦截；插件通过 `subagent/start` / `subagent/end`、任务 Intent、最终报告 Fact 和来源落盘补齐。
- `project.reason` 是软协调租约（与 Cairn Server 一致），不阻止非持有者提交 `complete`；首个成功的 active→completed 写入生效。
- 持久化位于插件自有数据目录，不向 Session 日志写入自定义事件类型（避免破坏重放）；模型可见上下文由 DSH 原生 `systemPrompt.context` 持久化机制进入会话。
