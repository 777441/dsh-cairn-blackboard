// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
'use strict'

// Pure graph model + ARTEX-style layered layout shared by:
// - standalone board.html (file:// or http://)
// - DSH native React client panel (client.js)
// - Node unit tests

const NODE_META = {
  origin: { label: '起点', hex: '#64748b', bg: '#64748b', icon: 'flag' },
  goal: { label: '目标', hex: '#10b981', bg: '#10b981', icon: 'target' },
  intent: { label: '意图/待办', hex: '#3b82f6', bg: '#3b82f6', icon: 'compass' },
  fact: { label: '事实/结果', hex: '#f59e0b', bg: '#f59e0b', icon: 'flask' },
  finding: { label: '线索/发现', hex: '#f43f5e', bg: '#f43f5e', icon: 'bug' },
  negative: { label: '负结果', hex: '#ef4444', bg: '#ef4444', icon: 'alert' },
  hint: { label: '提示', hex: '#8b5cf6', bg: '#8b5cf6', icon: 'bulb' },
}

const EDGE_META = {
  derived: { label: '输入/依据', color: '#6366f1' },
  yields: { label: '产出/推导', color: '#f59e0b' },
  factLink: { label: '事实因果', color: '#6366f1' },
  explores: { label: '探索方向', color: '#3b82f6' },
  proves: { label: '达成 Goal', color: '#10b981' },
  hint: { label: 'Hint 提示', color: '#8b5cf6' },
}

function cleanInline(text, max = 150) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function factKind(board, f) {
  if (f.id === 'origin') return 'origin'
  if (f.id === 'goal') return 'goal'
  const cat = board.meta?.factMeta?.[f.id]?.category || 'fact'
  if (cat === 'negative') return 'negative'
  if (cat === 'finding') return 'finding'
  return 'fact'
}

function factLabel(board, f, kind) {
  if (kind === 'origin' || kind === 'goal') return NODE_META[kind].label
  const cat = board.meta?.factMeta?.[f.id]?.category || 'fact'
  return { fact: '事实', result: '结果', finding: '线索/发现', negative: '负结果', feedback: '反馈事实' }[cat] || '事实'
}

function compactSources(board, fid, limit = 8) {
  const list = board.meta?.sources?.[fid] || []
  const base = list.slice(-limit).reverse().map(s => ({
    tool: s.tool || s.kind || 'manual',
    kind: s.kind || 'manual',
    callId: s.callId || '',
    agentLabel: s.agentLabel || board.meta?.members?.[s.agentId]?.label || s.agentId || '',
    agentId: s.agentId || '',
    arguments: cleanInline(s.arguments || '', 500),
    excerpt: cleanInline(s.excerpt || '', 700),
    at: s.at || '',
  }))
  const obsIds = (board.meta?.factMeta?.[fid]?.evidenceObservationIds || []).slice(-4)
  const obsMap = new Map((board.meta?.observations || []).map(o => [o.id, o]))
  const obsSources = obsIds.map(oid => obsMap.get(oid)).filter(Boolean).reverse().map(o => ({
    tool: `证据 ${o.id}·${o.tool}`,
    kind: 'observation',
    callId: o.callId || '',
    agentLabel: o.agentLabel || '',
    agentId: o.agentId || '',
    arguments: cleanInline(o.arguments || '', 500),
    excerpt: cleanInline(o.description || o.excerpt || '', 700),
    at: o.createdAt || '',
  }))
  return [...obsSources, ...base].slice(0, limit + 4)
}

function intentStateText(board, i) {
  if (i.to === 'goal') return '已达成 Goal'
  if (i.to !== null) return '已收敛'
  return i.worker ? '进行中' : '未认领'
}

function memberLabel(board, wid) {
  if (!wid) return ''
  return board.meta?.members?.[wid]?.label || String(wid).slice(0, 18)
}

/**
 * Build the node-link model. mode='facts' collapses Intents into labeled Fact→Fact causal edges
 * (with dashed blue goal-directed links for still-open Intents). mode='cairn' keeps Intent cards
 * so edges read Fact → Intent → Fact, with an option to hide concluded Intent cards while rewiring
 * their direct causal links.
 */
