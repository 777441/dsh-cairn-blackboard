// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import os from 'node:os'
import path from 'node:path'
import {
  CairnError,
  addHint,
  appendFactSource,
  checkActive,
  claimIntent,
  claimNextIntent,
  completeProject,
  concludeIntent,
  expireLeases,
  getIntent,
  heartbeat,
  isOpenIntent,
  proposeIntents,
  reasonClaim,
  reasonHeartbeat,
  reasonRelease,
  recordFactStep,
  releaseIntents,
  reopenProject,
  setProjectStatus,
  textSimilarity,
  touch,
} from './src/graph.js'
import { CairnStore } from './src/store.js'
import { registerCairnGraphApi } from './src/http-api.js'
import { analyzeToolOutcome, contentBlocksText, isDelegationTool, summarizeSubagentResult } from './src/analyzer.js'
import { toContextText, toMarkdown, toTimeline, toYamlGraph } from './src/export.js'
import {
  activeClaimIdsForWorker,
  attachObservationsToFact,
  ensureObservationMeta,
  recordObservation,
  shouldPromoteToolResultToFact,
} from './src/observations.js'

export const name = 'dsh-cairn-blackboard'
export const inject = ['tools']

const ACTIONS = [
  'observe', 'propose', 'claim', 'heartbeat', 'release', 'conclude', 'record_fact',
  'hint', 'reason_claim', 'reason_heartbeat', 'reason_release', 'complete', 'reopen', 'status',
]

function num(value, fallback, min, max) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

export function normalizeConfig(raw = {}) {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return {
    dataDir: raw.dataDir ? path.resolve(String(raw.dataDir)) : path.join(dshHome, 'cairn-boards'),
    intentTimeoutMs: num(raw.intentTimeoutMs, 180_000, 5_000, 3_600_000),
    reasonTimeoutMs: num(raw.reasonTimeoutMs, 120_000, 5_000, 3_600_000),
    flushDebounceMs: num(raw.flushDebounceMs, 120, 10, 10_000),
    heartbeatTouchIntervalMs: num(raw.heartbeatTouchIntervalMs, 10_000, 1_000, 120_000),
    maxIntentsPerReason: Math.round(num(raw.maxIntentsPerReason, 3, 1, 10)),
    maxOpenIntents: Math.round(num(raw.maxOpenIntents, 24, 3, 200)),
    maxLeadIntents: Math.round(num(raw.maxLeadIntents, 10, 0, 50)),
    minSignalScore: num(raw.minSignalScore, 4, 1, 20),
    readMinSignalScore: num(raw.readMinSignalScore, 6, 1, 20),
    factDedupeThreshold: num(raw.factDedupeThreshold, 0.88, 0.6, 1),
    intentDedupeThreshold: num(raw.intentDedupeThreshold, 0.86, 0.6, 1),
    factMaxChars: num(raw.factMaxChars, 480, 120, 1200),
    maxLeadsPerTool: Math.round(num(raw.maxLeadsPerTool, 2, 0, 5)),
    autoToolFacts: raw.autoToolFacts !== false,
    toolFactMode: ['selective', 'all', 'off'].includes(raw.toolFactMode) ? raw.toolFactMode : 'selective',
    contextObservationMax: Math.round(num(raw.contextObservationMax, 6, 0, 20)),
    contextHistoryDigest: raw.contextHistoryDigest !== false,
    contextHistoryMaxChars: num(raw.contextHistoryMaxChars, 1400, 0, 6000),
    contextHistoryMaxItems: Math.round(num(raw.contextHistoryMaxItems, 12, 2, 40)),
    autoLeadIntents: raw.autoLeadIntents !== false,
    autoLeadOnError: raw.autoLeadOnError !== false,
    autoInitFromPrompt: raw.autoInitFromPrompt !== false,
    autoConcludeSubagent: raw.autoConcludeSubagent !== false,
    autoSubagentIntent: raw.autoSubagentIntent !== false,
    enableCommand: raw.enableCommand !== false,
    contextMaxFacts: Math.round(num(raw.contextMaxFacts, 16, 4, 80)),
    contextMaxIntents: Math.round(num(raw.contextMaxIntents, 14, 4, 60)),
    contextMaxHints: Math.round(num(raw.contextMaxHints, 8, 1, 30)),
    contextMaxChars: num(raw.contextMaxChars, 6800, 2000, 30000),
    excludeTools: ['plugin_manager', 'cordis_inspect', ...(Array.isArray(raw.excludeTools) ? raw.excludeTools.map(String) : [])],
    allowTools: Array.isArray(raw.allowTools) ? raw.allowTools.map(String) : [],
    includeOnlyTools: Array.isArray(raw.includeOnlyTools) ? raw.includeOnlyTools.map(String) : [],
  }
}

function jsonClean(value) {
  return JSON.parse(JSON.stringify(value))
}

function firstLine(text, max = 40) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const goalLine = lines.find(l => /^(?:[-*]\s*)?(?:目标|任务|Goal|Task)\s*[:：]\s*\S/i.test(l))
  const candidate = goalLine || lines.find(l => !/^(?:原话\s*[:：]\s*)?https?:\/\//i.test(l)) || lines[0]
  return (candidate || 'Cairn 探索任务').slice(0, max)
}

function deriveOriginGoal(prompt, cwd) {
  const text = String(prompt || '').trim()
  const short = text.slice(0, 280)
  const goal = text.slice(0, 1800)
  const origin = `工作目录: ${cwd || process.cwd()}\n初始输入与已知起点: ${short || '用户任务'}`
  return { origin, goal: goal || '完成用户提出的任务并给出可验证结果', title: firstLine(text) }
}

function makeToolDefinition(controller) {
  const toolSchemaObject = properties => ({
    type: 'object',
    additionalProperties: false,
    properties,
    required: ['description'],
  })
  return {
    name: 'cairn_board',
    description: [
      'Cairn Fact–Intent–Hint 共享黑板（整棵子代理树共享，Host 已自动登记外部工具关键结果与子代理事实，无需重复手抄）。',
      'action=observe 读图；propose 声明探索方向（from 引用已有 Fact，排除 goal）；claim/heartbeat/release 管理 Intent 认领与租约；conclude 用增量确认结果收口一个 Intent 为 Fact（重复结论自动合并并追加来源）；',
      'record_fact 登记需单独确认的增量事实；hint 添加人类/策略旁注；reason_claim/reason_heartbeat/reason_release 协调单项目规划租约；complete 用 from 证据 Fact 建立 to=goal 完成边；reopen 纠错重开；status 切 active/stopped。',
      '工具与子代理产生的新 Fact/线索会自动出现在后续步骤的上下文里，必须先吸收再决定推进方向。',
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: '协议动作；日常查看用 observe。' },
        board: { type: 'string', description: '可选：指定根会话 ID 查看另一块黑板；默认当前子代理树所属黑板。' },
        intentId: { type: 'string', description: '目标 Intent ID（i001…）；claim 省略时认领最早可认领待办，heartbeat/release 省略时作用于本人全部认领。' },
        from: { type: 'array', items: { type: 'string' }, description: '源 Fact id 列表（如 ["f003"]）；必须已存在且不能包含 goal。' },
        description: { type: 'string', description: 'Intent 探索方向、conclude/record_fact 增量确认结论、complete 完成理由或 reopen 纠错说明。' },
        intents: {
          type: 'array',
          items: toolSchemaObject({
            from: { type: 'array', items: { type: 'string' }, description: '源 Fact ids；默认 ["origin"]' },
            description: { type: 'string', description: '独立、非重叠的高价值探索方向' },
          }),
          description: 'propose 批量提案；超过 maxIntentsPerReason 的部分按 Cairn Reason 契约截断。',
        },
        claim: { type: 'boolean', description: 'propose 后是否立即由本人认领新建的 Intent。' },
        category: { type: 'string', enum: ['fact', 'finding', 'result', 'negative'], description: 'record_fact/conclude 的展示分类标签（不改变 Cairn Fact 结构）。' },
        content: { type: 'string', description: 'hint 动作的提示内容。' },
        trigger: { type: 'string', description: 'reason_claim 的触发原因（如 new_fact、open_intents_empty）。' },
        status: { type: 'string', enum: ['active', 'stopped'], description: 'status 动作目标状态；stopped 会释放 open Intent 认领并清 reason 租约。' },
        format: { type: 'string', enum: ['markdown', 'yaml', 'timeline', 'json'], description: 'observe 输出格式，默认 markdown。' },
        includeConcluded: { type: 'boolean', description: 'observe markdown 是否列出最近已结论 Intent。' },
        worker: { type: 'string', description: '仅供无 exec.agent 的程序化调用显式指定 worker；普通模型调用自动使用当前会话身份。' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: String(value?.text || JSON.stringify(value)) }],
    },
    isConcurrencySafe: () => false,
    timeoutMs: 30_000,
    async execute(args, exec) {
      return jsonClean(await controller.runTool(args || {}, exec || {}))
    },
  }
}

