# 验收记录与复现方法

## 1. 参考仓库下载与版本基线

- 代理命令：`git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 clone https://github.com/oritera/Cairn.git cairn-reference` —— 成功。
- 基线提交：`8e7e0ea67552383851dfcabfba0c4e9c8d007878`。
- 本机 DSH：`Runtime.getVersion` 实测 `0.4.0-rc.2`（Desktop ASAR 安装）；插件 `engines.dsh` 为 `^0.4.0-rc.2`（符合官方 prerelease semver 规则）。

## 2. 安装与激活验收（真实 DSH Host）

- `plugin_manager install_bundle` 返回：`application: "applied"`，`enabled: true`，`version: "0.1.0"`。
- `plugin_manager list_bundles` 条目：`name: dsh-cairn-blackboard`，`availability: "profile"`，`installed: true`，`enabled: true`，`source: link:...\dsh-cairn-blackboard`，行 `rowId: "cairn-blackboard"`、`entryId: "include:cairn-blackboard"`，无 `error`。
- `plugin_manager list_plugins`：`include:cairn-blackboard`，`enabled: true`，`fiberPhase: "active"`。
- 安装后当前真实会话立刻出现了：
  - `cairn_board` 工具可调用并返回 Cairn 图快照；
  - 系统/上下文中的 `cairn:protocol` 规则段；
  - 每轮动态更新的 `[Cairn 共享黑板]` 上下文快照（修订号随工具与子代理活动实时递增）。

> 备注：安装时 profile 的 pnpm 输出了一段既存依赖 `cpu-features` 的编译脚本 `Unable to detect compiler type` 警告，但 `install_bundle` 最终 `exitCode: 0`、`application: "applied"`，我们的插件零依赖，未受影响。`Config.listConfigs` 对该行显示 `status: "absent"` 是因为本插件选择不导出 `Config` schema（Host 插件可选导出），在 `apply(ctx, config)` 里用 `normalizeConfig` 做范围/类型归一化；不影响激活。

## 3. 自动化测试（隔离环境，10 组全部通过）

运行命令：

```bash
cd <插件目录>
npm test
npm run check
```

最近一次结果：`tests 10 / pass 10 / fail 0`（6 个测试文件），语法检查通过。额外新增 `ux-review-fixes.test.js`（3 组）覆盖下文独立 UX 评审的修复回归。

