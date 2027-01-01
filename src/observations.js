// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { cleanText, fingerprint, getFact, getIntent, isOpenIntent, isoNow, touch } from './graph.js'

/**
 * Tool Observation layer (evidence store, not a Fact graph node).
 * Observations keep traceable tool outcomes without turning every command receipt into a Fact card.
 * They never appear in Fact `from`/`to` arrays and do not alter the Cairn three primitives.
 */
export function ensureObservationMeta(board) {
  const m = board.meta
  m.observations ??= []
  m.observationByFingerprint ??= {}
  m.counters.observation ??= 0
  m.factMeta ??= {}
  m.intentMeta ??= {}
  m.stats ??= {}
  m.stats.toolObservationsAdded ??= 0
  m.stats.observationDuplicatesMerged ??= 0
  m.stats.toolFactsPromoted ??= 0
  for (const i of board.intents) m.intentMeta[i.id] ??= { category: 'todo', taskType: 'explore', source: 'legacy' }
  for (const f of board.facts) m.factMeta[f.id] ??= { category: 'fact', evidenceCount: 1 }
  return board
}

export function observationSourceText(o) {
  return o ? `${o.tool}${o.agentLabel ? ` by ${o.agentLabel}` : ''}` : 'tool'
}

export function findSimilarObservation(board, text) {
  ensureObservationMeta(board)
  const target = String(text || '').replace(/\s+/g, ' ').trim()
  if (!target) return null
  const list = board.meta.observations
  for (let idx = list.length - 1; idx >= Math.max(0, list.length - 120); idx -= 1) {
    const candidate = list[idx]
    if (candidate.description === target) return candidate
  }
  return null
}

/**
 * Record an Observation without touching open Intent closure state.
 * Optionally attaches it to the worker's currently claimed open Intents.
 */
export function recordObservation(board, input, options = {}) {
  const now = options.now ?? Date.now()
  ensureObservationMeta(board)
  const description = cleanText(input.description, options.maxChars ?? 480)
  if (!description) return { observation: null, deduplicated: true }
  const workerKey = String(input.workerKey || 'agent')
  const relatedIntentIds = [...new Set((input.relatedIntentIds || []).map(String).filter(id => {
    const intent = getIntent(board, id)
    return Boolean(intent && isOpenIntent(intent))
  }))].slice(0, 8)
  const callId = input.callId ? String(input.callId) : ''
  if (callId) {
    const byCall = board.meta.observations.find(o => o.callId === callId)
    if (byCall) return { observation: byCall, deduplicated: true }
  }

  const dup = findSimilarObservation(board, description)
  if (dup) {
    if (callId && !(dup.corroboratingCallIds || []).includes(callId)) {
      dup.corroboratingCallIds = [...(dup.corroboratingCallIds || []), callId].slice(-12)
    }
    const mergedIntents = [...new Set([...(dup.relatedIntentIds || []), ...relatedIntentIds])].slice(0, 12)
    dup.relatedIntentIds = mergedIntents
    for (const iid of relatedIntentIds) {
      const im = board.meta.intentMeta[iid]
      im.observationIds = [...new Set([...(im.observationIds || []), dup.id])].slice(-30)
    }
    board.meta.stats.observationDuplicatesMerged += 1
    touch(board, now)
    return { observation: dup, deduplicated: true }
  }

  board.meta.counters.observation += 1
  const id = `o${String(board.meta.counters.observation).padStart(4, '0')}`
  const observation = {
    id,
    description,
    category: input.category || 'fact',
    tool: String(input.tool || 'tool'),
    callId,
    agentId: input.agentId ? String(input.agentId) : '',
    agentLabel: input.agentLabel || '',
    sessionId: input.sessionId ? String(input.sessionId) : '',
    workerKey,
    arguments: cleanText(input.arguments || '', 420),
    excerpt: cleanText(input.excerpt || description, 1200),
    isError: Boolean(input.isError),
    relatedIntentIds,
    corroboratingCallIds: callId ? [callId] : [],
    fingerprint: input.fingerprint || fingerprint(`${input.tool || ''}\n${description}`),
    createdAt: isoNow(now),
  }
  board.meta.observations.push(observation)
  const maxStored = options.maxStored ?? 2000
  if (board.meta.observations.length > maxStored) {
    const keepIds = new Set()
    for (const fm of Object.values(board.meta.factMeta || {})) for (const oid of fm.evidenceObservationIds || []) keepIds.add(oid)
    const kept = []
    const unlinkedCount = board.meta.observations.filter(o => !keepIds.has(o.id)).length
    const dropBudget = Math.max(0, unlinkedCount - (maxStored - keepIds.size))
    let dropped = 0
    for (const o of board.meta.observations) {
      if (dropped < dropBudget && !keepIds.has(o.id)) { dropped += 1; continue }
      kept.push(o)
    }
    board.meta.observations = kept
  }
  for (const iid of relatedIntentIds) {
    const im = board.meta.intentMeta[iid]
    im.observationIds = [...new Set([...(im.observationIds || []), id])].slice(-30)
  }
  board.meta.stats.toolObservationsAdded += 1
  touch(board, now)
  return { observation, deduplicated: false }
}

/**
 * Return active Intent ids for a worker (used to link tool observations).
 */
export function activeClaimIdsForWorker(board, workerKey) {
  return board.intents.filter(i => isOpenIntent(i) && i.worker === workerKey).map(i => i.id)
}