function buildGraphModel(board, options = {}) {
  const mode = options.mode === 'cairn' ? 'cairn' : 'facts'
  const showHints = options.showHints !== false
  const hideConcludedIntents = mode === 'cairn' && options.hideConcludedIntents === true
  const showOpenGoalLinks = options.showOpenGoalLinks !== false
  const nodes = []
  const edges = []
  const nodeIds = new Set()
  const pushNode = n => {
    if (nodeIds.has(n.id)) return
    nodeIds.add(n.id)
    nodes.push(n)
  }
  const edgeSeen = new Set()
  const pushEdge = e => {
    if (!e.source || !e.target || e.source === e.target) return
    const key = e.id
    if (edgeSeen.has(key)) return
    edgeSeen.add(key)
    edges.push(e)
  }

  for (const f of board.facts || []) {
    const kind = factKind(board, f)
    const meta = board.meta?.factMeta?.[f.id] || {}
    pushNode({
      id: f.id,
      nodeType: 'fact',
      kind,
      label: factLabel(board, f, kind),
      summary: cleanInline(f.description, 150),
      full: String(f.description || ''),
      state: f.id === 'goal' && board.project?.status === 'completed' ? 'completed' : 'active',
      stateText: f.id === 'goal' && board.project?.status === 'completed' ? '已达成' : '',
      evidenceCount: meta.evidenceCount || 1,
      category: meta.category || (kind === 'origin' || kind === 'goal' ? kind : 'fact'),
      createdAt: meta.createdAt || board.project?.created_at || '',
      sources: compactSources(board, f.id, 8),
    })
  }

  const intentNodes = new Map()
  if (mode === 'cairn') {
    for (const i of board.intents || []) {
      if (hideConcludedIntents && i.to !== null) continue
      const cat = board.meta?.intentMeta?.[i.id]?.category || 'todo'
      const st = i.to === 'goal' ? 'completed' : (i.to !== null ? 'concluded' : (i.worker ? 'working' : 'unclaimed'))
      pushNode({
        id: i.id,
        nodeType: 'intent',
        kind: 'intent',
        label: cat === 'lead' ? '线索 Intent' : '意图 Intent',
        summary: cleanInline(i.description, 150),
        full: String(i.description || ''),
        state: st,
        stateText: intentStateText(board, i),
        worker: i.worker || '',
        workerLabel: memberLabel(board, i.worker),
        creator: memberLabel(board, i.creator) || i.creator || '',
        category: cat,
        createdAt: i.created_at || '',
        concludedAt: i.concluded_at || '',
        from: Array.from(i.from || []),
        to: i.to || null,
        sources: [],
      })
      intentNodes.set(i.id, i)
    }
  }

  if (mode === 'facts') {
    // Fact→Fact causal edges deduped by (source,target) so parallel conclusions don't overlap.
    const grouped = new Map()
    for (const i of board.intents || []) {
      if (i.to === 'goal' || i.to !== null) {
        const target = i.to === 'goal' ? 'goal' : i.to
        if (!nodeIds.has(target)) continue
        for (const src of i.from || []) {
          if (!nodeIds.has(src) || src === target) continue
          const key = `${src}->${target}`
          let g = grouped.get(key)
          if (!g) {
            g = { source: src, target, intentIds: [], rel: target === 'goal' ? 'proves' : 'factLink' }
            grouped.set(key, g)
          }
          if (!g.intentIds.includes(i.id)) g.intentIds.push(i.id)
        }
      } else if (showOpenGoalLinks && nodeIds.has('goal')) {
        for (const src of i.from || []) {
          if (!nodeIds.has(src)) continue
          pushEdge({
            id: `open:${i.id}:${src}`,
            source: src,
            target: 'goal',
            rel: 'explores',
            label: `${i.id} 探索中`,
            intentIds: [i.id],
            dashed: true,
            animated: Boolean(i.worker),
            description: i.description || '',
          })
        }
      }
    }
    for (const [key, g] of grouped) {
      const label = g.intentIds.length <= 2 ? g.intentIds.join(' · ') : `${g.intentIds[0]} 等${g.intentIds.length}步`
      pushEdge({
        id: `link:${key}`,
        source: g.source,
        target: g.target,
        rel: g.rel,
        label,
        intentIds: g.intentIds,
        dashed: false,
        animated: false,
      })
    }
  } else {
    for (const i of board.intents || []) {
      const isHiddenConcluded = hideConcludedIntents && i.to !== null
      const srcId = isHiddenConcluded ? null : (intentNodes.has(i.id) ? i.id : null)
      if (isHiddenConcluded) {
        const target = i.to === 'goal' ? 'goal' : i.to
        if (nodeIds.has(target)) {
          for (const src of i.from || []) {
            if (!nodeIds.has(src) || src === target) continue
            pushEdge({
              id: `by:${i.id}:${src}:${target}`,
              source: src,
              target,
              rel: target === 'goal' ? 'proves' : 'factLink',
              label: i.id,
              intentIds: [i.id],
            })
          }
        }
        continue
      }
      if (!srcId) continue
      for (const src of i.from || []) {
        if (!nodeIds.has(src)) continue
        pushEdge({
          id: `from:${src}:${i.id}`,
          source: src,
          target: i.id,
          rel: 'derived',
          label: '依据',
          intentIds: [i.id],
          animated: false,
        })
      }
      if (i.to !== null) {
        const target = i.to === 'goal' ? 'goal' : i.to
        if (nodeIds.has(target)) {
          pushEdge({
            id: `to:${i.id}:${target}`,
            source: i.id,
            target,
            rel: target === 'goal' ? 'proves' : 'yields',
            label: target === 'goal' ? '达成' : '产出',
            intentIds: [i.id],
            animated: false,
          })
        }
      } else if (showOpenGoalLinks && nodeIds.has('goal')) {
        pushEdge({
          id: `open:${i.id}:goal`,
          source: i.id,
          target: 'goal',
          rel: 'explores',
          label: '预期',
          intentIds: [i.id],
          dashed: true,
          animated: Boolean(i.worker),
        })
      }
    }
  }

  if (showHints) {
    const hints = (board.hints || []).slice(-30)
    for (const h of hints) {
      const id = `hint:${h.id}`
      pushNode({
        id,
        nodeType: 'hint',
        kind: 'hint',
        label: '提示 Hint',
        summary: cleanInline(h.content, 150),
        full: String(h.content || ''),
        state: 'hint',
        stateText: h.creator || '',
        createdAt: h.created_at || '',
        sources: [],
      })
      pushEdge({
        id: `hedge:${h.id}`,
        source: id,
        target: 'origin',
        rel: 'hint',
        label: 'Hint',
        dashed: true,
        intentIds: [],
      })
    }
  }

  return { mode, nodes, edges, meta: { nodeMeta: NODE_META, edgeMeta: EDGE_META } }
}