| 测试组 | 对应验收标准 | 核心断言（全部通过） |
|---|---|---|
| `scenario-main.test.js` | **主代理独立完成任务** | 首条用户消息自动生成 `origin/goal`；`propose(claim:true)` 认领；外部工具 `alpha_probe` 自动产生带来源/callId 的 Fact；同结果不同 callId 重复执行 Fact 数不变、来源数增加；下一上下文包含新 Fact、Intent 与 `worker="lead"`；`conclude` 增量收口；`write` 结果登记；人类追问自动成 Hint；`complete` 产生唯一 `to="goal"` 边与 `status=completed`；完成后 `propose`/`claim` 被拒（`PROJECT_NOT_ACTIVE`）；`graph.yaml`/`timeline.md`/`board.html` 内容与 `PROJECT COMPLETED` 正确；`/cairn` 与 `/cairn yaml` 输出正确；`reopen` 删除旧 goal 边并建 `external_feedback` 边与纠错 Fact；换独立 `CairnStore` 实例从磁盘重载完全一致；全图 DAG/来源约束不变量通过 |
| `scenario-subagent.test.js` | **主代理派发子代理完成任务** | 3 个本地子代理（含 prompt 先/后于 start 两种时序）+ 1 个无本地 Agent 的 `local:false` 外部子代理都映射到同一根板；子代理 Intent 预认领给子 `worker`、`creator='lead'`；子代理工具 Fact 实时出现在主代理与兄弟代理上下文中（无需子代理结束）；来源记录 `agentId`、标签与 `relatedIntents`；正常结束 `subagent/end` 将子 Intent 收敛到 Fact；子代理自己调用 `cairn_board` 能读到兄弟事实；外部子代理报告 Fact 与 `artifacts/` 长文文件落盘并被来源引用；`aborted` 子代理不伪造成功 Fact 且释放认领供根代理接手；换 `CairnStore` 实例从磁盘重载子代理 Intent/成员/来源不丢失；主代理读上下文引用三个分支 Fact 完成 `to='goal'` |
| `scenario-external-tools.test.js` | **调用外部工具产生新线索** | 完全不调 `cairn_board` 写动作，MCP 风格工具 `mcp__inventory__scan` 的结果自动成为 `finding` Fact，含参数摘要与原文片段来源；其中的 `下一步线索: …` 自动成为 `from` 指向该 Fact 的未认领 `lead` Intent；下一次上下文组装直接包含该 Fact 与 `lead` Intent；模型随后 `claim` 该线索、调后续工具验证（自动写新 Fact）并 `conclude` 收口，最后 `complete` —— 证明记录被后续执行实际读取和利用；噪声/`ok`/无输出/插件自身调用零污染；5 次重复结果只合并来源；3 次相同连接错误合并为一个 `negative` Fact；绕过 `tools/post-execute` 的错误分支经 `tools/result` 同样被捕获；磁盘 `board.html` 包含关键证据 |
| `protocol.test.js` | 生命周期与协议语义 | `goal` 禁止入 `from`、不存在 Fact 404、创建预认领 `creator!=worker` 拒绝；heartbeat 兼 claim/renew；非持有者 claim/release/heartbeat 拒绝；租约懒超时后可接管；release 保留 `last_heartbeat_at`；conclude 允许未认领、保留最终 worker、二次 conclude 409；reason 重复 claim 幂等不刷新时间/trigger；complete 不强制 reason 归属且清 reason；completed 仍可写 Hint、不可改 status；reopen 与 stopped/active 状态机；`propose` 超 `maxIntentsPerReason` 截断并返回 `truncated` |
| `live-regressions.test.js` | 真实运行暴露问题的回归防护 | continuable 子代理无新任务输入的第二 epoch 不新建 Intent，结束汇报只作为来源追加到已有主结论 Fact、不产生重复总结 Fact、无残留认领；严格线索匹配拒绝 `ℹ todo 0`/`category: 'todo'`；加载时清理旧误判自动线索但保留真实线索；黑板自身文件读取与 `plugin_manager` 不污染 Fact；`browser_navigate` 等 JSON 结果输出语义摘要；SVG XML 命名空间 URI 不触发读取线索误判 |

## 4. 真实 DSH 运行时演示（非 mock）

运行根会话：`session-<根会话ID>`（Project `proj_<项目短码>`）。

### 4.1 外部工具自动登记 → 下一步上下文真实读取

- 安装插件后，模型调用 `plugin_manager`、`win_bash` 等工具（**没有**为它们调用 `record_fact`）：
  - 黑板自动写入 Fact（早期示例 `f001`，后续测试执行写入 `f018` 等），来源记录 `tool`、`callId`、`agentId`、`agentLabel`；
  - 紧接着下一轮模型请求携带的自动 `[Cairn 共享黑板]` 上下文中直接出现了这些 Fact 与 `[via 工具 by 执行者]` 标签 —— 由本会话实际收到的 system-reminder 上下文直接证实，而不只是磁盘有文件。

### 4.2 子代理实时共享与最终收口

通过 DSH 原生 `subagent` 工具派出 `runtime-board-validator`（session id `14a7842e-1d68-4629-8df1-eae74c71e285`，provider `spawn`）：