/**
 * Link an Observation's id to open Intents without closing them.
 */
export function linkObservationToIntents(board, observationId, intentIds, now = Date.now()) {
  ensureObservationMeta(board)
  const obs = board.meta.observations.find(o => o.id === observationId)
  if (!obs) return
  let changed = false
  for (const iid of intentIds) {
    const i = getIntent(board, iid)
    if (!i || !isOpenIntent(i)) continue
    const im = board.meta.intentMeta[iid]
    const next = [...new Set([...(im.observationIds || []), observationId])].slice(-30)
    if (next.length !== (im.observationIds || []).length) {
      im.observationIds = next
      changed = true
    }
    if (!obs.relatedIntentIds.includes(iid)) {
      obs.relatedIntentIds = [...obs.relatedIntentIds, iid].slice(0, 12)
      changed = true
    }
  }
  if (changed) touch(board, now)
}

/**
 * Attach Intent-linked observations (plus explicit observationIds) as evidence of a Fact.
 * Does not modify Fact `description` and keeps Fact -> Intent -> Fact graph intact.
 */
export function attachObservationsToFact(board, factId, { intentIds = [], observationIds = [], max = 12 } = {}, now = Date.now()) {
  ensureObservationMeta(board)
  const fact = getFact(board, factId)
  if (!fact) return 0
  const collected = new Set(observationIds)
  for (const iid of intentIds) {
    const im = board.meta.intentMeta[iid] || {}
    for (const oid of im.observationIds || []) collected.add(oid)
  }
  const fm = board.meta.factMeta[factId]
  const prev = new Set(fm.evidenceObservationIds || [])
  const added = [...collected].filter(id => board.meta.observations.some(o => o.id === id) && !prev.has(id)).slice(0, max)
  if (!added.length) return 0
  fm.evidenceObservationIds = [...(fm.evidenceObservationIds || []), ...added].slice(0, 30)
  touch(board, now)
  return added.length
}

export function getFactObservations(board, factId, limit = 8) {
  const ids = board?.meta?.factMeta?.[factId]?.evidenceObservationIds || []
  if (!ids.length) return []
  const all = board?.meta?.observations || []
  const map = new Map(all.map(o => [o.id, o]))
  const items = ids.map(id => map.get(id)).filter(Boolean).slice(-limit)
  return items.map(o => ({
    kind: 'observation',
    observationId: o.id,
    tool: `证据 ${o.id}·${o.tool}`,
    callId: o.callId,
    agentLabel: o.agentLabel,
    agentId: o.agentId,
    arguments: o.arguments,
    excerpt: o.description,
    at: o.createdAt,
  }))
}

/**
 * Context-friendly summary of recent observations not yet linked to an already-concluded Fact
 * (or newest N overall when linked ones are few). Pure read: never mutates board.
 */
export function recentUnconcludedObservations(board, { maxItems = 6 } = {}) {
  const linked = new Set()
  for (const fm of Object.values(board?.meta?.factMeta || {})) {
    for (const oid of fm.evidenceObservationIds || []) linked.add(oid)
  }
  const list = board?.meta?.observations || []
  const fresh = list.filter(o => !linked.has(o.id))
  return (fresh.length ? fresh : list).slice(-maxItems)
}

/**
 * Decide whether a passing-signal tool result should become a refined Fact right away,
 * or stay in the Observation layer until concluded/confirmed.
 */
export function shouldPromoteToolResultToFact(analysis, config = {}) {
  const mode = config.toolFactMode || 'selective'
  if (mode === 'off') return false
  if (mode === 'all') return true
  if (analysis.action !== 'fact') return false

  const text = analysis.description || ''
  // File write/edit receipts are pure process steps; keep them in Observation layer by default.
  if (analysis.kind === 'mutator' && !analysis.isError && !/flag\{|已验证|verified.*pass/i.test(text)) return false
  // Ordinary plain reads are observations unless explicitly factual/high-signal endpoints or flags.
  if (analysis.kind === 'read' && !analysis.signals?.flags?.length) return false

  // Strong standalone conclusion signals qualify for immediate Fact promotion.
  if (analysis.signals?.flags?.length) return true
  if (/flag\{|cve-\d{4}-\d+/i.test(text)) return true
  if (/(?:自检|测试|验证|检查|探测)(?:全部|均)?(?:通过|成功|完成)|\bPASS(?:ED)?\b\s*(?:\d+|$|，|,)|已确认|已验证|确认存在|确认返回|确认产出/.test(text)) return true
  if (/endpoint\s*=\s*\S+.*返回\s*\d{3}/i.test(text)) return true
  // Explicit next-step clues create an immediate finding/negative fact so lead Intents have a concrete Fact source.
  if (analysis.leads?.length) return true
  // Blocking errors/negative results with high signal are already confirmed facts about failure.
  if (analysis.isError && analysis.category === 'negative' && analysis.score >= (config.minSignalScore ?? 4) + 2) return true
  // External network/MCP/tool probes reporting concrete endpoints, status codes or version strings qualify.
  if (analysis.kind === 'external' && analysis.score >= (config.minSignalScore ?? 4) + 2 && (analysis.signals?.urls?.length || analysis.signals?.ips?.some(ip => ip.includes(':')) || /\bv\d+\.\d+(?:\.\d+)?\b/.test(text))) {
    return true
  }
  return false
}