const PROTOCOL_SECTION = `## Cairn 共享黑板（Fact–Intent–Hint 状态空间搜索）

本任务使用 Cairn 黑板协同，而不是无结构的待办清单。整棵子代理树共享同一块黑板，靠读图（Stigmergy）协同。

- 三层原语：Fact 是已确认的客观结论（\`origin\`、\`goal\` 与 \`f001…\`，包含已验证的失败/负结论，只增不改）；Intent 是探索超边/待办方向（\`from=[已有FactId]\` → 执行 → \`to=fNNN\`）；Hint 是人类或协调判断，下一次读图吸收。协议中不存在独立的 Finding 表，线索/发现确认后落为 Fact。
- 两层证据与精炼结论：工具过程输出（文件改动、普通读取、常规命令结果）默认进入插件的 Observation 证据层（\`board.meta.observations\`），实时出现在下方“最近工具观察”里供吸收，**不会把每条工具输出都变成 Fact 卡**；只有明确的关键结论/线索或你通过 conclude、record_fact 提炼的增量结论才成为 Fact。线索/Intent 的 \`from\` 只能引用已有 Fact id（绝不能用 \`o0001\` 观察 ID）。
- 工具结果与下属本地子代理的工具观察由 Host 自动筛选、去重并写入 Observation 或 Fact（含工具来源、callId、执行者），**不要把刚执行过的工具输出再手工抄成 Fact**。方向探索有定论后用 \`conclude\`（intentId + 增量 description）收口为一条精炼结论，Host 会自动把该 Intent 关联的工具观察挂到结论 Fact 的证据来源里。
- 按 OODA 循环推进：
  1. Observe：每步上下文已自动给出最新图快照；需要完整 YAML/来源时调用 cairn_board action="observe"。
  2. Reason（态势变化后）：先判断现有 Facts 是否已满足 goal。满足则 cairn_board action="complete"（from 填证明 goal 的 Fact ids，goal 不能放进 from，并写清完成依据）。未满足且方向不足时，先用 action="reason_claim" 取得单项目规划租约，再 action="propose" 提出至多 maxIntents 个高价值、互不重叠、可并行的 Intent（检查 Open Intents 避免重复覆盖）；propose 后本方 reason 租约会自动释放。
  3. Explore（执行单一方向）：action="claim" 认领未认领 Intent（或执行已派给你的 Intent），聚焦该方向调用工具。工具自动写入的是沿途已验证事实；完成该方向探索后用 action="conclude"（intentId + description）提交**只含最新增量客观结论**的收口 Fact。长原始日志应写文件并在 description 引用路径。无法推进但已充分验证也可 conclude 负结论；放弃或取消的方向用 action="release" 释放认领供他人接手。
- Bootstrap：初始只有 origin/goal 时优先直接冲击目标；若直接验证成功，先确保关键结果已成为 Fact，再 complete。
- 子代理协同：派发子代理时其任务自动成为探索 Intent 并预认领；子代理的工具发现实时进入共享图，结束时最终报告自动收口其 Intent。不要假设子代理会话历史对主代理可见——凡需他人使用的事实必须已在黑板 Fact/Hint 或共享文件中。
- 硬停止：project.status="completed"（出现指向 goal 的完成边）后不再 propose/claim/conclude，直接整理最终回答；若验收反馈指出完成有误，用 action="reopen"（自动追加纠错 Fact 与 external_feedback 边）。项目 stopped 时不启动新探索。
- 人类可直接输入 /cairn 查看黑板；黑板文件（board.json、graph.yaml、timeline.md、自动刷新 board.html）路径在 observe 和 /cairn 输出中给出。`