1. `subagent/start` 自动建探索 Intent `i002`（`from=['origin']`、`creator='lead'`），并预认领给子 `worker`（`sub-71e285#71e285`）；该 Intent 立即出现在主代理的实时上下文中（显示为“他人”认领）并出现在子代理自己的上下文中（显示为“你认领中”）。
2. 子代理自行调用 `cairn_board observe` 能读到共享 Origin/Goal 和自己的 `i002`。
3. 子代理调用外部工具 `win_bash` 在插件目录执行 `npm test`（当时 5/5 通过），**明确未调用 `record_fact` 或 `conclude`**：
   - Host 自动把测试输出写成 Fact `f002`（来源 `win_bash#win_bash_0`，执行者 `runtime-board-validator`），自动小步路径 `i003: from=[origin] → f002`；
   - 主代理在下一模型步的自动上下文中直接读到 `f002`（含 `ℹ pass 5` 与 `[via win_bash by runtime-board-validator]`）。
4. 子代理结束：`subagent/end` 把 `i002` 收口到 Fact（`to='f005'`，`worker` 保留子 worker），成员状态写为 `completed`。
5. 随后派出的 UX 评审子代理（`ux-reviewer`）再次在真实 Host 中自动获得共享 Intent（`i027`），其 `read`、`browser_evaluate` 等工具结果同样自动出现在共享板上。

### 4.3 独立磁盘图校验

命令：

```bash
npm run verify:board -- "~/.dsh\cairn-boards\session-<根会话ID>-<哈希>"
```

实测输出摘要（`ok: true`、`errors: []`）：

- `origin`/`goal` 存在、所有 Fact 只有 `{id, description}`；
- 所有 Intent `from` 非空且不含 `goal`、引用的 Fact 存在、`to` 合法；
- 所有非种子 Fact 都有指向它的 Intent（无孤儿节点）；
- 当前成员含多个子代理成员，来源证据在磁盘 `board.json` 完整保留。

### 4.4 可视化与元数据实测

- `board.html` 在真实 Chromium 中打开并检查 DOM：
  - 三栏并排（`x = 28 / 472 / 954`，宽 `428 / 466 / 298`），卡片和分类徽章完整；
  - `horizontalOverflow: false`；`active` 时 `<meta http-equiv="refresh" content="4">`，徽章显示 `active`。
- `icon.svg` 在浏览器中作为 SVG 解码成功：`viewBox="0 0 36 36"`，`getBBox()` 约 `23.8 × 26.1`，8 个图形元素，尺寸在推荐范围内。
- UX 评审子代理实际进入 DSH 插件管理页并打开了 **“Cairn 共享黑板”** 详情页的“概述”标签（验证中文标题、详情文档和按钮渲染生效）。

## 5. 实测中发现并已修复的问题（为什么结果可信）

真实运行不只是走通“快乐路径”，也暴露了隔离测试没覆盖的细节，全部定位并修复后回归测试固化：

1. 中文短结论“自检通过 / PASS / v2.4.0”初版信号分不足被误过滤 → 扩展信号词典（场景一测试锁定）。
2. 上下文首行 worker 显示 sessionId 而 Intent.worker 用 workerKey，导致主代理把自己认领项看成“他人” → 统一 workerKey（场景一断言 `worker="lead"`）。
3. continuable 子代理无新任务的第二 epoch 生成幽灵 open Intent 并把措辞略变的收尾汇报再写成新 Fact → 按新任务输入/runId 判断 + 无 open Intent 时把汇报作为来源附到已有结论 Fact（`live-regressions.test.js` 锁定）。
4. `todo 0`、测试名中的“下一步上下文”、`category: 'todo'` 被误识别为线索 → 线索改为行首锚定 + 必须带分隔符，并在加载时自清理旧误报（已在真实板验证 open 误判清零）。
5. 系统 Thread digest（`source.kind='user'`）被误作人工 Hint、单条 2000 字 Hint 挤占上下文使底部建议被截断 → 排除 `[Thread digest:` 前缀并做单行有界摘要，重载后真实上下文 Hints=0 且底部“当前态势建议”完整显示。
6. `w3.org` XML namespace 触发 SVG 读取线索、JSON 返回值只显示工具摘要句 → 过滤 `w3.org` 并合并结构化 `result.value` / `valueText`（且只对短回执/valueText 合并，避免把 `write/edit` 的全量 before/after 拼进上下文）。
7. 初版 `classifyToolName` 虽把 `DEFAULT_EXCLUDE` 标为 `kind='excluded'`，但 `analyzeToolOutcome` 漏了 `kind==='excluded'` 分支，导致 `history_read` 等排除工具仍被打分 → 已补分支并有 `allowTools` 白名单恢复机制与测试。
8. 串行重载纪律：当把 `plugin_manager set_plugin` 与 `cairn_board` 放在同一批并行工具调用里时，`cairn_board` 恰在 fiber 重组窗口报一次 `unknown tool`；改为串行执行后稳定恢复。使用说明中已提示修改本地链接代码后单独调用 `set_plugin` 重载。

