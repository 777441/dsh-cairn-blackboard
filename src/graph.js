// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import crypto from 'node:crypto'

export const DEFAULT_INTENT_TIMEOUT_MS = 180_000
export const DEFAULT_REASON_TIMEOUT_MS = 120_000

export class CairnError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'CairnError'
    this.code = code
    this.status = status
  }
}

export function isoNow(now = Date.now()) {
  return new Date(now).toISOString()
}

export function cleanText(value, max = 2000) {
  const text = String(value ?? '').replace(/\r/g, '').trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function normalizeForMatch(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

export function tokenSet(text) {
  const lower = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_./:#-]{1,40}/g)) tokens.add(match[0])
  for (const run of lower.matchAll(/[\u3400-\u9fff]{2,}/g)) {
    const chars = [...run[0]]
    for (let i = 0; i < chars.length - 1; i += 1) tokens.add(chars[i] + chars[i + 1])
    if (chars.length <= 8) tokens.add(run[0])
  }
  return tokens
}

export function textSimilarity(a, b) {
  const na = normalizeForMatch(a)
  const nb = normalizeForMatch(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length >= 24 && nb.includes(na)) return Math.max(0.9, na.length / nb.length)
  if (nb.length >= 24 && na.includes(nb)) return Math.max(0.9, nb.length / na.length)
  const sa = tokenSet(a)
  const sb = tokenSet(b)
  if (sa.size === 0 || sb.size === 0) return 0
  let intersection = 0
  for (const t of sa) if (sb.has(t)) intersection += 1
  return intersection / (sa.size + sb.size - intersection)
}

export function fingerprint(text) {
  return crypto.createHash('sha256').update(normalizeForMatch(text)).digest('hex')
}

export function isOpenIntent(intent) {
  return intent.to === null
}

export function intentLifecycle(intent) {
  if (!isOpenIntent(intent)) return intent.to === 'goal' ? 'complete' : 'concluded'
  return intent.worker ? 'working' : 'unclaimed'
}

export function ensureMeta(board) {
  if (!board.meta || typeof board.meta !== 'object') board.meta = {}
  const m = board.meta
  m.counters ??= { fact: 0, intent: 0, hint: 0, observation: 0 }
  m.counters.observation ??= 0
  m.observations ??= []
  m.observationByFingerprint ??= {}
  m.members ??= {}
  m.sources ??= {}
  m.factMeta ??= {}
  m.intentMeta ??= {}
  m.receipts ??= {}
  m.stats ??= {}
  for (const [k, v] of Object.entries({
    toolCallsSeen: 0,
    toolFactsAdded: 0,
    duplicatesSkipped: 0,
    noiseSkipped: 0,
    subagentFactsAdded: 0,
    intentsProposed: 0,
    hintsAdded: 0,
    completions: 0,
  })) m.stats[k] ??= v
  m.factMeta.origin ??= { category: 'origin', evidenceCount: 1 }
  m.factMeta.goal ??= { category: 'goal', evidenceCount: 1 }
  for (const f of board.facts) {
    m.factMeta[f.id] ??= { category: 'fact', evidenceCount: 1, createdAt: board.project.created_at }
    m.factMeta[f.id].fingerprint ??= fingerprint(f.description)
    m.sources[f.id] ??= []
  }
  for (const i of board.intents) {
    m.intentMeta[i.id] ??= { category: 'todo', taskType: 'explore', source: 'legacy' }
    m.intentMeta[i.id].fingerprint ??= fingerprint(i.description)
  }
  m.revision ??= 1
  return board
}

export function touch(board, now = Date.now()) {
  ensureMeta(board)
  board.meta.revision += 1
  board.meta.updatedAt = isoNow(now)
  return board
}

export function createProject({ id, rootSessionId, title, origin, goal, bootstrapEnabled = true, now = Date.now() }) {
  const timestamp = isoNow(now)
  const board = {
    schemaVersion: 1,
    project: {
      id: String(id),
      title: cleanText(title, 120) || 'Cairn task',
      status: 'active',
      bootstrap_enabled: Boolean(bootstrapEnabled),
      created_at: timestamp,
      reason: null,
    },
    facts: [
      { id: 'origin', description: cleanText(origin, 4000) || '初始上下文未记录' },
      { id: 'goal', description: cleanText(goal, 4000) || cleanText(origin, 4000) || '完成用户任务' },
    ],
    intents: [],
    hints: [],
    meta: {
      rootSessionId: String(rootSessionId || id),
      counters: { fact: 0, intent: 0, hint: 0, observation: 0 },
      observations: [],
      observationByFingerprint: {},
      members: {},
      sources: {},
      factMeta: {},
      intentMeta: {},
      receipts: {},
      stats: {},
      revision: 1,
      updatedAt: timestamp,
    },
  }
  return ensureMeta(board)
}

function nextId(board, kind) {
  ensureMeta(board)
  const prefix = { fact: 'f', intent: 'i', hint: 'h' }[kind]
  board.meta.counters[kind] += 1
  return `${prefix}${String(board.meta.counters[kind]).padStart(3, '0')}`
}

export function getFact(board, factId) {
  return board.facts.find(f => f.id === factId)
}

export function getIntent(board, intentId) {
  return board.intents.find(i => i.id === intentId)
}

export function validateFactIds(board, from) {
  if (!Array.isArray(from) || from.length === 0) {
    throw new CairnError('INVALID_FROM', 'from must be a non-empty array of existing Fact ids', 400)
  }
  const cleaned = [...new Set(from.map(x => String(x).trim()).filter(Boolean))]
  if (cleaned.includes('goal')) {
    throw new CairnError('GOAL_IN_FROM', 'goal cannot be used in from', 400)
  }
  for (const fid of cleaned) {
    if (!getFact(board, fid)) throw new CairnError('FACT_NOT_FOUND', `Fact ${fid} not found`, 404)
  }
  return cleaned
}

export function expireLeases(board, now = Date.now(), timeouts = {}) {
  ensureMeta(board)
  const intentTimeoutMs = timeouts.intentTimeoutMs ?? DEFAULT_INTENT_TIMEOUT_MS
  const reasonTimeoutMs = timeouts.reasonTimeoutMs ?? DEFAULT_REASON_TIMEOUT_MS
  let changed = false
  for (const intent of board.intents) {
    if (isOpenIntent(intent) && intent.worker && intent.last_heartbeat_at) {
      const last = Date.parse(intent.last_heartbeat_at)
      if (Number.isFinite(last) && now - last > intentTimeoutMs) {
        intent.worker = null
        changed = true
      }
    }
  }
  const reason = board.project.reason
  if (reason && reason.last_heartbeat_at) {
    const last = Date.parse(reason.last_heartbeat_at)
    if (Number.isFinite(last) && now - last > reasonTimeoutMs) {
      board.project.reason = null
      changed = true
    }
  }
  if (changed) touch(board, now)
  return changed
}

export function checkActive(board) {
  if (board.project.status !== 'active') {
    throw new CairnError('PROJECT_NOT_ACTIVE', `Project is ${board.project.status}`, board.project.status === 'completed' ? 409 : 403)
  }
}

export function appendFactSource(board, factId, source, now = Date.now()) {
  if (!source) return false
  ensureMeta(board)
  const list = (board.meta.sources[factId] ??= [])
  if (source.callId && list.some(s => s.callId === source.callId)) return false
  list.push({
    tool: source.tool ? String(source.tool).slice(0, 120) : undefined,
    kind: source.kind || (source.tool ? 'tool' : 'manual'),
    callId: source.callId ? String(source.callId) : undefined,
    agentId: source.agentId ? String(source.agentId) : undefined,
    agentLabel: source.agentLabel ? String(source.agentLabel).slice(0, 120) : undefined,
    sessionId: source.sessionId ? String(source.sessionId) : undefined,
    arguments: source.arguments ? cleanText(source.arguments, 500) : undefined,
    excerpt: source.excerpt ? cleanText(source.excerpt, 1200) : undefined,
    isError: Boolean(source.isError),
    artifactPath: source.artifactPath || undefined,
    relatedIntents: Array.isArray(source.relatedIntents) ? source.relatedIntents.slice(0, 8) : undefined,
    recorded_at: isoNow(now),
  })
  if (list.length > 24) list.splice(0, list.length - 24)
  const fm = board.meta.factMeta[factId] || (board.meta.factMeta[factId] = {})
  fm.evidenceCount = (fm.evidenceCount || 1) + 1
  fm.lastSeenAt = isoNow(now)
  return true
}

export function findSimilarFact(board, description, threshold = 0.88) {
  const fp = fingerprint(description)
  let best = null
  const facts = board.facts.slice(2).reverse().slice(0, 240)
  for (const fact of facts) {
    const fm = board.meta?.factMeta?.[fact.id]
    if (fm?.fingerprint === fp || normalizeForMatch(fact.description) === normalizeForMatch(description)) {
      return { fact, score: 1 }
    }
    const score = textSimilarity(fact.description, description)
    if (score >= threshold && (!best || score > best.score)) best = { fact, score }
  }
  return best
}

export function findSimilarOpenIntent(board, description, threshold = 0.86) {
  let best = null
  for (const intent of board.intents) {
    if (!isOpenIntent(intent)) continue
    const score = textSimilarity(intent.description, description)
    if (score >= threshold && (!best || score > best.score)) best = { intent, score }
  }
  return best
}

export function addFactInternal(board, description, { category = 'fact', source, now = Date.now() } = {}) {
  const fid = nextId(board, 'fact')
  const fact = { id: fid, description: cleanText(description, 1200) }
  board.facts.push(fact)
  board.meta.factMeta[fid] = {
    category,
    fingerprint: fingerprint(fact.description),
    evidenceCount: 1,
    createdAt: isoNow(now),
    lastSeenAt: isoNow(now),
  }
  board.meta.sources[fid] = []
  appendFactSource(board, fid, source, now)
  return fact
}

export function proposeIntents(board, specs, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  ensureMeta(board)
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new CairnError('EMPTY_INTENTS', 'Provide at least one intent with from and description', 400)
  }
  const maxIntents = options.maxIntents ?? 4
  if (specs.length > maxIntents) {
    throw new CairnError('TOO_MANY_INTENTS', `At most ${maxIntents} intents may be proposed in one reason step`, 400)
  }
  const creator = cleanText(options.creator, 160) || 'agent'
  const worker = options.worker ?? null
  if (worker !== null && creator !== worker) {
    throw new CairnError('INVALID_WORKER', 'worker must be null or equal to creator', 400)
  }
  const threshold = options.dedupeThreshold ?? 0.86
  const results = []
  let createdCount = 0
  for (const spec of specs) {
    const description = cleanText(spec.description, 1200)
    if (!description) throw new CairnError('EMPTY_DESCRIPTION', 'Intent description must not be empty', 400)
    const from = validateFactIds(board, spec.from ?? ['origin'])
    const similar = findSimilarOpenIntent(board, description, threshold)
    if (similar) {
      results.push({ intent: similar.intent, deduplicated: true })
      continue
    }
    const timestamp = isoNow(now)
    const intent = {
      id: nextId(board, 'intent'),
      from,
      to: null,
      description,
      creator,
      worker,
      last_heartbeat_at: worker !== null ? timestamp : null,
      created_at: timestamp,
      concluded_at: null,
    }
    board.intents.push(intent)
    board.meta.intentMeta[intent.id] = {
      category: spec.category || options.category || 'todo',
      taskType: spec.taskType || options.taskType || 'explore',
      source: options.source || 'model',
      childSessionId: spec.childSessionId,
      provider: spec.provider,
      label: spec.label,
      fingerprint: fingerprint(description),
    }
    results.push({ intent, deduplicated: false })
    createdCount += 1
  }
  board.meta.stats.intentsProposed += createdCount
  if (createdCount > 0) touch(board, now)
  return results
}

export function claimIntent(board, intentId, worker, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const intent = getIntent(board, intentId)
  if (!intent) throw new CairnError('INTENT_NOT_FOUND', `Intent ${intentId} not found`, 404)
  if (!isOpenIntent(intent)) throw new CairnError('INTENT_CONCLUDED', 'Intent already concluded', 409)
  if (intent.worker && intent.worker !== worker) {
    throw new CairnError('INTENT_CLAIMED', `Intent is currently claimed by ${intent.worker}`, 409)
  }
  intent.worker = worker
  intent.last_heartbeat_at = isoNow(now)
  touch(board, now)
  return intent
}

export function claimNextIntent(board, worker, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const open = board.intents.filter(i => isOpenIntent(i) && !i.worker)
  if (open.length === 0) return null
  const intent = options.preferId ? open.find(i => i.id === options.preferId) : open[0]
  return claimIntent(board, (intent || open[0]).id, worker, options)
}

export function heartbeat(board, worker, intentId, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const targets = intentId ? [getIntent(board, intentId)] : board.intents.filter(i => isOpenIntent(i) && i.worker === worker)
  const touched = []
  for (const intent of targets) {
    if (!intent) throw new CairnError('INTENT_NOT_FOUND', `Intent ${intentId} not found`, 404)
    if (!isOpenIntent(intent)) continue
    if (intent.worker && intent.worker !== worker) {
      throw new CairnError('INTENT_CLAIMED', `Intent is currently claimed by ${intent.worker}`, 409)
    }
    intent.worker = worker
    intent.last_heartbeat_at = isoNow(now)
    touched.push(intent.id)
  }
  if (touched.length) touch(board, now)
  return touched
}

export function touchWorkerClaims(board, worker, now = Date.now()) {
  let changed = false
  for (const intent of board.intents) {
    if (isOpenIntent(intent) && intent.worker === worker) {
      intent.last_heartbeat_at = isoNow(now)
      changed = true
    }
  }
  return changed
}

export function releaseIntents(board, worker, intentId, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const targets = intentId ? [getIntent(board, intentId)] : board.intents.filter(i => isOpenIntent(i) && i.worker === worker)
  const released = []
  for (const intent of targets) {
    if (!intent) throw new CairnError('INTENT_NOT_FOUND', `Intent ${intentId} not found`, 404)
    if (!isOpenIntent(intent)) continue
    if (intent.worker === null) {
      if (!options.force) continue
    } else if (intent.worker !== worker && !options.force) {
      throw new CairnError('INTENT_CLAIMED', `Intent is currently claimed by ${intent.worker}`, 409)
    }
    intent.worker = null
    released.push(intent.id)
  }
  if (released.length) touch(board, now)
  return released
}

export function concludeIntent(board, intentId, input, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const intent = getIntent(board, intentId)
  if (!intent) throw new CairnError('INTENT_NOT_FOUND', `Intent ${intentId} not found`, 404)
  if (!isOpenIntent(intent)) throw new CairnError('INTENT_CONCLUDED', 'Intent already concluded', 409)
  const worker = cleanText(input.worker, 160)
  if (!worker) throw new CairnError('EMPTY_WORKER', 'worker must not be empty', 400)
  if (intent.worker && intent.worker !== worker) {
    throw new CairnError('INTENT_CLAIMED', `Intent is currently claimed by ${intent.worker}`, 409)
  }
  const description = cleanText(input.description, 1200)
  if (!description) throw new CairnError('EMPTY_DESCRIPTION', 'Conclusion description must not be empty', 400)

  const similar = findSimilarFact(board, description, options.factDedupeThreshold ?? 0.88)
  let fact
  let deduplicated = false
  if (similar) {
    fact = similar.fact
    deduplicated = true
  } else {
    fact = addFactInternal(board, description, { category: input.category || 'result', source: input.sourceMeta, now })
    board.meta.factMeta[fact.id].producedByIntent = intent.id
  }
  if (deduplicated) appendFactSource(board, fact.id, input.sourceMeta, now)
  intent.to = fact.id
  intent.worker = worker
  intent.last_heartbeat_at = isoNow(now)
  intent.concluded_at = isoNow(now)
  board.meta.intentMeta[intent.id] ??= {}
  board.meta.intentMeta[intent.id].concludedCategory = input.category || 'result'
  if (input.artifactPath) board.meta.intentMeta[intent.id].artifactPath = input.artifactPath
  touch(board, now)
  return { fact, intent, deduplicated }
}

/**
 * Records a confirmed Fact together with a concluded exploration step Intent, so every
 * non-origin/goal Fact participates in the Fact -> Intent -> Fact graph. Duplicates only
 * enrich provenance on the existing Fact.
 */
export function recordFactStep(board, input, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const description = cleanText(input.description, 1200)
  if (!description) throw new CairnError('EMPTY_DESCRIPTION', 'Fact description must not be empty', 400)
  const from = validateFactIds(board, input.from ?? ['origin'])
  const worker = cleanText(input.worker, 160) || 'agent'
  const creator = cleanText(input.creator, 160) || worker
  if (creator !== worker) throw new CairnError('INVALID_WORKER', 'worker must be null or equal to creator', 400)

  const similar = findSimilarFact(board, description, options.factDedupeThreshold ?? 0.88)
  if (similar) {
    appendFactSource(board, similar.fact.id, input.sourceMeta, now)
    board.meta.stats.duplicatesSkipped += 1
    touch(board, now)
    return { fact: similar.fact, intent: null, deduplicated: true }
  }
  const stepDescription = cleanText(
    (input.stepDescription || input.tool)
      ? `工具验证与观察：${input.stepDescription || input.tool}`
      : `探索验证：${description.slice(0, 120)}`,
    500,
  )
  const timestamp = isoNow(now)
  const intent = {
    id: nextId(board, 'intent'),
    from,
    to: null,
    description: stepDescription,
    creator: worker,
    worker,
    last_heartbeat_at: timestamp,
    created_at: timestamp,
    concluded_at: null,
  }
  board.intents.push(intent)
  board.meta.intentMeta[intent.id] = {
    category: 'todo',
    taskType: input.taskType || 'explore',
    source: input.source || 'tool',
    autoConcluded: true,
    fingerprint: fingerprint(stepDescription),
  }
  const fact = addFactInternal(board, description, { category: input.category || 'fact', source: input.sourceMeta, now })
  intent.to = fact.id
  intent.concluded_at = timestamp
  board.meta.factMeta[fact.id].producedByIntent = intent.id
  touch(board, now)
  return { fact, intent, deduplicated: false }
}

export function addHint(board, input, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  ensureMeta(board)
  const content = cleanText(input.content, 2000)
  const creator = cleanText(input.creator, 160) || 'user'
  if (!content) throw new CairnError('EMPTY_HINT', 'Hint content must not be empty', 400)
  const norm = normalizeForMatch(content)
  const existing = board.hints.find(h => normalizeForMatch(h.content) === norm)
  if (existing) return { hint: existing, deduplicated: true }
  const hint = { id: nextId(board, 'hint'), content, creator, created_at: isoNow(now) }
  board.hints.push(hint)
  board.meta.stats.hintsAdded += 1
  touch(board, now)
  return { hint, deduplicated: false }
}

export function reasonClaim(board, input, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const worker = cleanText(input.worker, 160)
  const trigger = cleanText(input.trigger || 'new_situation', 500)
  if (!worker) throw new CairnError('EMPTY_WORKER', 'worker must not be empty', 400)
  const current = board.project.reason
  if (current && current.worker !== worker) {
    throw new CairnError('REASON_CLAIMED', `Project reason is currently claimed by ${current.worker}`, 409)
  }
  if (current && current.worker === worker) return board.project
  board.project.reason = {
    worker,
    trigger,
    started_at: isoNow(now),
    last_heartbeat_at: isoNow(now),
  }
  touch(board, now)
  return board.project
}

export function reasonHeartbeat(board, worker, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const current = board.project.reason
  if (!current) throw new CairnError('REASON_UNCLAIMED', 'Project reason is not currently claimed', 409)
  if (current.worker !== worker) throw new CairnError('REASON_CLAIMED', `Project reason is currently claimed by ${current.worker}`, 409)
  current.last_heartbeat_at = isoNow(now)
  touch(board, now)
  return board.project
}

export function reasonRelease(board, worker, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const current = board.project.reason
  if (!current) return board.project
  if (current.worker !== worker && !options.force) {
    throw new CairnError('REASON_CLAIMED', `Project reason is currently claimed by ${current.worker}`, 409)
  }
  board.project.reason = null
  touch(board, now)
  return board.project
}

export function completeProject(board, input, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  checkActive(board)
  const from = validateFactIds(board, input.from)
  const worker = cleanText(input.worker, 160)
  const description = cleanText(input.description, 1200)
  if (!worker) throw new CairnError('EMPTY_WORKER', 'worker must not be empty', 400)
  if (!description) throw new CairnError('EMPTY_DESCRIPTION', 'Completion description must not be empty', 400)
  const timestamp = isoNow(now)
  const intent = {
    id: nextId(board, 'intent'),
    from,
    to: 'goal',
    description,
    creator: worker,
    worker,
    last_heartbeat_at: timestamp,
    created_at: timestamp,
    concluded_at: timestamp,
  }
  board.intents.push(intent)
  board.meta.intentMeta[intent.id] = {
    category: 'todo',
    taskType: 'reason',
    source: options.source || 'model',
    fingerprint: fingerprint(description),
  }
  board.project.status = 'completed'
  board.project.reason = null
  board.meta.stats.completions += 1
  touch(board, now)
  return intent
}

export function reopenProject(board, input, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  if (board.project.status !== 'completed') {
    throw new CairnError('PROJECT_NOT_COMPLETED', `Project is ${board.project.status}`, 409)
  }
  const completions = board.intents.filter(i => i.to === 'goal')
  if (completions.length !== 1) {
    throw new CairnError('BAD_COMPLETION_GRAPH', 'Completed project must have exactly one completion intent', 409)
  }
  const completion = completions[0]
  const sourceIds = completion.from.length ? completion.from : ['origin']
  board.intents.splice(board.intents.indexOf(completion), 1)
  delete board.meta.intentMeta[completion.id]
  const creator = cleanText(input.creator || input.worker, 160) || 'agent'
  const fact = addFactInternal(board, input.description, {
    category: 'feedback',
    source: input.sourceMeta || { kind: 'reopen', agentLabel: creator },
    now,
  })
  const timestamp = isoNow(now)
  const intent = {
    id: nextId(board, 'intent'),
    from: sourceIds,
    to: fact.id,
    description: 'external_feedback',
    creator,
    worker: creator,
    last_heartbeat_at: timestamp,
    created_at: timestamp,
    concluded_at: timestamp,
  }
  board.intents.push(intent)
  board.meta.intentMeta[intent.id] = { category: 'todo', taskType: 'reason', source: 'reopen', fingerprint: fingerprint(intent.description) }
  board.project.status = 'active'
  board.project.reason = null
  touch(board, now)
  return { intent, fact }
}

export function setProjectStatus(board, status, options = {}) {
  const now = options.now ?? Date.now()
  expireLeases(board, now, options.timeouts)
  if (status !== 'active' && status !== 'stopped') throw new CairnError('INVALID_STATUS', 'status must be active or stopped', 400)
  if (board.project.status === 'completed') throw new CairnError('PROJECT_COMPLETED', 'Completed projects cannot change status', 409)
  board.project.status = status
  if (status === 'stopped') {
    for (const intent of board.intents) if (isOpenIntent(intent)) intent.worker = null
    board.project.reason = null
  }
  touch(board, now)
  return board.project
}
