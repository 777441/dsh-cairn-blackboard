# 架构映射与实现方案：Cairn → DSH 插件

本文以 Cairn 当前拉取版本（`8e7e0ea`）的实际代码和 DSH `0.4.0-rc.2` 的实际源码/运行时契约（`cordis_inspect` 核实）为依据，记录设计取舍和协议差异。

## 1. 从 Cairn 源码提炼的真实模型（不是直觉名词）

Cairn Server 的 Pydantic/SQLite 模型只有四类核心对象：

1. **Project**：`{id, title, status: active|stopped|completed, bootstrap_enabled, created_at, reason}`。
   - `reason` 是项目级单飞规划租约 `{worker, trigger, started_at, last_heartbeat_at}`（DB 存四个扁平列）。
   - `status` 状态机：`active ↔ stopped`；`active → completed`（只能通过 complete）；`completed → active`（只能通过 reopen）。
2. **Fact**：严格只有 `{id, description}`。特殊 id 为 `origin` 和 `goal`，普通 id 为 `f001…`。
   - 普通 Fact 只在探索结论 `conclude` 或纠错 `reopen` 时诞生；`complete` **不新建 Fact**，而是建一条 `to="goal"` 的完成边。
   - Fact 只增不改；状态变化通过追加新的负向/更新 Fact 表达（例如“连接已断开”是另一条 Fact）。
   - **`finding` 不是数据表或模型**：README 里的 finding 在自然语言中指已确认发现，协议里统一是 Fact；负结论同样是 Fact。
3. **Intent**：`{id, from: string[], to: string|null, description, creator, worker: string|null, last_heartbeat_at, created_at, concluded_at}`。
   - 它是 **Fact 超边**：多个 `from` 源 Fact 指向一个探索方向，结论落到一个 `to` Fact（或特殊 `goal`）。
   - 三态由 `to` 和 `worker` 派生：
     - `to=null, worker=null`：未认领 open（待办）；
     - `to=null, worker!=null`：已认领 working（进行中）；
     - `to!=null`：已结论（concluded）。`conclude` 后 `worker` **永久保留最后产出者**，`last_heartbeat_at` 与 `concluded_at` 刷新。
   - `create_intent` 若创建时指定 `worker` 则必须 `worker === creator`；但通过先创建（`worker=null, creator=父代理`）再 `claim`（`worker=子代理`），可以合法得到 `creator` 与 `worker` 分离的边。
   - `heartbeat` 身兼 claim 与 renew：先懒清理超时 claim，若未认领或归本人则写入/刷新；他人持有未超时返回 409。
   - `conclude` 允许对未认领 open Intent 直接提交；已结论后任何 heartbeat/release/conclude 都 409。
   - `release` 清空 `worker` 但保留 `last_heartbeat_at`。
4. **Hint**：`{id, content, creator, created_at}`，图外旁注；三种项目状态下都可写；无消费游标，每次快照全量广播给读者，下一次读图吸收。

关键因果约束：
- `from` 至少 1 个已存在 Fact id，**禁止包含 `goal`**（否则 400）。
- 普通 `conclude` 的 `to` 是新建的 Fact（我们的插件为满足用户“避免同一内容反复登记”的要求做了一个明确扩展：若新结论与既有 Fact 高度相似，则复用既有 Fact id 作为 `to` 并追加来源——这仍形成合法多源图，不产生重复节点，也不引入环，因为后续 Intent 仍只能引用已存在的 Fact 且 `goal` 不在 `from`）。
- 超时清理是**懒执行**（`expire_workers` / `expire_reason_leases`），不是后台扫表定时器；读取/导出/写操作前执行。
- `reason` 租约规则：同 worker 重复 claim 幂等返回旧值，**不刷新时间、不改 trigger**；未持有时 heartbeat 报 409；他人 release 报 409；超时懒清空。
- Server 层面 `create_intent` 与 `complete` **不要求**持有 `reason` 租约；完成采用“首个成功提交 active→completed 者获胜”，后来者因状态非 active 被拒绝。
- `complete`：建 `from=证据, to='goal'`、`concluded_at=now`、`creator=worker` 的已结论 Intent，`status=completed`，清 `reason`（Cairn SQL 不清其他 open Intent 的 `worker`，靠非 active 写保护和 Dispatcher 取消阻止它们继续写）。
- `reopen`：要求恰好一条 `to='goal'` 边，取其 `from`，删除该完成边，新建一个纠错 Fact 和一条 `description="external_feedback"`、`from` 为原证据、`to` 为新 Fact 的已结论 Intent，清 `reason`，`status='active'`。