## 4.5 独立 UX 评审 → 修复 → 浏览器复测闭环

按 `dsh-doc` 的验证规范调用了一个独立 UX 评审子代理。它实测了插件管理页、详情概述页与 `board.html`，给出了 WCAG AA 对比度通过等结论，同时指出 4 个“必须修”问题。我们全部修复并在真实 Chromium 中复测：

1. **`board.html` 首屏层级与标题**：
   - 原问题实测：header 高 `721px`，origin/goal 在页头与 Facts 栏重复渲染，第一条真实 Fact 在 `y=3047px`；标题是半截 URL。
   - 修复后实测：`headerHeight = 147px`，第一条 Fact `firstFactY = 255px`；origin/goal 仅在页头 `<details class="ov">` 折叠条各保留一份，Facts 栏只渲染增量 Fact；页面标题为 `Cairn 黑板 · 任务 3fde872bc5`。
2. **4 秒 `<meta refresh>` 清空筛选与展开**：
   - 已移除 `<meta http-equiv="refresh">`；`active` 下用脚本刷新，`stopped` 显示 `已停止（status=stopped），不自动刷新`，`completed` 显示 `已完成，停止自动刷新` 且无定时器。
   - `file://` 模式实测：设置 `#filter = "Cairn"` 并展开 `src-f001`、移开输入焦点，跨过 5.2s 刷新后读取 `afterReloadFilter: "Cairn"`、`srcF001Open: true`。
   - `http://` 模式实测：设置 `window.__cairnMarker = 'keep-marker'` 与筛选 `"win_bash"`，随后真实工具使修订号从 `#158` 更新到 `#159` 并发生卡片 DOM 局部替换，5.2s 后读取 `revNow: "修订 #159"`、`noFullReload: true`（`window` 标记仍在）、`filterValue: "win_bash"`、`visibleIntents: 14`。测试后临时 HTTP 服务器与标签页均已关闭清理。
3. **元数据入口指引与英文文档**：`zh.json` / `en.json` 描述均补充 `/cairn`、`board.html` 与“停用即停止登记/注入、本地文件保留”；`en.json` 指向新写的英文 `docs/DETAIL.en.md`，`zh.json` 指向补充了配置路径与筛选说明的 `docs/DETAIL.md`。
4. **UI 回执与元工具噪音**：纯 UI 浏览操作工具（`browser_click/hover/press/type/scroll/snapshot/find/tabs/screenshot` 等）、`history_read`/`history_search`、`plugin_manager`、`cordis_inspect` 默认排除（`allowTools` 可恢复）；只有“Evaluated expression…”空回执的 `browser_evaluate` 跳过；真正返回 `valueText` 的 `browser_evaluate` 在 Fact 里带上 `结果: {...}` 实际值（已在真实上下文 `f066/f067/f070` 验证）。
5. **反馈与路径细节**：`observe` 的 Markdown/YAML/Timeline/JSON 均含完整文件路径；`ok:false` 含 `status`/`revision`；`completed` 后误调 `propose` 直接提示用 `reopen`；空池 `claim` 说明占用或已收敛可能；`/cairn help` 与未知参数给用法和 `file:///` 链接。