/** Lightweight metadata for models filtered in view: drop hidden kinds and rewire nothing else. */
function filterGraphModel(model, { hiddenKinds = [], search = '' } = {}) {
  const hidden = new Set(hiddenKinds)
  const q = String(search || '').trim().toLowerCase()
  let nodes = model.nodes.filter(n => !hidden.has(n.kind))
  if (q) nodes = nodes.filter(n => (n.id + ' ' + n.summary + ' ' + (n.full || '') + ' ' + (n.workerLabel || '')).toLowerCase().includes(q))
  const ids = new Set(nodes.map(n => n.id))
  const edges = model.edges.filter(e => ids.has(e.source) && ids.has(e.target))
  return { mode: model.mode, nodes, edges }
}

/**
 * Compute left-to-right layered coordinates for the blackboard graph.
 * Independently written: memoized DFS depth assignment with active-ancestor cycle guard,
 * followed by simultaneous neighbor-position relaxation within each rank bucket.
 */
function computeLayout(nodes, edges, options = {}) {
  const colGap = options.colW || 330
  const rowGap = options.rowH || 156
  const ids = nodes.map(n => n.id)
  const present = new Set(ids)
  const incoming = new Map(ids.map(id => [id, []]))
  const outgoing = new Map(ids.map(id => [id, []]))
  const adjacent = new Map(ids.map(id => [id, []]))
  for (const edge of edges) {
    if (!present.has(edge.source) || !present.has(edge.target) || edge.source === edge.target) continue
    incoming.get(edge.target).push(edge.source)
    outgoing.get(edge.source).push(edge.target)
    adjacent.get(edge.source).push(edge.target)
    adjacent.get(edge.target).push(edge.source)
  }

  // Identify cycle-closing back-edges so rank relaxation always runs on an acyclic subset.
  const color = new Map()
  const backEdges = new Set()
  for (const start of ids) {
    if (color.get(start)) continue
    const stack = [[start, 0]]
    color.set(start, 1)
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      const outs = outgoing.get(frame[0]) || []
      if (frame[1] >= outs.length) { color.set(frame[0], 2); stack.pop(); continue }
      const nxt = outs[frame[1]++]
      if (color.get(nxt) === 1) backEdges.add(`${frame[0]}:${nxt}`)
      else if (!color.get(nxt)) { color.set(nxt, 1); stack.push([nxt, 0]) }
    }
  }
  const forwardPairs = edges
    .filter(e => present.has(e.source) && present.has(e.target) && !backEdges.has(`${e.source}:${e.target}`))
    .map(e => [e.source, e.target])

  const ranks = new Map(ids.map(id => [id, 0]))
  for (let pass = 0; pass < ids.length; pass += 1) {
    let updated = false
    for (const [from, to] of forwardPairs) {
      const candidate = ranks.get(from) + 1
      if (candidate > ranks.get(to)) { ranks.set(to, candidate); updated = true }
    }
    if (!updated) break
  }

  let deepest = 0
  for (const d of ranks.values()) if (d > deepest) deepest = d
  const buckets = Array.from({ length: deepest + 1 }, () => [])
  for (const id of ids) buckets[ranks.get(id) || 0].push(id)

  // Simultaneous relaxation rounds: each round sorts buckets by average neighbor slot index.
  for (let round = 0; round < 6; round += 1) {
    const slotIndex = new Map()
    buckets.forEach(list => list.forEach((id, i) => slotIndex.set(id, i)))
    for (const list of buckets) {
      const ranked = list.map((id, fallback) => {
        const posns = (adjacent.get(id) || []).map(nid => slotIndex.get(nid)).filter(v => v !== undefined)
        const avg = posns.length ? posns.reduce((sum, v) => sum + v, 0) / posns.length : fallback
        return { id, avg, fallback }
      })
      ranked.sort((a, b) => (a.avg - b.avg) || (a.fallback - b.fallback))
      for (let i = 0; i < list.length; i += 1) list[i] = ranked[i].id
    }
  }

  const widest = Math.max(1, ...buckets.map(list => list.length))
  const centerSpan = (widest - 1) * rowGap * 0.5
  const coords = {}
  buckets.forEach((list, depth) => {
    list.forEach((id, i) => {
      coords[id] = { x: depth * colGap, y: centerSpan - (list.length - 1) * rowGap * 0.5 + i * rowGap }
    })
  })
  return coords
}

/** Approximate node bounds for fitView and MiniMap. Cards are CARD_W wide and about CARD_H tall. */
const CARD_W = 244
const CARD_H = 122

function graphBounds(nodes, pos) {
  if (!nodes.length) return { minX: 0, minY: 0, maxX: 800, maxY: 500, width: 800, height: 500 }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const n of nodes) {
    const p = pos[n.id]
    if (!p) continue
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x + CARD_W)
    maxY = Math.max(maxY, p.y + CARD_H)
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 800, maxY: 500, width: 800, height: 500 }
  return { minX, minY, maxX, maxY, width: Math.max(100, maxX - minX), height: Math.max(100, maxY - minY) }
}

module.exports = { NODE_META, EDGE_META, CARD_W, CARD_H, buildGraphModel, filterGraphModel, computeLayout, graphBounds, cleanInline }