Dispatcher 侧（`dispatcher-design.md`、`contracts.py`、`reason.md`）：
- 三类任务：**bootstrap**（初始态直接尝试解决，主阶段成功给 Fact + complete，超时/解析失败进入同 session 的 `bootstrap_conclude` 只落 Fact 不 complete）、**reason**（读全图判断是否 complete 或 propose 新 Intent / 合法 noop；没有 conclude 收尾；输出超 `max_intents` 默认 3 时**静默截断**）、**explore**（认领单一 open Intent 执行，产出增量结论 Fact，超时可同 session 二阶段收尾）。
- `ReasonCheckpoint` 在 Fact 数增长、Hint 数增长、或 open intents 从 >0 变 0 时触发新一轮 Reason；新 Intent 产生本身不立刻触发 Reason，避免规划自激。
- 协调方式是 **Stigmergy**：Worker 之间不依赖直连消息传事实，而是共享同一张图与项目工作文件；每个 Worker 任务用新会话，记忆跨任务传承靠黑板图和共享文件。
- 导出给模型看的 YAML 只有 `project{title,origin,goal,bootstrap_enabled}`、`hints[{content,creator,created_at}]`、`facts[{id,description}]`、`intents[{from,to,description,creator,worker,created_at,concluded_at}]`；协调租约字段故意不进图快照（避免模型把锁状态当成客观事实推理）。

## 2. DSH 实际可用的原生接口（0.4.0-rc.2 已核实）

| DSH 接口 | 已核实契约 | 本插件用途 |
|---|---|---|
| `ctx.tools.register(tool)` | 裸 `ToolDefinition` 的 `parameters` 是原生 JSON Schema；`output:{schema, render}` 必填；`execute` 返回 JSON 值而非 `{content}`；返回 disposer | 注册 `cairn_board` |
| `tools/result` 事件 | `emit` 模式，参数 `(exec, result)`；`exec.name`（不是 `toolName`）、`exec.arguments`（对象）、`exec.agent?.session`、`exec.callId`；覆盖所有最终分支，包括绕过 `tools/post-execute` 的未知工具/预检失败 | **唯一工具结果自动观测点**，只读不改结果，不干扰其他插件 |
| `session/event` 事件 | `emit` 模式 `(session, event)`；`user/message` 带 `source.kind`，`tool/call` 带 JSON 字符串参数 | 首条真实人类输入初始化 origin/goal，后续人类输入自动成 Hint；捕获委派任务 prompt 队列 |
| `agent/created` | `serial` `(payload:{agent})`；本地 Agent（含子代理）触发，`agent.session.header` 有 `origin:'subagent'`、`parentSession` | 提前建立成员与根黑板归属；加载已完成会话上下文 |
| `subagent/start` / `subagent/end` | `emit`；`info:{runId, provider, parentSessionId, id, local}`；`end` 另有 `stopReason`、`lastAssistantMessage`；连 `local:false` 外部子代理也成对发射 | 子代理任务建 Intent 预认领、结束收口/释放、外部子代理归属映射 |
| `ctx.subagents.rootOf(agent)` | 返回 live 子代理树共享的根 `Agent`；普通 session fork 返回自身；非驻留或替换实例可能抛错 | **黑板归组主键 = 子代理树 root session id**；失败回退 `header.parentSession` 链和持久 `index.json` |
| `ctx.systemPrompt.section` / `.context` | 静态/动态提示贡献；`PromptContext.text` 是同步函数，`AssembleContext` 含 `session` 和 `agent`；动态 context 每次组装与 admission refresh 重读并以原生 user 上下文快照写入会话历史 | 静态 OODA 协议规则 + 每次模型调用同步读到最新图快照（天然走 DSH 会话持久化，不碰自定义事件类型） |
| `ctx.commands.register` | 原生斜杠命令 `{name, description, input, handler(invocation) -> {kind:'success', text}}` | `/cairn` 人类直接查板 |
| `ctx.subagents.rootOf` vs `ctx.agentTeams` | `agentTeams` 基于 Lead Session 日志、需先启用 Team 模式，任务模型无 `from/to` 因果超边 | 不把 `agentTeams` 或全局 `task_board` 当作事实因果图本体；保持 Cairn 图模型独立且对所有普通会话可用（不依赖 Team 开关） |