## 6. 复现时如何快速判断三场景都成立

1. 跑 `npm test` 与 `npm run check`（隔离三场景 + 协议边界）。
2. 在已安装插件的 DSH 新会话里依次执行 README 第 6 节的手动三场景，每个场景执行后用：
   - 模型调用 `cairn_board action="observe"`；
   - 人类输入 `/cairn`；
   - 或浏览器打开输出中 `board.html`；
   三种视图读的是同一份 `board.json`，可交叉核对。
3. 对任意一个生成的黑板目录执行 `npm run verify:board -- <目录>`，确认 `ok: true`。

## 5. 原生「黑板图」（ARTEX 风格可拖动因果图）实机验收（v0.2.0）

参考源：`ARTEX 仓库 web/src/components/exploration-graph.tsx`（React Flow 分层 DAG、Dify 风格卡片、关系配色、保留 `prevPos` 防轮询打断、右侧 Sheet 详情抽屉与 MiniMap）。实现形式：DSH 原生 Client 半端（`client.js`，`window.__ModuleLoader__.load` + `React.createElement`，零外部打包依赖）+ Host `ctx.connection.fetch.register('/api/cairn-blackboard/graph')` HTTP 路由 + 本地 `board.html` 同款图引擎。

- **自动化测试**：`npm test` 扩展为 14 组全部通过（新增 `graph-view.test.js` 覆盖 facts/cairn 双模型、隐藏已收敛意图重连、环安全分层布局、HTTP API 的 CORS/鉴权透传/`unchanged` 短路/子会话根归属/实时地址回填、`package.json` `./client` 导出）。
- **实机加载**：重载 `include:cairn-blackboard` active 后，DSH 前端组合包自动纳入 `dsh-cairn-blackboard/client.js`，左侧主导航出现固定行「黑板图」（含 SVG 网络图标），控制台无 Cairn 报错；HTTP API 裸 curl 无凭证返回 `401`（验证 DSH 鉴权生效），Web 页面内同源请求返回 `200 ok` 和 5 块黑板。
- **原生主面板实测**：
  - 默认「只看 Fact」渲染 `75` 张卡片、`77` 条带箭头彩色路径连线；顶栏显示 `completed`、项目短码、`73 Facts · 72 Intents`；
  - 拖动 `#f002` 卡片：节点 `left` 按缩放系数实时改变、相连 SVG 曲线 `d` 同步更新、`localStorage` 写入 `manualPos`，等待 >2.7s 轮询周期后手动位置保持不变（不被重置）；单击卡片打开右侧详情抽屉（含完整内容、可追溯来源与上下游关联节点）；
  - 切换「Fact + Intent」：卡片增至 `147` 张，出现 `#i...` 蓝色 Intent 节点卡；下拉切换至 ARTEX 任务会话黑板显示其 `2 Facts · 0 Intents`，再切回并点「自动整理」恢复整洁布局；
  - 点击左侧「黑板图」切回对话 Hero 页，再点开已有会话「在 dsh 中实现 Cairn 风格共享黑板插件」，点会话标题旁「黑板图」按钮：成功直达图主面板、自动选中该会话的 `✓ 原话：https://github.com...` 黑板并渲染 `75` 张卡。
- **浏览器在线图页实测**：打开 `http://127.0.0.1:17201/api/cairn-blackboard/graph?board=...` 渲染 `75` 卡、`77` 线，右上角绿灯 `实时已连接 · 修订 #168`，下拉框列出 5 块黑板，控制台零报错（已用 `<link rel="icon" href="data:,">` 消除 favicon 404）。
- **本地 `file://` 实测与鉴权边界**：双击 `board.html` 立即用内嵌 JSON 渲染全部节点与连线、拖动正常；由于 DSH 精确 Fetch 路由强制 `peer.principal.kind === 'owner'`，跨源 `file://` 请求无凭证时显示离线快照状态，并显示「点此打开在线实时图 ↗」链接一键跳转到已登录的 HTTP 实时图页。