export async function createCairnController(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  const logger = ctx.logger || console
  const getService = key => {
    try { return typeof ctx.get === 'function' ? ctx.get(key) : ctx[key] } catch { return undefined }
  }
  const sessionsService = () => getService('sessions')
  const agentsService = () => getService('agents')
  const subagentsService = () => getService('subagents')

  const sessionHeaderGetter = id => {
    const s = sessionsService()?.get?.(id)
    if (s?.header) return s.header
    const a = agentsService()?.get?.(id)
    return a?.session?.header || null
  }
  const rootResolver = agent => subagentsService()?.rootOf(agent)

  const store = new CairnStore({
    dataDir: config.dataDir,
    logger,
    intentTimeoutMs: config.intentTimeoutMs,
    reasonTimeoutMs: config.reasonTimeoutMs,
    flushDebounceMs: config.flushDebounceMs,
    rootResolver,
    sessionHeaderGetter,
  })
  await store.init()

  const heartbeatTouchedAt = new Map()
  const trackedMembers = new Set()
  const pendingDelegations = new Map()
  const userMessagesSeen = new Set()
  const eventChains = new Map()
  const lifecycleTasks = new Set()
  let api = null

  function trackTask(promise) {
    const p = Promise.resolve(promise)
    lifecycleTasks.add(p)
    void p.finally(() => lifecycleTasks.delete(p)).catch(() => {})
    return p
  }

  function enqueueSessionWork(key, fn) {
    const prev = eventChains.get(key) || Promise.resolve()
    const next = prev.catch(() => {}).then(fn).catch(err => logger.warn?.(`[cairn] ${key} handler failed: ${err?.message || err}`))
    eventChains.set(key, next)
    trackTask(next)
    return next
  }

  function getSession(sessionId, fallbackSession = null) {
    return fallbackSession || sessionsService()?.get?.(sessionId) || null
  }

  function ownEvents(session) {
    try {
      if (typeof session.ownEvents === 'function') return session.ownEvents()
      if (typeof session.snapshotEvents === 'function') return session.snapshotEvents()
    } catch { /* detached test session */ }
    return []
  }

  function isHumanUserEvent(e) {
    if (e?.type !== 'user/message' || e.data?.source?.kind !== 'user') return false
    return !/^\s*\[Thread digest:/.test(messageText(e.data))
  }

  function userMessagesOf(session) {
    return ownEvents(session).filter(isHumanUserEvent)
  }

  function messageText(message) {
    return contentBlocksText(message?.content) || (typeof message?.content === 'string' ? message.content : '')
  }

  function isSubagentSession(session) {
    const h = session?.header
    if (!h) return false
    if (h.origin === 'subagent') return true
    if (h.parentSession && store.parentOverrides.has(String(h.id || session.id))) return true
    if (h.parentSession && (h.delegationDepth || 0) > 0) return true
    return false
  }

  function findMemberFor(board, sessionId) {
    return board?.meta?.members?.[String(sessionId)] || null
  }

  function workerKeyFor(board, sessionId, rootId) {
    const sid = String(sessionId)
    const root = rootId || board.meta?.rootSessionId
    if (sid === root) return 'lead'
    return findMemberFor(board, sid)?.workerKey || `w-${sid.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`
  }

  function actorFor(board, sessionId, rootId, agentLabel) {
    const sid = String(sessionId)
    const member = findMemberFor(board, sid)
    const workerKey = workerKeyFor(board, sid, rootId)
    return {
      sessionId: sid,
      label: member?.label || agentLabel || (sid === rootId ? 'lead' : sid.slice(0, 8)),
      workerKey,
      isSubagent: sid !== (rootId || board.meta?.rootSessionId),
    }
  }

  function memberLabelFromLive(sessionId, fallback) {
    const agents = agentsService()
    const subagents = subagentsService()
    const a = agents?.get?.(sessionId)
    if (a && subagents?.namesOf) {
      try { return subagents.namesOf(a).self } catch { /* external or non-resident */ }
    }
    return fallback || `sub-${String(sessionId).replace(/[^a-zA-Z0-9]/g, '').slice(-6)}`
  }

  function promptDetails(session) {
    const users = userMessagesOf(session)
    const first = users[0]
    const text = first ? messageText(first.data) : ''
    const cwd = session?.header?.cwd || process.cwd()
    return deriveOriginGoal(text, cwd)
  }

  function seedBoardSync(session, agent = null) {
    if (!session) return null
    const sid = String(session.id || agent?.id)
    const rootId = store.resolveRootSync(sid, agent)
    let board = store.boards.get(rootId)
    if (rootId === sid) {
      if (!board || (!board.meta.initializedFromUser && config.autoInitFromPrompt)) {
        const d = promptDetails(session)
        const hasPrompt = userMessagesOf(session).length > 0
        board = store.seedSync({ rootId, ...d, cwd: session.header?.cwd })
        if (!hasPrompt) board.meta.initializedFromUser = false
      }
    } else if (!board) {
      const childUsers = userMessagesOf(session)
      const task = childUsers.length ? messageText(childUsers[0].data) : `子任务 ${sid}`
      board = store.seedSync({ rootId, title: firstLine(task), origin: task.slice(0, 600), goal: `完成根任务相关探索：${task.slice(0, 400)}` })
      board.meta.initializedFromUser = false
    }
    if (board && sid !== rootId && !board.meta.members[sid]) {
      store.mutate(rootId, b => {
        store.registerMemberSync(b, {
          sessionId: sid,
          parentId: session.header?.parentSession || null,
          label: memberLabelFromLive(sid),
          kind: 'local',
        })
        touch(b)
        return true
      })
    }
    return store.boards.get(rootId)
  }

  async function ensureBoardLoaded(rootId, session = null, agent = null) {
    rootId = String(rootId)
    let board = await store.getBoard(rootId)
    if (!session) session = getSession(rootId)
    if (!board && session) return seedBoardSync(session, agent) || (await store.createIfMissing({ rootId, ...promptDetails(session), cwd: session.header?.cwd }))
    if (board && !board.meta.initializedFromUser && session && rootId === String(session.id)) {
      const d = promptDetails(session)
      if (userMessagesOf(session).length) board = await store.ensureBoard({ rootId, ...d, cwd: session.header?.cwd })
    }
    return board || store.boards.get(rootId) || null
  }

  function chooseFromFacts(board, actorWorker, description = '') {
    const claimed = board.intents.filter(i => isOpenIntent(i) && i.worker === actorWorker)
    if (claimed.length) {
      const ids = [...new Set(claimed.flatMap(i => i.from).filter(id => id !== 'goal'))].slice(0, 4)
      if (ids.length) return ids
    }
    const openUnclaimed = board.intents.filter(i => isOpenIntent(i) && !i.worker)
    let bestIntent = null
    for (const i of openUnclaimed) {
      const score = textSimilarity(i.description, description)
      if (score >= 0.22 && (!bestIntent || score > bestIntent.score)) bestIntent = { intent: i, score }
    }
    if (bestIntent) return bestIntent.intent.from.filter(id => id !== 'goal').slice(0, 3)
    const candidates = board.facts.filter(f => f.id !== 'origin' && f.id !== 'goal').slice(-40)
    let bestFact = null
    for (const f of candidates) {
      const score = textSimilarity(f.description, description)
      if (score >= 0.28 && (!bestFact || score > bestFact.score)) bestFact = { fact: f, score }
    }
    if (bestFact) return [bestFact.fact.id]
    return ['origin']
  }

  function recordReceipt(board, callId, data) {
    if (!callId) return
    board.meta.receipts[String(callId)] = data
    const keys = Object.keys(board.meta.receipts)
    if (keys.length > 500) {
      for (const k of keys.slice(0, keys.length - 500)) delete board.meta.receipts[k]
    }
  }

  function handleToolResult(exec, result) {
    try {
      if (!exec?.agent?.id || !exec.name || String(exec.name).startsWith('cairn_')) return
      const sessionId = String(exec.agent.id)
      const agent = exec.agent
      const session = agent.session || getSession(sessionId)
      let rootId = store.resolveRootSync(sessionId, agent)
      let board = store.boards.get(rootId)
      if (!board && session) board = seedBoardSync(session, agent)
      if (!board) {
        // Cold board load on disk; handle asynchronously without losing this observation.
        trackTask(store.getBoard(rootId).then(loaded => {
          if (loaded) handleToolResult(exec, result)
          else return ensureBoardLoaded(rootId, session, agent).then(() => handleToolResult(exec, result))
        })).catch(() => {})
        return
      }
      const member = board.meta.members[sessionId]
      if (!member) {
        store.mutate(rootId, b => {
          store.registerMemberSync(b, {
            sessionId,
            parentId: session?.header?.parentSession || store.parentOverrides.get(sessionId) || null,
            label: memberLabelFromLive(sessionId),
            kind: session?.header?.origin === 'subagent' ? 'local' : 'root',
          })
          touch(b)
          return true
        })
        board = store.requireBoardSync(rootId)
      }
      const actor = actorFor(board, sessionId, rootId)

      // Heartbeat touch for live worker claims, throttled so reads do not hammer disk.
      const now = Date.now()
      const hbKey = `${rootId}:${actor.workerKey}`
      const lastTouch = heartbeatTouchedAt.get(hbKey) || 0
      if (now - lastTouch >= config.heartbeatTouchIntervalMs) {
        const touched = store.mutate(rootId, b => {
          let n = 0
          for (const i of b.intents) {
            if (isOpenIntent(i) && i.worker === actor.workerKey) {
              i.last_heartbeat_at = new Date(now).toISOString()
              n += 1
            }
          }
          return n
        })
        if (touched > 0) heartbeatTouchedAt.set(hbKey, now)
      }

      board.meta.stats.toolCallsSeen += 1
      if (!config.autoToolFacts || config.toolFactMode === 'off' && !config.autoLeadIntents) return
      const callId = exec.callId ? String(exec.callId) : ''
      if (callId && board.meta.receipts[callId]) return

      const analysis = analyzeToolOutcome(exec, result, { ...config, autoToolFacts: config.autoToolFacts })
      if (analysis.action !== 'fact' && analysis.action !== 'observation') {
        board.meta.stats.noiseSkipped += 1
        if (callId) store.mutate(rootId, b => { recordReceipt(b, callId, { skipped: analysis.reason, at: new Date(now).toISOString() }); return true })
        return
      }

      store.mutate(rootId, b => {
        expireLeases(b, now, config)
        ensureObservationMeta(b)
        if (b.project.status !== 'active') {
          recordReceipt(b, callId, { skipped: `project_${b.project.status}`, at: new Date(now).toISOString() })
          return null
        }
        const activeClaims = b.intents.filter(i => isOpenIntent(i) && i.worker === actor.workerKey)
        const activeClaimIds = activeClaims.map(i => i.id)
        const promote = analysis.action === 'fact' && config.toolFactMode !== 'off' && shouldPromoteToolResultToFact(analysis, config)

        let fact = null
        if (!promote) {
          const obsRes = recordObservation(b, {
            description: analysis.description,
            category: analysis.category,
            tool: exec.name,
            callId,
            agentId: sessionId,
            agentLabel: actor.label,
            sessionId,
            workerKey: actor.workerKey,
            arguments: analysis.argsSummary,
            excerpt: analysis.excerpt,
            isError: analysis.isError,
            relatedIntentIds: activeClaimIds,
            fingerprint: analysis.fingerprint,
          }, { now })
          if (callId) recordReceipt(b, callId, { observationId: obsRes.observation?.id, observationOnly: true, at: new Date(now).toISOString() })
        }

        if (promote) {
          const from = chooseFromFacts(b, actor.workerKey, analysis.description)
          const recorded = recordFactStep(b, {
            description: analysis.description,
            from,
            worker: actor.workerKey,
            creator: actor.workerKey,
            stepDescription: analysis.stepDescription,
            category: analysis.category,
            taskType: analysis.taskType,
            source: 'tool-auto',
            sourceMeta: {
              kind: 'tool',
              tool: exec.name,
              callId: callId || undefined,
              agentId: sessionId,
              agentLabel: actor.label,
              sessionId,
              arguments: analysis.argsSummary,
              excerpt: analysis.excerpt,
              isError: analysis.isError,
              relatedIntents: activeClaimIds,
            },
          }, config)
          fact = recorded.fact
          b.meta.stats.toolFactsPromoted = (b.meta.stats.toolFactsPromoted || 0) + (recorded.deduplicated ? 0 : 1)
          if (!recorded.deduplicated) b.meta.stats.toolFactsAdded += 1
          if (callId) recordReceipt(b, callId, { factId: fact.id, promoted: true, at: new Date(now).toISOString() })
        }

        // Leads must originate from a real Fact id (never an Observation id).
        const nonGoalFacts = b.facts.filter(f => f.id !== 'goal')
        const leadSourceFact = fact || nonGoalFacts[nonGoalFacts.length - 1] || b.facts[0]

        // Attach cross-reference to claimed open intents without closing broad goals early.
        if (fact) {
          for (const open of activeClaims) {
            const im = b.meta.intentMeta[open.id] || (b.meta.intentMeta[open.id] = {})
            im.observedFactIds = [...new Set([...(im.observedFactIds || []), fact.id])].slice(-12)
          }
        }

        const unclaimedLeads = b.intents.filter(i => isOpenIntent(i) && !i.worker && b.meta.intentMeta[i.id]?.category === 'lead').length
        const openCount = b.intents.filter(i => isOpenIntent(i)).length
        const createdLeads = []
        if (config.autoLeadIntents && unclaimedLeads < config.maxLeadIntents && openCount < config.maxOpenIntents) {
          const leadsToTry = analysis.leads.slice(0, Math.max(0, config.maxLeadIntents - unclaimedLeads))
          for (const lead of leadsToTry) {
            const made = proposeIntents(b, [{ from: [leadSourceFact.id], description: lead.description }], {
              creator: actor.workerKey,
              worker: null,
              category: 'lead',
              taskType: 'explore',
              source: lead.origin === 'error' ? 'tool-error-lead' : 'tool-explicit-lead',
              maxIntents: 1,
              dedupeThreshold: config.intentDedupeThreshold,
              timeouts: config,
            })
            const item = made[0]
            if (item && !item.deduplicated) createdLeads.push(item.intent.id)
          }
        }
        if (callId) recordReceipt(b, callId, { factId: fact.id, intentId: recorded.intent?.id, leads: createdLeads, deduplicated: recorded.deduplicated, at: new Date(now).toISOString() })
        return { factId: fact.id, createdLeads, deduplicated: recorded.deduplicated }
      })
    } catch (err) {
      logger.warn?.(`[cairn] tools/result capture failed: ${err?.message || err}`)
    }
  }

  function rememberPendingDelegation(parentSessionId, data, time = Date.now()) {
    if (!isDelegationTool(data?.name)) return
    let args = {}
    try { args = JSON.parse(data.arguments || '{}') } catch { args = { raw: String(data.arguments || '') } }
    const promptText = typeof args.prompt === 'string' ? args.prompt : Array.isArray(args.prompt) ? contentBlocksText(args.prompt) : ''
    const summary = String(args.description || args.label || promptText || args.task || args.name || args.target || '').trim()
    const list = pendingDelegations.get(String(parentSessionId)) || []
    list.push({ name: data.name, args, summary, at: Number(time) || Date.now() })
    if (list.length > 16) list.shift()
    pendingDelegations.set(String(parentSessionId), list)
  }

  function takePendingDelegation(parentSessionId, now = Date.now()) {
    const list = (pendingDelegations.get(String(parentSessionId)) || []).filter(x => now - x.at < 60_000)
    const item = list.shift()
    pendingDelegations.set(String(parentSessionId), list)
    return item || null
  }

  async function handleSessionUserMessage(session, data, seq) {
    const text = messageText(data).trim()
    if (!text) return
    const sid = String(session.id)
    const dedupeKey = `${sid}:${seq ?? text.slice(0, 80)}`
    if (userMessagesSeen.has(dedupeKey)) return
    userMessagesSeen.add(dedupeKey)

    const agent = agentsService()?.get?.(sid)
    const rootId = await store.resolveRootForSession(sid, agent)
    const isChild = rootId !== sid || isSubagentSession(session)

    if (!isChild) {
      const priorUsers = userMessagesOf(session).filter(e => (seq !== undefined && seq !== null ? (e.seq ?? 0) < seq : e.data !== data))
      if (priorUsers.length === 0) {
        await store.createIfMissing({ rootId: sid, ...promptDetails(session), cwd: session.header?.cwd })
        await store.ensureBoard({ rootId: sid, ...promptDetails(session), cwd: session.header?.cwd })
      } else {
        const board = await store.getBoard(rootId) || await ensureBoardLoaded(rootId, session, agent)
        if (board) {
          store.mutate(rootId, b => { addHint(b, { content: text, creator: 'user' }, config); return true })
        }
      }
    } else {
      const board = await store.getBoard(rootId) || await ensureBoardLoaded(rootId, getSession(rootId), agent)
      if (!board) return
      store.mutate(rootId, b => {
        // If subagent/start arrived before initial user message commit, enrich the provisional Intent.
        const provisional = b.intents.find(i => isOpenIntent(i) && b.meta.intentMeta[i.id]?.childSessionId === sid && b.meta.intentMeta[i.id]?.provisionalTask)
        if (provisional) {
          provisional.description = text.slice(0, 360)
          b.meta.intentMeta[provisional.id].provisionalTask = false
          if (b.meta.members[sid] && seq !== undefined) b.meta.members[sid].lastPromptSeq = Math.max(b.meta.members[sid].lastPromptSeq || 0, Number(seq))
        } else {
          const prior = userMessagesOf(session).filter(e => (seq !== undefined && seq !== null ? (e.seq ?? 0) < seq : e.data !== data))
          if (prior.length > 0) {
            const member = b.meta.members[sid]
            addHint(b, { content: `用户给子代理 ${member?.label || sid.slice(0, 8)} 的补充指示：${text.slice(0, 900)}`, creator: 'user' }, config)
          }
        }
        touch(b)
        return true
      })
    }
    await store.flush(rootId)
  }

  async function handleSubagentStart(info) {
    if (!info?.id || !info.parentSessionId) return
    const now = Date.now()
    store.rememberSubagentParent(info.id, info.parentSessionId)
    const parentAgent = agentsService()?.get?.(String(info.parentSessionId))
    const rootId = await store.resolveRootForSession(String(info.parentSessionId), parentAgent)
    const parentSession = getSession(String(info.parentSessionId))
    let board = store.boards.get(rootId) || await ensureBoardLoaded(rootId, parentSession, parentAgent)
    if (!board) return

    const pending = takePendingDelegation(String(info.parentSessionId), now)
    const childSession = getSession(String(info.id))
    const childUsers = childSession ? userMessagesOf(childSession) : []
    const childTask = childUsers.length ? messageText(childUsers[childUsers.length - 1].data) : ''
    const maxPromptSeq = childUsers.reduce((m, e) => Math.max(m, Number(e.seq) || 0), 0)
    const prevMember = board.meta.members[String(info.id)]
    const hasNewTaskInput = !prevMember || Boolean(pending?.summary) || maxPromptSeq > (prevMember.lastPromptSeq ?? 0)
    const fallbackLabel = pending?.args?.name || pending?.args?.label || undefined
    const label = memberLabelFromLive(String(info.id), fallbackLabel)

    await store.registerMember(rootId, {
      sessionId: String(info.id),
      parentId: String(info.parentSessionId),
      label,
      kind: info.local ? 'local' : 'external',
      provider: info.provider,
      runId: info.runId ? String(info.runId) : undefined,
      lastPromptSeq: maxPromptSeq || prevMember?.lastPromptSeq || 0,
      status: 'running',
      now,
    })
    board = store.requireBoardSync(rootId)
    const childWorker = workerKeyFor(board, String(info.id), rootId)
    const parentWorker = workerKeyFor(board, String(info.parentSessionId), rootId)

    if (config.autoSubagentIntent) {
      store.mutate(rootId, b => {
        if (b.project.status !== 'active' || !hasNewTaskInput) return null
        const metaMatch = b.intents.find(i => isOpenIntent(i) && b.meta.intentMeta[i.id]?.childSessionId === String(info.id))
        const claimedByWorker = b.intents.find(i => isOpenIntent(i) && i.worker === childWorker)
        const existing = metaMatch || claimedByWorker
        if (existing) {
          if (!existing.worker) {
            claimIntent(b, existing.id, childWorker, { timeouts: config, now })
          } else if (existing.worker === childWorker) {
            existing.last_heartbeat_at = new Date(now).toISOString()
          }
          b.meta.intentMeta[existing.id] = {
            ...(b.meta.intentMeta[existing.id] || {}),
            runId: info.runId ? String(info.runId) : undefined,
            childSessionId: String(info.id),
            provider: info.provider,
          }
          touch(b, now)
          return existing.id
        }
        const description = (childTask || pending?.summary || `子代理 ${label} 的探索任务（${info.provider}）`).slice(0, 360)
        const from = chooseFromFacts(b, parentWorker, description)
        const made = proposeIntents(b, [{ from, description }], {
          creator: parentWorker,
          worker: null,
          category: 'todo',
          taskType: 'explore',
          source: 'subagent-start',
          maxIntents: 1,
          timeouts: config,
          now,
        })[0]
        const intent = made.intent
        b.meta.intentMeta[intent.id] = {
          ...b.meta.intentMeta[intent.id],
          childSessionId: String(info.id),
          runId: info.runId ? String(info.runId) : undefined,
          provider: info.provider,
          label,
          provisionalTask: !childTask && !pending?.summary,
        }
        claimIntent(b, intent.id, childWorker, { timeouts: config, now })
        b.meta.intentMeta[intent.id].runId = info.runId ? String(info.runId) : undefined
        touch(b, now)
        return intent.id
      })
    }
    await store.flush(rootId)
  }

  async function handleSubagentEnd(info) {
    if (!info?.id) return
    const localAgent = agentsService()?.get?.(String(info.id))
    let rootId = await store.resolveRootForSession(String(info.id), localAgent)
    let board = store.boards.get(rootId) || await store.getBoard(rootId)
    if (!board) {
      // External child might have only subagent/start mapping; retry via parent mapping.
      rootId = store.resolveRootFromHeaders(String(info.id))
      board = store.boards.get(rootId) || await store.getBoard(rootId)
    }
    if (!board) return
    const member = board.meta.members[String(info.id)]
    const label = member?.label || memberLabelFromLive(String(info.id))
    const childWorker = workerKeyFor(board, String(info.id), rootId)

    if (!board.meta.members[String(info.id)]) {
      await store.registerMember(rootId, { sessionId: String(info.id), parentId: String(info.parentSessionId || ''), label, kind: info.local ? 'local' : 'external', status: info.stopReason })
      board = store.requireBoardSync(rootId)
    }

    const openOwned = board.intents.filter(i => isOpenIntent(i) && (
      i.worker === childWorker || (!i.worker && board.meta.intentMeta[i.id]?.childSessionId === String(info.id))
    ))
    const runMatched = openOwned.filter(i => info.runId && board.meta.intentMeta[i.id]?.runId === String(info.runId))
    const ordered = [...new Set([...runMatched, ...openOwned])]
    const fullText = contentBlocksText(info.lastAssistantMessage) || ''
    const summary = summarizeSubagentResult(info.lastAssistantMessage, '', 850)

    let artifactPath
    if (fullText.trim()) {
      const tag = String(info.runId || Date.now()).replace(/[^a-zA-Z0-9]/g, '').slice(-10)
      artifactPath = await store.saveArtifact(rootId, `subagent-${String(info.id).slice(-8)}-${tag}.md`, `# Subagent ${label}\n\nstopReason: ${info.stopReason}\nprovider: ${info.provider}\n\n${fullText}`)
    }

    const now = Date.now()
    store.mutate(rootId, b => {
      const liveBoard = b
      liveBoard.meta.members[String(info.id)].status = info.stopReason
      expireLeases(liveBoard, now, config)

      if (liveBoard.project.status === 'active' && info.stopReason === 'completed' && config.autoConcludeSubagent && summary) {
        const target = ordered.map(idOrObj => typeof idOrObj === 'string' ? getIntent(liveBoard, idOrObj) : getIntent(liveBoard, idOrObj.id)).find(Boolean)
        const sourceMeta = {
          kind: 'subagent-result',
          callId: `subagent-${String(info.runId || info.id)}-${info.stopReason}`,
          tool: `subagent/${info.provider || 'worker'}`,
          agentId: String(info.id),
          agentLabel: label,
          sessionId: String(info.id),
          excerpt: fullText.slice(0, 1600) || summary,
          artifactPath,
          relatedIntents: ordered.map(o => (typeof o === 'string' ? o : o.id)),
        }
        if (target) {
          const out = concludeIntent(liveBoard, target.id, { worker: childWorker, description: summary, category: 'result', sourceMeta }, config)
          attachObservationsToFact(liveBoard, out.fact.id, { intentIds: [target.id] }, now)
          if (!out.deduplicated) liveBoard.meta.stats.subagentFactsAdded += 1
        } else {
          const childConcluded = liveBoard.intents.filter(i =>
            !isOpenIntent(i) && i.to && i.to !== 'goal'
            && (i.worker === childWorker || liveBoard.meta.intentMeta[i.id]?.childSessionId === String(info.id)),
          )
          const priorConcluded = childConcluded.filter(i => liveBoard.meta.intentMeta[i.id]?.source !== 'tool-auto').at(-1) || childConcluded.at(-1)
          if (priorConcluded) {
            // Epilogue turn without a new task: preserve its report as provenance on the
            // already-concluded Fact instead of spawning a duplicate summary node.
            appendFactSource(liveBoard, priorConcluded.to, { ...sourceMeta, kind: 'subagent-final-report' }, now)
            touch(liveBoard, now)
            return true
          }
          const from = chooseFromFacts(liveBoard, childWorker, summary)
          const out = recordFactStep(liveBoard, {
            description: summary,
            from,
            worker: childWorker,
            creator: childWorker,
            stepDescription: `子代理 ${label} 最终探索收口`,
            category: 'result',
            source: 'subagent-end',
            sourceMeta,
          }, config)
          if (!out.deduplicated) liveBoard.meta.stats.subagentFactsAdded += 1
        }
        // Any additional claims left by this finished run return to the pool.
        for (const item of ordered) {
          const it = typeof item === 'string' ? getIntent(liveBoard, item) : item
          if (it && isOpenIntent(it) && it.worker === childWorker) releaseIntents(liveBoard, childWorker, it.id, { force: true, timeouts: config })
        }
      } else {
        const released = releaseIntents(liveBoard, childWorker, undefined, { force: true, timeouts: config })
        const why = liveBoard.project.status !== 'active' ? `项目状态 ${liveBoard.project.status}` : `stopReason=${info.stopReason}`
        if (released.length || info.stopReason !== 'completed') {
          addHint(liveBoard, {
            content: `[协调] 子代理 ${label} 结束（${why}）${released.length ? `，已释放认领 Intent：${released.join(', ')}` : ''}。`,
            creator: 'dispatcher.cairn',
          }, config)
        }
        if (liveBoard.project.status === 'active' && (info.stopReason === 'error' || info.stopReason === 'max-tokens') && summary.length >= 40) {
          const from = ordered[0]?.from?.filter(id => id !== 'goal') || chooseFromFacts(liveBoard, childWorker, summary)
          recordFactStep(liveBoard, {
            description: `子代理 ${label} 未成功收口（${info.stopReason}）：${summary}`,
            from: from.length ? from : ['origin'],
            worker: childWorker,
            creator: childWorker,
            stepDescription: `子代理 ${label} 异常结论留存`,
            category: 'negative',
            source: 'subagent-error',
            sourceMeta: { kind: 'subagent-error', tool: `subagent/${info.provider || 'worker'}`, agentId: String(info.id), agentLabel: label, sessionId: String(info.id), excerpt: fullText.slice(0, 1600), artifactPath, isError: true },
          }, config)
        }
      }
      touch(liveBoard, now)
      return true
    })
    await store.flush(rootId)
  }

  function contextText(assembleContext = {}) {
    try {
      const session = assembleContext.session || assembleContext.agent?.session
      const agent = assembleContext.agent || (session ? agentsService()?.get?.(session.id) : null)
      const sessionId = String(session?.id || agent?.id || '')
      if (!sessionId) return ''
      let board = store.boards.get(store.resolveRootSync(sessionId, agent))
      if (!board || (!board.meta.initializedFromUser && session)) board = seedBoardSync(session, agent) || board
      if (!board) return ''
      const rootId = board.meta.rootSessionId
      const actor = actorFor(board, sessionId, rootId)
      if (expireLeases(board, Date.now(), config)) store.markDirty(rootId)
      let text = toContextText(board, { sessionId: actor.sessionId, workerKey: actor.workerKey, label: actor.label }, config)
      if (text.length > config.contextMaxChars) text = `${text.slice(0, config.contextMaxChars - 90)}\n...[上下文快照已截断；用 cairn_board action="observe" 查看完整图]`
      return text
    } catch (err) {
      logger.warn?.(`[cairn] context render failed: ${err?.message || err}`)
      return ''
    }
  }

  async function runTool(args, exec = {}) {
    const execAgent = exec.agent || null
    const execSession = execAgent?.session || (execAgent?.id ? getSession(String(execAgent.id)) : null)
    let rootId = execAgent?.id ? await store.resolveRootForSession(String(execAgent.id), execAgent) : String(args.board || '')
    if (args.board) rootId = String(args.board)
    if (!rootId) return { ok: false, action: args.action, code: 'NO_AGENT_CONTEXT', text: '当前工具调用没有 agent 会话上下文；请显式传入 board（根会话 ID）。' }

    let board = await ensureBoardLoaded(rootId, execSession || getSession(rootId), execAgent)
    if (!board) {
      board = await store.createIfMissing({ rootId, title: '手动查看的黑板', origin: '由 cairn_board 初始化', goal: args.description || '推进任务目标' })
    }
    const sessionId = String(execAgent?.id || args.session_id || rootId)
    const actor = actorFor(board, sessionId, rootId, execAgent ? undefined : 'manual')
    const worker = !execAgent && args.worker ? String(args.worker) : actor.workerKey
    const action = args.action || 'observe'
    const now = Date.now()

    try {
      await store.mutate(rootId, b => { expireLeases(b, now, config); return true })
      board = store.requireBoardSync(rootId)
      const files = {
        json: path.join(store.boardDir(rootId), 'board.json'),
        yaml: path.join(store.boardDir(rootId), 'graph.yaml'),
        timeline: path.join(store.boardDir(rootId), 'timeline.md'),
        html: path.join(store.boardDir(rootId), 'board.html'),
      }
      const boardDir = store.boardDir(rootId)
      const summaryResult = (extra = {}, markdownOptions = { maxFacts: 20, maxIntents: 20, includeConcluded: false }) => {
        board = store.requireBoardSync(rootId)
        return jsonClean({
          ok: true,
          action,
          status: board.project.status,
          revision: board.meta.revision,
          boardDir,
          files,
          ...extra,
          text: `${extra.textPrefix || ''}${toMarkdown(board, { dir: boardDir, actorId: worker, ...markdownOptions })}`,
        })
      }

      switch (action) {
        case 'observe': {
          expireLeases(board, now, config)
          const format = args.format || 'markdown'
          let text
          if (format === 'yaml') text = `# boardDir: ${boardDir}\n# board.html: ${files.html}\n` + toYamlGraph(board)
          else if (format === 'timeline') text = toTimeline(board) + `\nBoard files:\n  dir: ${boardDir}\n  board.json: ${files.json}\n  graph.yaml: ${files.yaml}\n  board.html: ${files.html}\n`
          else if (format === 'json') text = JSON.stringify({ boardDir, files, ...board }, null, 2)
          else text = toMarkdown(board, { dir: boardDir, actorId: worker, includeConcluded: args.includeConcluded !== false, maxFacts: 80, maxIntents: 80 })
          await store.flush(rootId)
          return jsonClean({
            ok: true,
            action,
            status: board.project.status,
            revision: board.meta.revision,
            format,
            counts: {
              facts: board.facts.length,
              intents: board.intents.length,
              openIntents: board.intents.filter(isOpenIntent).length,
              hints: board.hints.length,
            },
            boardDir,
            files,
            text,
          })
        }
        case 'propose': {
          const rawSpecs = Array.isArray(args.intents) && args.intents.length ? args.intents : (args.description ? [{ from: args.from, description: args.description }] : [])
          if (!rawSpecs.length) throw new CairnError('EMPTY_INTENTS', 'propose 需要 description 或非空 intents 数组', 400)
          const specs = rawSpecs.slice(0, config.maxIntentsPerReason).map(s => ({ from: s.from ?? ['origin'], description: s.description }))
          const truncated = rawSpecs.length - specs.length
          let openCountBefore = board.intents.filter(isOpenIntent).length
          const made = store.mutate(rootId, b => {
            checkActive(b)
            openCountBefore = b.intents.filter(isOpenIntent).length
            if (openCountBefore >= config.maxOpenIntents) throw new CairnError('OPEN_INTENT_CAP', `Open Intent 已达上限 ${config.maxOpenIntents}，请先 conclude 或清理冗余方向`, 409)
            const list = proposeIntents(b, specs, {
              creator: worker,
              worker: null,
              category: 'todo',
              taskType: 'explore',
              source: 'cairn_board',
              maxIntents: config.maxIntentsPerReason,
              dedupeThreshold: config.intentDedupeThreshold,
              timeouts: config,
            })
            if (args.claim) for (const item of list) if (!item.intent.worker) claimIntent(b, item.intent.id, worker, { timeouts: config })
            if (b.project.reason?.worker === worker) reasonRelease(b, worker, { timeouts: config })
            return list
          })
          await store.flush(rootId)
          const intentIds = made.map(x => x.intent.id)
          const deduplicated = made.filter(x => x.deduplicated).length
          return summaryResult({
            intentIds,
            intents: made.map(x => ({ id: x.intent.id, from: x.intent.from, description: x.intent.description, worker: x.intent.worker, deduplicated: x.deduplicated })),
            deduplicated,
            truncated,
            textPrefix: `已声明/复用 Intent: ${intentIds.join(', ')}${deduplicated ? `（${deduplicated} 条与现有 open Intent 重复已合并）` : ''}${truncated ? `（按 maxIntentsPerReason 截断 ${truncated} 条）` : ''}\n\n`,
          })
        }
        case 'claim': {
          const intent = store.mutate(rootId, b => args.intentId ? claimIntent(b, args.intentId, worker, { timeouts: config }) : claimNextIntent(b, worker, { timeouts: config }))
          await store.flush(rootId)
          return summaryResult({ intent: intent ? { id: intent.id, from: intent.from, to: intent.to, worker: intent.worker, description: intent.description } : null, textPrefix: intent ? `已认领 ${intent.id}（worker=${worker}）：${intent.description}\n\n` : '当前没有可认领的未认领 Intent（可能已被其他 worker 认领，或均已收敛）。\n\n' })
        }
        case 'heartbeat': {
          const ids = store.mutate(rootId, b => heartbeat(b, worker, args.intentId, { timeouts: config }))
          await store.flush(rootId)
          return summaryResult({ intentIds: ids, textPrefix: `已续期 Intent: ${ids.join(', ') || '无'}\n\n` })
        }
        case 'release': {
          const ids = store.mutate(rootId, b => releaseIntents(b, worker, args.intentId, { timeouts: config }))
          await store.flush(rootId)
          return summaryResult({ intentIds: ids, textPrefix: `已释放认领: ${ids.join(', ') || '无'}\n\n` })
        }
        case 'conclude': {
          if (!args.intentId) throw new CairnError('INTENT_REQUIRED', 'conclude 需要 intentId', 400)
          if (!args.description) throw new CairnError('DESCRIPTION_REQUIRED', 'conclude 需要 description（增量确认结果）', 400)
          const out = store.mutate(rootId, b => {
            const res = concludeIntent(b, args.intentId, {
              worker,
              description: args.description,
              category: args.category || 'result',
              sourceMeta: { kind: 'agent-conclusion', agentId: sessionId, agentLabel: actor.label, sessionId, excerpt: args.description },
            }, config)
            res.linkedObservationCount = attachObservationsToFact(b, res.fact.id, { intentIds: [args.intentId] })
            return res
          })
          await store.flush(rootId)
          return summaryResult({ fact: out.fact, intentId: out.intent.id, deduplicated: out.deduplicated, linkedObservationCount: out.linkedObservationCount, textPrefix: `Intent ${out.intent.id} 已收敛 → Fact ${out.fact.id}${out.deduplicated ? '（与既有 Fact 高度一致，已合并来源而未重复建节点）' : ''}${out.linkedObservationCount ? `，已归拢 ${out.linkedObservationCount} 条工具观察作为可追溯证据` : ''}\nFact: ${out.fact.description}\n\n` })
        }
        case 'record_fact': {
          if (!args.description) throw new CairnError('DESCRIPTION_REQUIRED', 'record_fact 需要 description', 400)
          const from = args.from?.length ? args.from : chooseFromFacts(board, worker, args.description)
          const out = store.mutate(rootId, b => recordFactStep(b, {
            description: args.description,
            from,
            worker,
            creator: worker,
            stepDescription: `登记确认事实：${args.description.slice(0, 100)}`,
            category: args.category || 'fact',
            source: 'manual-fact',
            sourceMeta: { kind: 'agent-fact', agentId: sessionId, agentLabel: actor.label, sessionId, excerpt: args.description },
          }, config))
          await store.flush(rootId)
          return summaryResult({ fact: out.fact, intentId: out.intent?.id || null, deduplicated: out.deduplicated, textPrefix: `${out.deduplicated ? '相似 Fact 已存在，仅追加来源佐证' : `已登记新 Fact ${out.fact.id}`}：${out.fact.description}\n\n` })
        }
        case 'hint': {
          const out = store.mutate(rootId, b => addHint(b, { content: args.content, creator: actor.label || worker }, config))
          await store.flush(rootId)
          return summaryResult({ hint: out.hint, deduplicated: out.deduplicated, textPrefix: `Hint ${out.hint.id} 已加入黑板：${out.hint.content}\n\n` })
        }
        case 'reason_claim': {
          const project = store.mutate(rootId, b => reasonClaim(b, { worker, trigger: args.trigger || 'manual_reason' }, config))
          await store.flush(rootId)
          return summaryResult({ reason: project.reason, textPrefix: `Reason 租约状态: ${project.reason ? `${project.reason.worker} (${project.reason.trigger})` : '空闲'}\n\n` })
        }
        case 'reason_heartbeat': {
          const project = store.mutate(rootId, b => reasonHeartbeat(b, worker, { timeouts: config }))
          await store.flush(rootId)
          return summaryResult({ reason: project.reason, textPrefix: 'Reason 租约已续期。\n\n' })
        }
        case 'reason_release': {
          const project = store.mutate(rootId, b => reasonRelease(b, worker, { timeouts: config }))
          await store.flush(rootId)
          return summaryResult({ reason: project.reason, textPrefix: 'Reason 租约已释放。\n\n' })
        }
        case 'complete': {
          const from = args.from
          const intent = store.mutate(rootId, b => completeProject(b, { from, worker, description: args.description }, config))
          await store.flush(rootId)
          return summaryResult({
            completionIntentId: intent.id,
            to: 'goal',
            textPrefix: `项目已标记完成：建立 ${intent.id} from=[${intent.from.join(', ')}] → goal，status=completed。停止新探索，输出最终结论。\n\n`,
          })
        }
        case 'reopen': {
          const out = store.mutate(rootId, b => reopenProject(b, { description: args.description, creator: worker, sourceMeta: { kind: 'reopen', agentId: sessionId, agentLabel: actor.label, excerpt: args.description } }, config))
          await store.flush(rootId)
          return summaryResult({ fact: out.fact, intentId: out.intent.id, textPrefix: `已重开项目：纠错 Fact ${out.fact.id} 通过 external_feedback (${out.intent.id}) 接回原证据链，status=active。\n\n` })
        }
        case 'status': {
          const project = store.mutate(rootId, b => setProjectStatus(b, args.status, config))
          await store.flush(rootId)
          return summaryResult({ projectStatus: project.status, textPrefix: `项目状态已切换为 ${project.status}。\n\n` })
        }
        default:
          throw new CairnError('UNKNOWN_ACTION', `未知 action：${action}`, 400)
      }
    } catch (err) {
      const currentBoard = store.boards.get(rootId) || board
      const status = currentBoard?.project?.status
      const code = err?.code || 'CAIRN_ERROR'
      let advice = '用 cairn_board action="observe" 查看当前有效 Fact ids、Open Intents 与 project.status。'
      if (code === 'PROJECT_NOT_ACTIVE' && status === 'completed') {
        advice = '项目已处于 completed 完成终态，禁止新探索；若验收反馈指出完成有误，请直接调用 action="reopen"（description 填写缺口），无需重新 propose。'
      } else if (code === 'PROJECT_NOT_ACTIVE' && status === 'stopped') {
        advice = '项目处于 stopped 暂停态；确认要恢复时调用 action="status"（status="active"），否则等待人类指示。'
      }
      return jsonClean({
        ok: false,
        action,
        code,
        status,
        revision: currentBoard?.meta?.revision || 0,
        boardDir: store.boardDir(rootId),
        error: err?.message || String(err),
        text: `[cairn_board ${action} 未完成] ${code}: ${err?.message || String(err)}（project.status=${status}）。${advice}`,
      })
    }
  }

  async function commandHandler(invocation) {
    const agent = invocation?.agent
    const rootId = agent?.id ? await store.resolveRootForSession(String(agent.id), agent) : ''
    const board = await ensureBoardLoaded(rootId, agent?.session || getSession(rootId), agent)
    if (!board) return { kind: 'error', text: '尚未找到当前会话的 Cairn 黑板（发送任务消息后自动创建）。' }
    await store.flush(rootId)
    const cmd = String(invocation?.rawInput || '').trim().toLowerCase()
    const boardDir = store.boardDir(rootId)
    const htmlPath = path.join(boardDir, 'board.html')
    const htmlUrl = `file:///${htmlPath.replace(/\\/g, '/')}`
    const pathsBlock = `快速看黑板图（节点连线、可拖动）：点击 DSH 左侧主导航「黑板图」图标，或会话标题旁的「黑板图」按钮直达当前会话黑板。\n也可在浏览器打开同款交互图页 \`board.html\`：\n- 路径：\`${htmlPath}\`\n- 链接：<${htmlUrl}>\n数据文件：\`${path.join(boardDir, 'board.json')}\` · \`${path.join(boardDir, 'graph.yaml')}\` · \`${path.join(boardDir, 'timeline.md')}\``
    if (cmd === 'yaml') return { kind: 'success', text: `# boardDir: ${boardDir}\n# board.html: ${htmlPath}\n` + toYamlGraph(board) }
    if (cmd === 'timeline') return { kind: 'success', text: `${toTimeline(board)}\n${pathsBlock}` }
    if (cmd !== '' && cmd !== 'help') {
      return { kind: 'success', text: `未识别的参数 \`${invocation.rawInput.trim()}\`。用法：\`/cairn\`（Markdown 黑板）｜\`/cairn yaml\`｜\`/cairn timeline\`｜\`/cairn help\`\n\n${pathsBlock}` }
    }
    if (cmd === 'help') return { kind: 'success', text: `用法：/cairn（Markdown 黑板）｜/cairn yaml｜/cairn timeline\n\n${pathsBlock}` }
    const text = `${toMarkdown(board, { dir: boardDir, actorId: workerKeyFor(board, String(agent.id), rootId), maxFacts: 60, maxIntents: 60 })}\n\n---\n${pathsBlock}\n\n命令用法：/cairn（Markdown）｜/cairn yaml｜/cairn timeline｜/cairn help`
    return { kind: 'success', text }
  }

  // --- Register native DSH contributions ---
  ctx.effect(() => ctx.tools.register(makeToolDefinition({ runTool })))

  const systemPrompt = getService('systemPrompt')
  if (systemPrompt?.section) {
    ctx.effect(() => systemPrompt.section({ name: 'cairn:protocol', order: 1050, text: PROTOCOL_SECTION, interpolate: false }))
  }
  if (systemPrompt?.context) {
    ctx.effect(() => systemPrompt.context({ name: 'cairn:graph', order: 130, text: contextText, interpolate: false }))
  }

  ctx.on('tools/result', (exec, result) => { handleToolResult(exec, result) })

  ctx.on('subagent/start', info => {
    const parentAgent = info?.parentSessionId ? agentsService()?.get?.(String(info.parentSessionId)) : null
    const rootKey = info?.parentSessionId ? store.resolveRootSync(String(info.parentSessionId), parentAgent) : String(info?.id || 'unknown')
    void enqueueSessionWork(`session:${rootKey}`, () => handleSubagentStart(info))
  })
  ctx.on('subagent/end', info => {
    const parentAgent = info?.parentSessionId ? agentsService()?.get?.(String(info.parentSessionId)) : null
    const rootKey = info?.parentSessionId ? store.resolveRootSync(String(info.parentSessionId), parentAgent) : String(info?.id || 'unknown')
    void enqueueSessionWork(`session:${rootKey}`, () => handleSubagentEnd(info))
  })

  ctx.on('session/event', (session, event) => {
    if (!session || !event) return
    try {
      const sid = String(session.id)
      const agent = agentsService()?.get?.(sid)
      if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
        if (/^\s*\[Thread digest:/.test(messageText(event.data))) return
        const queueKey = `session:${store.resolveRootSync(sid, agent)}`
        void enqueueSessionWork(queueKey, () => handleSessionUserMessage(session, event.data, event.seq))
        return
      }
      if (event.type === 'tool/call') {
        rememberPendingDelegation(sid, event.data, event.time)
      }
      if (event.type === 'turn/start' || event.type === 'tool/call') {
        const rootId = store.resolveRootSync(sid, agent)
        const key = `${rootId}:${sid}`
        if (!trackedMembers.has(key)) {
          trackedMembers.add(key)
          const board = store.boards.get(rootId)
          if (board && !board.meta.members[sid]) {
            store.mutate(rootId, b => {
              store.registerMemberSync(b, {
                sessionId: sid,
                parentId: session.header?.parentSession || store.parentOverrides.get(sid) || null,
                label: sid === rootId ? 'lead' : memberLabelFromLive(sid),
                kind: sid === rootId ? 'root' : 'local',
              })
              touch(b)
              return true
            })
          }
        }
      }
    } catch (err) {
      logger.warn?.(`[cairn] session/event tracking failed: ${err?.message || err}`)
    }
  })

  ctx.on('agent/created', async payload => {
    const agent = payload?.agent
    if (!agent?.id) return
    try {
      const session = agent.session || getSession(String(agent.id))
      const rootId = await store.resolveRootForSession(String(agent.id), agent)
      let board = await ensureBoardLoaded(rootId, session, agent)
      if (board) {
        const isRoot = rootId === String(agent.id)
        await store.registerMember(rootId, {
          sessionId: String(agent.id),
          parentId: isRoot ? null : (session?.header?.parentSession || store.parentOverrides.get(String(agent.id)) || null),
          label: isRoot ? 'lead' : memberLabelFromLive(String(agent.id)),
          kind: isRoot ? 'root' : (isSubagentSession(session) ? 'local' : 'member'),
        })
      }
    } catch (err) {
      logger.warn?.(`[cairn] agent/created init failed: ${err?.message || err}`)
    }
  })

  const commands = getService('commands')
  if (config.enableCommand && commands?.register) {
    ctx.effect(() => commands.register({
      name: 'cairn',
      description: '查看当前子代理树共享的 Cairn 黑板（Fact、Intent 待办/认领、Hint 与来源路径）',
      input: { hint: '可选参数：yaml | timeline | help（图页点击左侧「黑板图」）' },
      recordInput: false,
      handler: commandHandler,
    }))
  }

  ctx.effect(() => () => api.idle().then(() => store.close()))

  // Warm already-live agents on plugin HMR/load so their existing sessions join their boards.
  trackTask(Promise.allSettled((agentsService()?.list?.() || []).map(async a => {
    try {
      const session = a.session || getSession(String(a.id))
      const rootId = await store.resolveRootForSession(String(a.id), a)
      await ensureBoardLoaded(rootId, session, a)
    } catch { /* individual session unavailable */ }
  })))

  api = {
    config,
    store,
    runTool,
    contextText,
    handleToolResult,
    handleSubagentStart,
    handleSubagentEnd,
    handleSessionUserMessage,
    seedBoardSync,
    commandHandler,
    async idle() {
      while (lifecycleTasks.size > 0) await Promise.allSettled([...lifecycleTasks])
      await store.flush()
    },
  }
  return api
}

export async function apply(ctx, config = {}) {
  const api = await createCairnController(ctx, config)
  registerCairnGraphApi(ctx, api)
}