## 3. 模块映射表

| Cairn 概念/职责 | 本插件实现位置 | 说明 |
|---|---|---|
| Server 协议真相源 + 图一致性校验 | `src/graph.js` + `src/store.js` | 所有写操作经纯函数状态机校验 `from`、状态、认领者、超时；返回结构化错误 |
| Project 与 `origin`/`goal` | `createProject` + `deriveOriginGoal`（`index.js`） | 以子代理树 root session id 派生 `proj_<hash10>`；`origin` 为工作目录与初始输入摘要（≤280 字），`goal` 保留用户完整目标与验收段（≤1800 字，避免截丢验收条件） |
| Fact 三原语 | `facts` 数组（原生 `{id,description}`）+ `meta.factMeta` / `meta.sources` | `meta.factMeta.category` 做展示分类（`fact/finding/result/negative/feedback`），来源（工具名、`callId`、`agentId`、标签、参数摘要、片段、`artifactPath`、`relatedIntents`）存 `meta.sources[fid]` |
| Intent（探索/线索/待办） | `intents` 数组（原生 Cairn 字段）+ `meta.intentMeta` | `category: todo|lead` 区分普通待办与线索方向；`taskType: bootstrap|reason|explore` 记录阶段语义；`observedFactIds` 关联沿途工具事实但不粗暴提前关闭大方向 |
| Hint | `hints` 数组 | 后续真实用户消息（排除 `[Thread digest:` 等系统合成摘要）自动写 Hint；`hint` 动作手动写 |
| `reason` 租约与懒超时 | `expireLeases`、`reasonClaim/Heartbeat/Release` | 读取上下文、读图、写操作前懒过期；Intent 心跳由工具活动自动节流续约 + 手动 `heartbeat` |
| Dispatcher 控制面（唯一协议写入者） | Host 插件控制器 + `store.mutate` | 模型与 Worker 不直接编辑 JSON 文件或改内存；外部工具结果由 Host 钩子直接转化为受控协议写入 |
| OODA（Observe / Orient / Decide / Act） | `cairn:protocol` + `toContextText` + `cairn_board` | 每次组装给当前 worker 提供 Orient 态势与下一步建议；propose/claim/conclude/complete 对应 Decide/Act 的结构化收口 |
| Bootstrap / Reason / Explore 三任务 | 根代理首轮直接探索 = Bootstrap；态势变化后的 `reason_claim` + `propose`/`complete` = Reason；子代理或主代理认领单个 Intent 执行 = Explore | DSH 主代理本身具备持续工具循环，不强行把 DSH 进程替换成外部一次性 CLI；子代理结束默认作为一次 Explore 收口 |
| 图快照文件与持久化 | `src/export.js`、`src/store.js` | `graph.yaml`（供人/外部读）、`timeline.md`、`board.json`、自动刷新 `board.html`、`artifacts/` 长文落盘引用 |

## 4. 运行流程详解

### 4.1 树归属与身份

```text
Root session S_root (label="lead", workerKey="lead")
 ├─ Subagent session C1 (parentSession=S_root, origin="subagent")
 │    label = subagents.namesOf(agent).self（不可用时取委派 name 或短 id）
 │    workerKey = "<label>#<sessionId后6位>"   ← 防不同父代理下同名 agent-1 冲突
 ├─ Nested child C1a (parentSession=C1, origin="subagent")
 │    rootOf(C1a) → S_root → 同一张图
 └─ External child E1 (local:false, 无本地 Agent/Session)
      subagent/start 的 parentSessionId 写入 parentOverrides + index.sessions → 解析到 S_root
```

- `rootId` 解析顺序：`subagents.rootOf(liveAgent)` → 内存成员/父链映射 → live Session header 链（仅 `origin==='subagent'` 或 `parentOverrides` 跟随，普通 fork 独立成根）→ 持久 `index.json` → 扫磁盘 `board.meta.members`。
- `workerKey` 一旦写入成员表不变，保证 claim、heartbeat、conclude、提示上下文首行一致。这解决了测试中抓到的“上下文把 sessionId 当 worker、导致主代理误认自己的 Intent 是他人认领”的问题。

### 4.2 自动工具回写管线

`tools/result(exec, result)`（同步回调，内部立即同步更新内存，异步原子落盘）：

1. 过滤：`cairn_*` 自身工具、`delegation` 工具（由子代理生命周期处理）、`plugin_manager`、无 `exec.agent`、读黑板自身 `dataDir` 的 I/O、用户配置的 `excludeTools`。
2. 提取文本：合并 `result.error.message`（与 content 去重）、`content` 文本块以及结构化 `result.value` JSON；去 ANSI、截断长 base64；参数与 JSON 中的 `password|secret|token|api_key|cookie|authorization` 值替换为 `***`。
3. 信号评分：文件改动（mutator）基础分高；shell/MCP/外部插件工具基础 2 分，按长度、URL（排除 `w3.org` XML 命名空间）、IP:port、flag、`PASS`/“自检通过”/版本模式、错误关键词加分；`read` 类工具阈值更高。低信号、`ok`/`(no output)` 噪声直接跳过（可选在 `meta.receipts` 记跳过原因）。
4. 去重：先按 `callId` 幂等忽略重复事件；再对结论做归一化哈希 + 词/CJK 二元组 Jaccard 相似度（默认阈值 0.88）：
   - 命中既有 Fact → 不新建 Fact、也不新建自动工具 Intent，仅向 `meta.sources[fid]` 追加这条新来源佐证（上限 24 条/节点）；
   - 未命中 → 调 `recordFactStep`：选 `from`（优先当前 worker 已认领 Intent 的 `from`；其次相关 open Intent 的 `from`；其次语义相关最近 Fact；兜底 `origin`），建一条精炼描述的自动已结论 Intent 指向新 Fact，保证每个非种子 Fact 都挂在因果图里且只指向历史已有 Fact（图保持 DAG，普通 `to` 不回指 `goal`）。
5. 线索派生：只有匹配显式锚定格式 `^(下一步线索|下一步|TODO|待办|建议验证|…)\s*[:：-]\s*内容` 的行才提取为 `lead` Intent；错误派生仅限网络拒绝/超时/HTTP 5xx/401/403 等阻塞错误，且受 `maxLeadIntents` 与 open Intent 去重约束。版本升级加载时会自动清除旧规则误生成的未认领自动线索。

**为什么中途工具结果不直接关闭已认领的大方向 Intent？**
一个子代理或主代理认领的探索方向可能要执行多步工具。如果每次工具结果都 `conclude` 认领的 Intent，会在第一步 `ls` 或第一次请求后就宣布探索完成。因此插件把沿途发现写成已结论的小步探索边（Fact 即时可见、可被他人复用），同时在认领的大 Intent `meta.intentMeta.observedFactIds` 记录这些事实；当该方向最终有定论时，由 `cairn_board conclude` 或 `subagent/end` 正式收口该大 Intent。既满足“关键线索实时登记共享”，又保留 Cairn 一个探索 Intent 对应一次方向性探索结论的语义。

### 4.3 子代理生命周期（含 continuable 与串行化）

同一根板的 `user/message`、`subagent/start`、`subagent/end` 处理放进**同一个 per-root 串行 Promise 链**，消除 prompt 提交、start、end 交错的竞态：

- `subagent/start`：
  - 记录 `childSessionId → parentSessionId` 和根映射，注册成员；
  - 判断 `hasNewTaskInput`：首次见该子代理、父代理有新的委派工具调用参数、或子会话出现了 `seq` 更新的用户任务消息；
  - 若已有该子代理的 open Intent（例如重复通知/续跑同一任务），复用并刷新 heartbeat/`runId`；
  - 若有新任务输入且无 open Intent：从父 worker 当前认领方向选 `from`，以 `creator=父 worker, worker=null` 创建 open Intent，再以子 worker `claim` 得到 `worker=childWorker`（满足创建时 worker 规则又保留 creator≠worker 血缘）；记录 `runId`、`childSessionId`。若子 prompt 尚未落日志，先建 `provisionalTask=true` Intent，prompt 到达的 `session/event` 立即把描述更新为真实任务；
  - **无新任务输入的后续 epoch**（continuable 子代理收尾/通知触发的第二 run）：不新建幽灵 Intent。
- `subagent/end`：
  - `completed` 且仍有 open 所属 Intent：取 `lastAssistantMessage` 精炼为 ≤850 字增量结论，完整原文落 `artifacts/`；调用 `concludeIntent`（若与子代理刚自动写入的工具 Fact 相似则复用该 Fact），并释放该次运行残留的其他认领；
  - `completed` 但没有 open Intent（例如子代理已自行 `conclude`，或上文的 epilogue 第二 epoch）：找到该子代理最近一条**非工具自动小步**的结论 Intent，把补充报告作为 `kind:'subagent-final-report'` 来源追加到它的 Fact 上（已有 artifactPath 引用），**不再制造第二份换措辞的总结 Fact**；只有该子代理从未产出过 Fact 时才兜底 `recordFactStep` 一次；
  - `aborted`：释放 open 认领（不伪造成功 Fact），写协调 Hint 告知其他 Worker 该方向已被释放；
  - `error` / `max-tokens` / `refusal`：释放认领，写协调 Hint；若留有实质总结文本则记录为 `negative` Fact（供后续 Reason 吸收或换方向）。

### 4.4 收敛与停止链

- 模型每次 `complete`：`from` 必须引用现有非 `goal` Fact 并说明为何满足验收，`to='goal'`，`status='completed'`。
- `completed` 后：
  - 静态协议段与动态快照明确提示“停止探索、基于引用 Fact 输出最终回答”；
  - `propose/claim/heartbeat/release/conclude/record_fact/complete/status` 以及自动工具回写全部被 `status !== 'active'` 拒绝或短路（符合 Cairn 非 active 写保护；Hint 与 observe 仍可用，reopen 可纠错）；
  - DSH 既有的子代理完成通知与本轮最终回答流程自然结束，不另外写定时唤醒循环（避免 Cairn 无预算上限时 open Intent 重试导致的死循环）。

## 5. 持久化一致性与 DSH Session 日志原则

DSH 实践原则指出“会话日志是模型所见的真相来源，插件内存只是派生缓存”。本插件这样对齐：

- 不调用 `session.append` 追加任何自定义事件类型（自定义非 `ignorable` 事件会导致 Session 无法重开）。
- 模型实际看到的黑板内容，每次由 `systemPrompt.context` 从内存中的当前图同步计算；DSH 原生机制会把变化后的运行时上下文以持久化 `user` 上下文消息记入 Session 日志，并在压缩后的下一轮重新组装最新黑板。因此**重启/恢复会话后，黑板不依赖旧内存**，会从 `~/.dsh/cairn-boards` 重新加载，并以最新上下文快照重新进入模型历史。
- `board.json` 是图的完整持久副本，采用临时文件 + 原子 rename（Windows `EPERM` 时删除替换重试），同一板的写任务串行入队，防止旧快照覆盖新快照。插件卸载清理函数会先 `await api.idle()`（排空生命周期事件链）再 `store.close()` 强制刷盘。

## 6. 安全与去噪边界

- 工具参数序列化时遮蔽 `password/passwd/secret/apiKey/api_key/authorization/cookie/token` 字段；HTML 导出对全部用户/工具文本做 `&<>"'` 转义，不包含任何内联 `<script>`，不会被工具输出里的 HTML/脚本注入。
- `board.html` 是自包含页面（active 时用受控脚本更新并在 file:// 模式通过 `sessionStorage` 保留筛选、展开的 `details[data-k]` 与滚动位置，焦点在筛选框时暂停刷新；所有动态数据均已 HTML 转义，脚本本身不含任何模型/工具字符串），不通过 Host 端口另开 Web 服务，也不 iframe 嵌入 DSH。
