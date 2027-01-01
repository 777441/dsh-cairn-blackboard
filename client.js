// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
window.__ModuleLoader__.load({
  id: "dsh-cairn-blackboard",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const GraphCore = (() => { const m = { exports: {} }; (function(module, exports){// SPDX-License-Identifier: LicenseRef-MITNC-1.1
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

})(m, m.exports); return m.exports; })();
    const SHARED_CSS = "\n:root{color-scheme:dark;--bg:#0a0a0a;--dot:rgba(113,113,122,.42);--panel:rgba(23,23,26,.94);--panel-solid:#17171a;--text:#f4f4f5;--muted:#a1a1aa;--faint:#71717a;--border:rgba(255,255,255,.1);--card:#171717;--accent:#3b82f6;--soft:rgba(59,130,246,.15)}\n:root[data-theme=\"light\"]{color-scheme:light;--bg:#f0f2f7;--dot:rgba(148,163,184,.55);--panel:rgba(255,255,255,.95);--panel-solid:#ffffff;--text:#27272a;--muted:#52525b;--faint:#a1a1aa;--border:rgba(15,23,42,.1);--card:#ffffff;--accent:#2563eb;--soft:rgba(37,99,235,.1)}\n*{box-sizing:border-box}html,body{height:100%;margin:0;overflow:hidden}\nbody{background:var(--bg);color:var(--text);font:13px/1.45 system-ui,\"Segoe UI\",\"Microsoft YaHei\",sans-serif}\nbutton,input,select{font:inherit;color:inherit}\nbutton{cursor:pointer}\n.app{height:100%;display:flex;flex-direction:column}\n.topbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--border);background:var(--panel);z-index:20;min-height:50px}\n.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px;margin-right:4px;white-space:nowrap}\n.status-pill{padding:2px 9px;border-radius:999px;font-size:11px;font-weight:600;background:var(--border)}\n.status-pill[data-status=\"active\"]{background:rgba(16,185,129,.16);color:#10b981}\n.status-pill[data-status=\"completed\"]{background:rgba(16,185,129,.22);color:#10b981}\n.status-pill[data-status=\"stopped\"]{background:rgba(239,68,68,.18);color:#ef4444}\n.meta-line{font-size:11px;color:var(--muted);white-space:nowrap}\n.sep{width:1px;height:22px;background:var(--border);margin:0 2px}\n.seg{display:inline-flex;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--panel-solid)}\n.seg button{border:0;background:transparent;padding:5px 10px;font-size:12px}\n.seg button.active{background:var(--accent);color:#fff}\n.btn,.sel,.search{border:1px solid var(--border);background:var(--panel-solid);border-radius:8px;padding:5px 10px;font-size:12px}\n.btn:hover{background:var(--soft)}\n.sel{max-width:250px}\n.search{width:180px}\n.chk{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);white-space:nowrap}\n.live-wrap{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);margin-left:auto;white-space:nowrap}\n.live-dot{width:8px;height:8px;border-radius:50%;background:#a1a1aa}\n.live-dot.on{background:#10b981;box-shadow:0 0 0 3px rgba(16,185,129,.18)}\n.live-dot.off{background:#f59e0b}\n.stage-wrap{position:relative;flex:1;min-height:0;overflow:hidden}\n#stage{position:absolute;inset:0;overflow:hidden;background-color:var(--bg);background-image:radial-gradient(circle,var(--dot) 1px,transparent 1.2px);cursor:grab;touch-action:none}\n#stage:active{cursor:grabbing}\n#world{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;will-change:transform}\n#edgesSvg{position:absolute;left:0;top:0;width:2px;height:2px;overflow:visible;pointer-events:none}\n#nodesLayer{position:absolute;left:0;top:0}\n.gcard{position:absolute;width:244px;cursor:grab;pointer-events:auto;user-select:none;transform:translateZ(0)}\n.gcard:active{cursor:grabbing}\n.gcard-inner{background:var(--card);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 3px rgba(0,0,0,.22);transition:box-shadow .15s,border-color .15s;overflow:hidden}\n.gcard:hover .gcard-inner{box-shadow:0 8px 24px rgba(0,0,0,.32)}\n.gcard.is-selected .gcard-inner{border:2px solid #3b82f6;box-shadow:0 0 0 4px rgba(59,130,246,.22),0 10px 28px rgba(0,0,0,.3)}\n.gcard.is-live .gcard-inner{border-color:rgba(59,130,246,.65)}\n.gcard-head{display:flex;align-items:center;gap:7px;padding:10px 11px 4px}\n.gicon{width:24px;height:24px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;color:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25)}\n.gtitle{flex:1;font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.gbody{padding:0 11px 8px;font-size:12.5px;line-height:1.4;color:var(--muted);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;min-height:34px}\n.gfoot{display:flex;align-items:center;justify-content:space-between;padding:0 11px 9px;gap:6px}\n.gbadge{font-size:10px;padding:1px 6px;border-radius:5px;background:var(--border);color:var(--muted);white-space:nowrap}\n.gbadge.st-working,.gbadge.st-unclaimed{background:rgba(59,130,246,.16);color:#60a5fa}\n.gbadge.st-concluded{background:rgba(16,185,129,.15);color:#34d399}\n.gbadge.st-completed{background:rgba(16,185,129,.24);color:#10b981}\n.gid{font:10.5px/1.2 ui-monospace,Consolas,monospace;color:var(--faint)}\n.pulse-dot{width:8px;height:8px;border-radius:50%;background:#3b82f6;box-shadow:0 0 0 4px rgba(59,130,246,.2);animation:pulse 1.4s infinite}\n@keyframes pulse{50%{box-shadow:0 0 0 7px rgba(59,130,246,0)}}\n.evbadge{font-size:10px;color:#f59e0b;white-space:nowrap}\n.edge-label{font-size:10.5px;font-weight:600;paint-order:stroke;stroke:var(--bg);stroke-width:3.5px;stroke-linejoin:round}\n.edge-flow{animation:edgeFlow 1s linear infinite}\n@keyframes edgeFlow{to{stroke-dashoffset:-24}}\n.float-panel{position:absolute;background:var(--panel);border:1px solid var(--border);border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.25);backdrop-filter:blur(8px)}\n.legend{top:12px;left:12px;padding:10px 11px;max-width:520px;z-index:10}\n.lg-title{font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px;display:flex;justify-content:space-between;gap:12px}\n.lg-grid{display:flex;flex-wrap:wrap;gap:4px 8px}\n.lg-item{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;font-size:11px;padding:2px 4px;border-radius:6px;color:var(--text)}\n.lg-item:hover{background:var(--soft)}\n.lg-item.off{opacity:.32;text-decoration:line-through}\n.lg-icon{width:16px;height:16px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;color:#fff;flex:none}\n.lg-icon svg{width:10px;height:10px}\n.lg-count{font-size:10px;color:var(--faint);font-variant-numeric:tabular-nums}\n.lg-rels{display:flex;flex-wrap:wrap;gap:4px 12px;border-top:1px solid var(--border);margin-top:6px;padding-top:6px;font-size:10.5px;color:var(--muted)}\n.lg-rel{display:inline-flex;align-items:center;gap:5px}\n.lg-rel i{display:inline-block;width:15px;height:3px;border-radius:2px}\n.lg-path{margin-top:6px;font-size:10px;color:var(--faint);max-width:480px;overflow-wrap:anywhere}\n.controls{bottom:12px;left:12px;display:flex;flex-direction:column;padding:4px;gap:2px;z-index:10}\n.controls button{width:32px;height:30px;border:0;border-radius:6px;background:transparent;font-size:15px;color:var(--text)}\n.controls button:hover{background:var(--soft)}\n.minimap{right:12px;bottom:12px;width:196px;height:136px;padding:0;overflow:hidden;z-index:10}\n#minimapSvg{width:100%;height:100%;display:block;cursor:crosshair}\n.empty{position:absolute;inset:0;display:none;align-items:center;justify-content:center;color:var(--muted);pointer-events:none;font-size:14px}\n#drawer{position:absolute;top:0;right:0;bottom:0;width:370px;background:var(--panel-solid);border-left:1px solid var(--border);box-shadow:-10px 0 28px rgba(0,0,0,.2);z-index:30;display:none;flex-direction:column}\n#drawer.open{display:flex}\n.d-head{display:flex;align-items:center;gap:10px;padding:13px 14px;border-bottom:1px solid var(--border)}\n.d-title{flex:1;min-width:0;display:flex;flex-direction:column}\n.d-title b{font-size:14px}.d-title small{font:11px ui-monospace,Consolas,monospace;color:var(--muted)}\n.icon-btn{border:0;background:transparent;font-size:15px;color:var(--muted);padding:4px 6px;border-radius:6px}\n.icon-btn:hover{background:var(--soft)}\n.d-body{flex:1;overflow-y:auto;padding:4px 14px 20px}\n.d-sec{border-bottom:1px solid var(--border);padding:10px 0}\n.d-sec:last-child{border-bottom:0}\n.d-sec h4{margin:0 0 7px;font-size:12px;color:var(--muted)}\n.kv{display:flex;justify-content:space-between;gap:12px;padding:3px 0;font-size:12px}.kv span{color:var(--muted);flex:none}.kv b,.kv code{font-weight:500;text-align:right;word-break:break-all}\n.dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px}\n.full-text{margin:0;white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.55;user-select:text}\n.src-card{border:1px solid var(--border);border-radius:8px;padding:7px 8px;margin-bottom:6px;font-size:11px}\n.src-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.src-top span{color:var(--muted);margin-left:auto}\n.src-args{color:var(--muted);margin-top:3px;overflow-wrap:anywhere}\n.src-card pre,.json-pre{margin:5px 0 0;background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:7px;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:240px;overflow:auto;user-select:text}\n.rel-list{display:flex;flex-direction:column;gap:5px}\n.rel-item{display:flex;align-items:flex-start;gap:7px;text-align:left;border:1px solid var(--border);background:var(--bg);border-radius:8px;padding:6px 8px}\n.rel-item:hover{border-color:#3b82f6}\n.rel-txt{min-width:0;display:flex;flex-direction:column;gap:2px}.rel-txt b{font-weight:500;font-size:11.5px;overflow-wrap:anywhere}.rel-txt small{font-size:10px;color:var(--muted)}\n.d-row{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}\n.mini-btn{border:1px solid var(--border);background:transparent;border-radius:6px;padding:2px 8px;font-size:11px}\n.muted{color:var(--muted)}\n@media(max-width:760px){.search{width:120px}.legend{max-width:calc(100% - 24px)}.minimap{width:140px;height:100px}#drawer{width:min(370px,100vw)}}\n\n/* Client-only layout adjustments so styles also apply inside DSH shadowless shell */\n.cairn-scope .app{height:100%}\n.cairn-scope #stage{background-color:var(--bg);background-image:radial-gradient(circle,var(--dot) 1px,transparent 1.2px);cursor:grab;touch-action:none;position:absolute;inset:0;overflow:hidden}\n.cairn-scope #world{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;will-change:transform}\n.cairn-scope #edgesSvg{position:absolute;left:0;top:0;width:2px;height:2px;overflow:visible;pointer-events:none}\n.cairn-scope #nodesLayer{position:absolute;left:0;top:0}\n";
    const AppExports = (() => {
      const module = { exports: {} };
      // SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
'use strict'

// Source body for the DSH native Client bundle (built by scripts/build-client.mjs).
// Expects `require`, `GraphCore`, and `SHARED_CSS` to be injected by the wrapper.

const React = require('react')
const { useState, useEffect, useRef, useMemo, useCallback } = React
const G = GraphCore

function h(tag, props, ...children) {
  const p = props ? Object.assign({}, props) : {}
  const flat = children.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false && x !== '')
  return React.createElement(tag, p, ...flat)
}
function cx(...parts) { return parts.filter(Boolean).join(' ') }

const PANEL_ID = 'cairn-blackboard'
const API_PATH = '/api/cairn-blackboard/graph'

const sharedNav = {
  requestedRootId: '',
  listeners: new Set(),
  request(rootId, layout) {
    if (rootId) this.requestedRootId = String(rootId)
    for (const fn of this.listeners) fn(this.requestedRootId)
    layout?.selectPanel?.(PANEL_ID)
  },
}

const ICON_PATHS = {
  flag: 'M4 21V4m0 0h11l-2 4 2 4H4',
  flask: 'M9 3h6M10 3v6l-5 10a1.5 1.5 0 001.4 2h11.2a1.5 1.5 0 001.4-2L14 9V3M7 15h10',
  bug: 'M9 7a3 3 0 016 0M3 12h3m12 0h3M4 18l3-2m10 0l3 2M12 9v11',
  alert: 'M12 9v5m0 3v.5',
}

function IconSvg({ kind, size = 13 }) {
  const type = (G.NODE_META[kind] || G.NODE_META.fact).icon
  const s = size
  if (type === 'target') return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 }, h('circle', { cx: 12, cy: 12, r: 8 }), h('circle', { cx: 12, cy: 12, r: 3.5 }), h('circle', { cx: 12, cy: 12, r: 1, fill: 'currentColor' }))
  if (type === 'compass') return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 }, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M15.5 8.5l-2 5-5 2 2-5z', fill: 'currentColor' }))
  if (type === 'bulb') return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M9 18h6m-5 3h4M12 3a6 6 0 00-3.5 10.9c.8.6 1.5 1.2 1.5 2.1h4c0-.9.7-1.5 1.5-2.1A6 6 0 0012 3z' }))
  if (type === 'bug') return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }, h('rect', { x: 6, y: 7, width: 12, height: 13, rx: 6 }), h('path', { d: ICON_PATHS.bug }))
  return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: ICON_PATHS[type] || ICON_PATHS.flask }))
}

function SidebarGraphIcon({ size = 20, active }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: active ? '#3b82f6' : 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('circle', { cx: 5, cy: 12, r: 3 }),
    h('circle', { cx: 19, cy: 5, r: 3 }),
    h('circle', { cx: 19, cy: 19, r: 3 }),
    h('path', { d: 'M8 11l7.5-4.5M8 13l7.5 4.5M19 8v8' }),
  )
}

function edgePathD(e, pos) {
  const s = pos[e.source], t = pos[e.target]
  if (!s || !t) return ''
  const x0 = s.x + G.CARD_W, y0 = s.y + 52, x1 = t.x, y1 = t.y + 52
  const dx = Math.max(50, Math.abs(x1 - x0) * 0.5)
  return `M ${x0} ${y0} C ${x0 + dx} ${y0}, ${x1 - dx} ${y1}, ${x1} ${y1}`
}

async function postApi(body, signal) {
  const res = await fetch(API_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const json = await res.json()
  if (!res.ok || !json.ok) {
    const err = new Error(json?.error?.message || `HTTP ${res.status}`)
    err.status = res.status
    throw err
  }
  return json
}

function DetailDrawer({ selectedId, board, viewMode, onClose, onJump }) {
  const [copied, setCopied] = useState(false)
  if (!selectedId || !board) return null
  const model = G.buildGraphModel(board, { mode: viewMode, showHints: true })
  const fullModel = G.buildGraphModel(board, { mode: 'cairn', showHints: true })
  const n = model.nodes.find(x => x.id === selectedId)
  if (!n) return null
  const meta = G.NODE_META[n.kind] || G.NODE_META.fact
  const inc = [], out = []
  for (const e of fullModel.edges) {
    if (e.target === n.id) { const o = fullModel.nodes.find(x => x.id === e.source); if (o) inc.push(o) }
    if (e.source === n.id) { const t = fullModel.nodes.find(x => x.id === e.target); if (t) out.push(t) }
  }
  if (viewMode === 'facts') {
    for (const e of model.edges) {
      if (e.target === n.id && !inc.some(x => x.id === e.source)) { const o = model.nodes.find(x => x.id === e.source); if (o) inc.push(o) }
      if (e.source === n.id && !out.some(x => x.id === e.target)) { const t = model.nodes.find(x => x.id === e.target); if (t) out.push(t) }
    }
  }
  const raw = JSON.stringify(n.nodeType === 'fact' ? (board.facts.find(f => f.id === n.id) || n) : n, null, 2)
  const relList = (title, arr) => h('section', { className: 'd-sec', key: title },
    h('h4', null, `${title}（${arr.length}）`),
    h('div', { className: 'rel-list' },
      arr.slice(0, 60).map(rn => {
        const rm = G.NODE_META[rn.kind] || G.NODE_META.fact
        return h('button', { key: rn.id, type: 'button', className: 'rel-item', onClick: () => onJump(rn.id) },
          h('span', { className: 'lg-icon', style: { background: rm.bg } }, h(IconSvg, { kind: rn.kind })),
          h('span', { className: 'rel-txt' }, h('b', null, rn.summary.slice(0, 48)), h('small', null, `${rn.label} · #${rn.id}`)),
        )
      }),
      arr.length === 0 ? h('p', { className: 'muted' }, '无') : null,
    ),
  )
  return h('aside', { className: 'drawer-native', style: { position: 'absolute', top: 0, right: 0, bottom: 0, width: 370, background: 'var(--panel-solid)', borderLeft: '1px solid var(--border)', boxShadow: '-10px 0 28px rgba(0,0,0,.2)', zIndex: 30, display: 'flex', flexDirection: 'column' } },
    h('div', { className: 'd-head' },
      h('span', { className: 'gicon', style: { background: meta.bg, width: 32, height: 32 } }, h(IconSvg, { kind: n.kind, size: 15 })),
      h('div', { className: 'd-title' }, h('b', null, n.label), h('small', null, `#${n.id}`)),
      h('button', { type: 'button', className: 'icon-btn', onClick: onClose, title: '关闭' }, '✕'),
    ),
    h('div', { className: 'd-body' },
      h('section', { className: 'd-sec' },
        h('div', { className: 'kv' }, h('span', null, '类型'), h('b', null, n.label)),
        n.stateText ? h('div', { className: 'kv' }, h('span', null, '状态'), h('b', null, h('i', { className: 'dot', style: { background: meta.hex } }), n.stateText)) : null,
        n.workerLabel ? h('div', { className: 'kv' }, h('span', null, 'Worker'), h('code', null, n.workerLabel)) : null,
        n.creator ? h('div', { className: 'kv' }, h('span', null, 'Creator'), h('code', null, n.creator)) : null,
        n.createdAt ? h('div', { className: 'kv' }, h('span', null, '创建时间'), h('code', null, n.createdAt)) : null,
        n.concludedAt ? h('div', { className: 'kv' }, h('span', null, '收敛时间'), h('code', null, n.concludedAt)) : null,
        n.evidenceCount ? h('div', { className: 'kv' }, h('span', null, '证据条数'), h('b', null, String(n.evidenceCount))) : null,
      ),
      h('section', { className: 'd-sec' }, h('h4', null, n.nodeType === 'intent' ? '探索方向' : '完整内容'), h('p', { className: 'full-text' }, n.full)),
      n.sources?.length ? h('section', { className: 'd-sec' },
        h('h4', null, `可追溯来源（${n.sources.length}）`),
        n.sources.map((s, i) => h('div', { className: 'src-card', key: i },
          h('div', { className: 'src-top' }, h('b', null, s.tool), s.callId ? h('code', null, `#${String(s.callId).slice(0, 14)}`) : null, h('span', null, s.agentLabel)),
          s.arguments ? h('div', { className: 'src-args' }, s.arguments) : null,
          s.excerpt ? h('pre', null, s.excerpt) : null,
        )),
      ) : null,
      relList('上游来源节点', inc),
      relList('下游推导节点', out),
      h('section', { className: 'd-sec' },
        h('div', { className: 'd-row' },
          h('h4', null, '原始 JSON'),
          h('button', { type: 'button', className: 'mini-btn', onClick: () => { navigator.clipboard?.writeText(raw).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500) } }, copied ? '已复制' : '复制'),
        ),
        h('pre', { className: 'json-pre' }, raw),
      ),
    ),
  )
}

function BlackboardPage(props) {
  const rootRef = useRef(null)
  const stageRef = useRef(null)
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('cairn-graph-theme') || 'dark' } catch { return 'dark' } })
  const [boards, setBoards] = useState([])
  const [rootId, setRootId] = useState(() => sharedNav.requestedRootId || (() => { try { return localStorage.getItem('cairn-last-root') || '' } catch { return '' } })())
  const [board, setBoard] = useState(null)
  const [pos, setPos] = useState({})
  const [cam, setCam] = useState({ x: 100, y: 120, k: 0.8 })
  const [selectedId, setSelectedId] = useState(null)
  const [statusText, setStatusText] = useState('连接 DSH 黑板数据中…')
  const [liveOn, setLiveOn] = useState(false)
  const [viewOpts, setViewOpts] = useState({ mode: 'facts', showHints: true, hideConcludedIntents: false, hiddenKinds: [], search: '' })

  const posRef = useRef(pos); posRef.current = pos
  const camRef = useRef(cam); camRef.current = cam
  const boardRef = useRef(board); boardRef.current = board
  const rootIdRef = useRef(rootId); rootIdRef.current = rootId
  const viewOptsRef = useRef(viewOpts); viewOptsRef.current = viewOpts
  const manualRef = useRef({})
  const revRef = useRef(-1)
  const needFitRef = useRef(true)
  const draggingRef = useRef(false)
  const selectedRef = useRef(selectedId); selectedRef.current = selectedId

  const curModel = useCallback((b = boardRef.current, opts = viewOptsRef.current) => {
    if (!b) return { nodes: [], edges: [] }
    return G.filterGraphModel(G.buildGraphModel(b, opts), { hiddenKinds: opts.hiddenKinds, search: opts.search })
  }, [])

  const applyCamValue = useCallback(next => {
    camRef.current = next
    setCam(next)
  }, [])

  const fitViewWith = useCallback((nodes, posMap) => {
    const el = stageRef.current
    if (!el) return
    const b = G.graphBounds(nodes, posMap)
    const hasDrawer = Boolean(selectedRef.current)
    const w = Math.max(300, el.clientWidth - (hasDrawer ? 380 : 0))
    const hgt = Math.max(240, el.clientHeight - 40)
    const k = Math.min(1.15, Math.max(0.12, Math.min(w / (b.width + 140), hgt / (b.height + 120))))
    const cx = b.minX + b.width / 2, cy = b.minY + b.height / 2
    applyCamValue({ k, x: (w / 2 + (hasDrawer ? 170 : 0)) - cx * k, y: el.clientHeight / 2 - cy * k })
  }, [applyCamValue])

  const ingestBoard = useCallback((nextBoard, { forceFit = false, keepPositions = true } = {}) => {
    setBoard(nextBoard)
    revRef.current = nextBoard?.meta?.revision || 0
    const model = curModel(nextBoard)
    const autoPos = G.computeLayout(model.nodes, model.edges)
    const prevPos = keepPositions ? posRef.current : {}
    const merged = {}
    for (const n of model.nodes) merged[n.id] = manualRef.current[n.id] || prevPos[n.id] || autoPos[n.id]
    posRef.current = merged
    setPos(merged)
    if (forceFit || needFitRef.current) {
      needFitRef.current = false
      fitViewWith(model.nodes, merged)
    }
  }, [curModel, fitViewWith])

  // Switching board root resets layout options and forces a fresh fetch + fit.
  useEffect(() => {
    let manual = {}
    let savedOpts = {}
    try { manual = JSON.parse(localStorage.getItem('cairn-graph-pos:' + rootId) || '{}') || {} } catch {}
    try { savedOpts = JSON.parse(localStorage.getItem('cairn-graph-opts:' + rootId) || '{}') || {} } catch {}
    manualRef.current = manual
    const opts = { mode: 'facts', showHints: true, hideConcludedIntents: false, hiddenKinds: [], search: '', ...savedOpts }
    viewOptsRef.current = opts
    setViewOpts(opts)
    setSelectedId(null)
    revRef.current = -1
    needFitRef.current = true
    posRef.current = {}
    setPos({})
    try { if (rootId) localStorage.setItem('cairn-last-root', rootId) } catch {}
  }, [rootId])

  // Follow requests from header "黑板图" buttons.
  useEffect(() => {
    const fn = rid => { if (rid && rid !== rootIdRef.current) setRootId(rid) }
    sharedNav.listeners.add(fn)
    return () => sharedNav.listeners.delete(fn)
  }, [])

  // Initial boards list and chosen default root.
  useEffect(() => {
    let cancelled = false
    postApi({ op: 'boards' }).then(r => {
      if (cancelled) return
      const list = r.value?.boards || []
      setBoards(list)
      if (!rootIdRef.current && list.length) {
        const last = (() => { try { return localStorage.getItem('cairn-last-root') } catch { return '' } })()
        const pick = list.find(x => x.rootId === last)?.rootId || list[0].rootId
        setRootId(pick)
      }
    }).catch(() => setStatusText('无法连接 DSH 黑板 API（插件 Host 半端未就绪）'))
    return () => { cancelled = true }
  }, [])

  // Poll graph updates with revision check so unchanged data never re-renders or interrupts drags.
  useEffect(() => {
    let stopped = false
    const load = async force => {
      if (stopped || (!force && (document.visibilityState === 'hidden' || draggingRef.current))) return
      const el = rootRef.current
      if (!force && el && !el.offsetParent) return // hidden main panel tab
      const key = rootIdRef.current
      if (!key) { setBoard(null); posRef.current = {}; setPos({}); setStatusText('暂无黑板：发送任务消息后自动创建，或从下拉框选择历史黑板'); return }
      try {
        const json = await postApi({ op: 'graph', rootSessionId: key, revision: force ? -1 : revRef.current, strictRoot: true })
        if (stopped) return
        setLiveOn(true)
        if (json.unchanged) { setStatusText(`实时已连接 · 修订 #${revRef.current}`); return }
        if (json.value?.board) {
          if (json.value.boards) setBoards(json.value.boards)
          const nextBoard = json.value.board
          if (!key) { setRootId(nextBoard.meta?.rootSessionId || '') }
          ingestBoard(nextBoard, { keepPositions: true })
          setStatusText(`实时已连接 · 修订 #${nextBoard.meta?.revision || 0}`)
        }
      } catch (err) {
        if (!stopped && err?.status === 404) {
          setBoard(null); posRef.current = {}; setPos({}); revRef.current = -1
          setStatusText('该黑板已被删除或不存在；请从顶部下拉框切换其他黑板')
        } else if (!stopped) {
          setLiveOn(false); setStatusText(`连接失败：${err?.message || err}（保留当前图）`)
        }
      }
    }
    const kick = setTimeout(() => load(true), 30)
    const timer = setInterval(() => load(false), 2500)
    return () => { stopped = true; clearTimeout(kick); clearInterval(timer) }
  }, [rootId, ingestBoard])

  // Non-passive wheel zoom listener on stage DOM node.
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = ev => {
      ev.preventDefault()
      const r = el.getBoundingClientRect()
      const mx = ev.clientX - r.left, my = ev.clientY - r.top
      const c = camRef.current
      const k2 = Math.min(2.6, Math.max(0.12, c.k * Math.exp(-ev.deltaY * 0.0012)))
      applyCamValue({ k: k2, x: mx - (mx - c.x) * (k2 / c.k), y: my - (my - c.y) * (k2 / c.k) })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [applyCamValue])

  const applyViewOpts = useCallback(patch => {
    const next = { ...viewOptsRef.current, ...patch }
    viewOptsRef.current = next
    setViewOpts(next)
    try { localStorage.setItem('cairn-graph-opts:' + rootIdRef.current, JSON.stringify(next)) } catch {}
    const model = curModel(boardRef.current, next)
    const autoPos = G.computeLayout(model.nodes, model.edges)
    const merged = {}
    for (const n of model.nodes) merged[n.id] = manualRef.current[n.id] || posRef.current[n.id] || autoPos[n.id]
    posRef.current = merged
    setPos(merged)
  }, [curModel])

  const switchMode = mode => {
    manualRef.current = {}
    try { localStorage.setItem('cairn-graph-pos:' + rootIdRef.current, '{}') } catch {}
    posRef.current = {}
    applyViewOpts({ mode })
    const model = curModel(boardRef.current, viewOptsRef.current)
    const autoPos = G.computeLayout(model.nodes, model.edges)
    const merged = {}
    for (const n of model.nodes) merged[n.id] = autoPos[n.id]
    posRef.current = merged
    setPos(merged)
    setTimeout(() => fitViewWith(model.nodes, merged), 10)
  }

  const zoomBy = factor => {
    const el = stageRef.current
    if (!el) return
    const c = camRef.current
    const mx = el.clientWidth / 2, my = el.clientHeight / 2
    const k2 = Math.min(2.6, Math.max(0.12, c.k * factor))
    applyCamValue({ k: k2, x: mx - (mx - c.x) * (k2 / c.k), y: my - (my - c.y) * (k2 / c.k) })
  }

  const onStagePointerDown = ev => {
    if (ev.button !== 0 && ev.button !== 1) return
    if (ev.target.closest('.gcard') || ev.target.closest('.float-panel')) return
    const sx = ev.clientX, sy = ev.clientY, ox = camRef.current.x, oy = camRef.current.y
    const onMove = e => applyCamValue({ ...camRef.current, x: ox + (e.clientX - sx), y: oy + (e.clientY - sy) })
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp) }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const onNodePointerDown = (ev, n) => {
    if (ev.button !== 0 || ev.target.closest('button')) return
    ev.stopPropagation()
    const id = n.id
    const sx = ev.clientX, sy = ev.clientY, orig = { ...(posRef.current[id] || { x: 0, y: 0 }) }
    let moved = false
    const onMove = e => {
      const dx = e.clientX - sx, dy = e.clientY - sy
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true; draggingRef.current = true
      const next = { ...posRef.current, [id]: { x: orig.x + dx / camRef.current.k, y: orig.y + dy / camRef.current.k } }
      posRef.current = next
      setPos(next)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp)
      draggingRef.current = false
      if (moved) {
        manualRef.current = { ...manualRef.current, [id]: posRef.current[id] }
        try { localStorage.setItem('cairn-graph-pos:' + rootIdRef.current, JSON.stringify(manualRef.current)) } catch {}
      } else setSelectedId(id)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const centerOnNode = id => {
    const p = posRef.current[id], el = stageRef.current
    if (!p || !el) return
    const targetW = el.clientWidth - (selectedRef.current || true ? 370 : 0)
    applyCamValue({ ...camRef.current, x: (el.clientWidth - 370) / 2 - (p.x + G.CARD_W / 2) * camRef.current.k, y: el.clientHeight / 2 - (p.y + 56) * camRef.current.k })
  }
  const onJump = id => {
    const fullM = curModel()
    const targetNode = G.buildGraphModel(boardRef.current, { mode: viewOptsRef.current.mode, showHints: true }).nodes.find(x => x.id === id)
    if (targetNode && viewOptsRef.current.hiddenKinds.includes(targetNode.kind)) {
      applyViewOpts({ hiddenKinds: viewOptsRef.current.hiddenKinds.filter(k => k !== targetNode.kind) })
    }
    if (viewOptsRef.current.search) applyViewOpts({ search: '' })
    setSelectedId(id)
    setTimeout(() => centerOnNode(id), 20)
  }

  const model = useMemo(() => curModel(board, viewOpts), [board, viewOpts, curModel])
  const fullBaseModel = useMemo(() => (board ? G.buildGraphModel(board, viewOpts) : { nodes: [] }), [board, viewOpts.mode, viewOpts.showHints, viewOpts.hideConcludedIntents])
  const counts = useMemo(() => {
    const c = {}
    for (const n of fullBaseModel.nodes) c[n.kind] = (c[n.kind] || 0) + 1
    return c
  }, [fullBaseModel])

  const selectedRelated = new Set()
  if (selectedId) for (const e of model.edges) if (e.source === selectedId || e.target === selectedId) selectedRelated.add(e.id)
  const edgeColors = [...new Set(model.edges.map(e => G.EDGE_META[e.rel]?.color || '#64748b'))]
  const selectedNodeInView = selectedId && model.nodes.some(n => n.id === selectedId) ? selectedId : null

  // Minimap viewBox including viewport.
  const gb = G.graphBounds(model.nodes, pos)
  const vwX = -cam.x / cam.k, vwY = -cam.y / cam.k, vwW = (stageRef.current?.clientWidth || 900) / cam.k, vwH = (stageRef.current?.clientHeight || 600) / cam.k
  const mmMinX = Math.min(gb.minX - 60, vwX), mmMinY = Math.min(gb.minY - 60, vwY)
  const mmMaxX = Math.max(gb.maxX + 60, vwX + vwW), mmMaxY = Math.max(gb.maxY + 60, vwY + vwH)

  return h('div', { ref: rootRef, className: 'app cairn-scope', 'data-theme': theme, style: { position: 'relative', width: '100%', height: '100%', minHeight: 0, background: 'var(--bg)', color: 'var(--text)' } },
    h('div', { className: 'topbar' },
      h('div', { className: 'brand' }, 'Cairn 黑板图', h('span', { className: 'status-pill', 'data-status': board?.project?.status || 'active' }, board?.project?.status || '…')),
      h('span', { className: 'meta-line' }, board ? `${board.project?.id || ''} · ${board.facts?.length || 0} Facts · ${board.intents?.length || 0} Intents` : ''),
      h('span', { className: 'sep' }),
      h('select', { className: 'sel', value: rootId, onChange: e => setRootId(e.target.value), title: '切换不同会话的黑板' },
        rootId && !boards.some(b => b.rootId === rootId) ? h('option', { value: rootId }, rootId) : null,
        boards.map(b => h('option', { key: b.rootId, value: b.rootId }, `${b.status === 'completed' ? '✓ ' : ''}${String(b.title || b.rootId).slice(0, 44)}`)),
      ),
      h('input', { className: 'search', value: viewOpts.search, placeholder: '搜索节点文字 / Fact id / worker…', onChange: e => applyViewOpts({ search: e.target.value }) }),
      h('div', { className: 'seg' },
        h('button', { type: 'button', className: viewOpts.mode === 'facts' ? 'active' : '', onClick: () => switchMode('facts'), title: '只显示事实节点，连线标注推导 Intent' }, '只看 Fact'),
        h('button', { type: 'button', className: viewOpts.mode === 'cairn' ? 'active' : '', onClick: () => switchMode('cairn'), title: '同时显示 Fact 与蓝色 Intent 节点' }, 'Fact + Intent'),
      ),
      viewOpts.mode === 'cairn' ? h('label', { className: 'chk' }, h('input', { type: 'checkbox', checked: viewOpts.hideConcludedIntents, onChange: e => applyViewOpts({ hideConcludedIntents: e.target.checked }) }), '隐藏已收敛意图') : null,
      h('label', { className: 'chk' }, h('input', { type: 'checkbox', checked: viewOpts.showHints !== false, onChange: e => applyViewOpts({ showHints: e.target.checked }) }), 'Hints'),
      h('button', { type: 'button', className: 'btn', onClick: () => {
        manualRef.current = {}
        try { localStorage.setItem('cairn-graph-pos:' + rootIdRef.current, '{}') } catch {}
        const m = curModel()
        const autoPos = G.computeLayout(m.nodes, m.edges)
        posRef.current = autoPos; setPos(autoPos); fitViewWith(m.nodes, autoPos)
      } }, '自动整理'),
      h('button', { type: 'button', className: 'btn', onClick: () => fitViewWith(model.nodes, posRef.current) }, '适配视图'),
      h('button', { type: 'button', className: 'btn', onClick: () => {
        postApi({ op: 'graph', rootSessionId: rootIdRef.current, revision: -1 }).then(j => { if (j.value?.board) ingestBoard(j.value.board, { keepPositions: true }) }).catch(() => {})
      } }, '刷新'),
      h('button', { type: 'button', className: 'btn', style: { color: '#ef4444' }, title: '删除当前这块黑板的文件（不影响聊天会话）', onClick: async () => {
        const target = rootIdRef.current
        if (!target) return
        if (!window.confirm('确定删除这块黑板及其本地文件吗？\n\n只删除黑板数据（board.json / graph.yaml / board.html 等），不会删除或改动 DSH 聊天会话。\n此操作不可恢复。')) return
        try {
          const j = await postApi({ op: 'deleteBoard', rootSessionId: target })
          const nextBoards = j.value?.boards || []
          setBoards(nextBoards)
          try { localStorage.removeItem('cairn-graph-pos:' + target); localStorage.removeItem('cairn-graph-opts:' + target); localStorage.removeItem('cairn-last-root') } catch {}
          setSelectedId(null)
          manualRef.current = {}
          posRef.current = {}
          setPos({})
          setBoard(null)
          revRef.current = -1
          setRootId(nextBoards[0]?.rootId || '')
          if (!nextBoards.length) setStatusText('当前黑板已删除，暂无其他黑板')
        } catch (err) {
          window.alert('删除未完成：' + (err?.message || err))
        }
      } }, '删除此黑板'),
      h('button', { type: 'button', className: 'btn', onClick: () => {
        const t = theme === 'dark' ? 'light' : 'dark'
        setTheme(t); try { localStorage.setItem('cairn-graph-theme', t) } catch {}
      } }, '浅/深色'),
      h('div', { className: 'live-wrap' }, h('span', { className: cx('live-dot', liveOn ? 'on' : 'off') }), h('span', null, statusText), h('span', { className: 'meta-line' }, `修订 #${board?.meta?.revision || 0}`)),
    ),
    h('div', { className: 'stage-wrap', ref: stageRef },
      h('div', { id: 'stage', onPointerDown: onStagePointerDown, style: { backgroundSize: `${16 * cam.k}px ${16 * cam.k}px`, backgroundPosition: `${cam.x}px ${cam.y}px` } },
        h('div', { id: 'world', style: { transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})` } },
          h('svg', { id: 'edgesSvg' },
            h('defs', null, edgeColors.map(c => h('marker', { key: c, id: 'arr-' + c.slice(1), viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, h('path', { d: 'M 0 1 L 9 5 L 0 9 z', fill: c })))),
            model.edges.map(e => {
              const m = G.EDGE_META[e.rel] || G.EDGE_META.derived
              const hl = selectedRelated.has(e.id)
              const mx = pos[e.source] && pos[e.target] ? (pos[e.source].x + G.CARD_W + pos[e.target].x) / 2 : 0
              const my = pos[e.source] && pos[e.target] ? (pos[e.source].y + pos[e.target].y) / 2 + 42 : 0
              return h('g', { key: e.id, style: { pointerEvents: 'none' } },
                h('path', {
                  d: edgePathD(e, pos), fill: 'none', stroke: m.color,
                  strokeWidth: hl ? 2.8 : 2,
                  strokeOpacity: selectedId ? (hl ? 0.95 : 0.16) : (e.dashed ? 0.5 : 0.62),
                  strokeDasharray: e.dashed ? (e.animated ? '7 5' : '5 5') : undefined,
                  className: e.animated ? 'edge-flow' : '',
                  'markerEnd': `url(#arr-${m.color.slice(1)})`,
                }),
                e.label ? h('text', { x: mx, y: my, textAnchor: 'middle', className: 'edge-label', fill: m.color, style: { opacity: selectedId && !hl ? 0.2 : 0.95 } }, e.label) : null,
              )
            }),
          ),
          h('div', { id: 'nodesLayer' },
            model.nodes.map(n => {
              const m = G.NODE_META[n.kind] || G.NODE_META.fact
              const p = pos[n.id] || { x: 0, y: 0 }
              const sel = selectedId === n.id
              const live = n.state === 'working'
              return h('div', {
                key: n.id, 'data-node-id': n.id, className: cx('gcard', sel && 'is-selected', live && 'is-live'),
                style: { left: p.x, top: p.y },
                onPointerDown: ev => onNodePointerDown(ev, n),
              },
                h('div', { className: 'gcard-inner' },
                  h('div', { className: 'gcard-head' },
                    h('span', { className: 'gicon', style: { background: m.bg } }, h(IconSvg, { kind: n.kind })),
                    h('span', { className: 'gtitle' }, n.label),
                    live ? h('span', { className: 'pulse-dot' }) : null,
                    n.kind === 'fact' && n.evidenceCount > 1 ? h('span', { className: 'evbadge' }, `证据×${n.evidenceCount}`) : null,
                  ),
                  h('div', { className: 'gbody' }, n.summary),
                  h('div', { className: 'gfoot' },
                    h('span', { className: cx('gbadge', `st-${n.state}`) }, n.stateText || n.label),
                    h('span', { className: 'gid' }, `#${n.id}`),
                  ),
                ),
              )
            }),
          ),
        ),
      ),
      h('div', { className: 'float-panel legend', style: { position: 'absolute', top: 12, left: 12, zIndex: 10, maxWidth: 540, background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, padding: 10 } },
        h('div', { className: 'lg-title' }, '图例（点击筛选显隐 · 拖节点移动 · 滚轮缩放 · 拖空白平移 · 点卡片看来源）'),
        h('div', { className: 'lg-grid' },
          ['origin', 'goal', 'fact', 'finding', 'negative', ...(viewOpts.mode === 'cairn' ? ['intent'] : []), 'hint'].map(k => {
            const m = G.NODE_META[k]
            const off = viewOpts.hiddenKinds.includes(k)
            return h('button', { key: k, type: 'button', className: cx('lg-item', off && 'off'), onClick: () => applyViewOpts({ hiddenKinds: off ? viewOpts.hiddenKinds.filter(x => x !== k) : [...viewOpts.hiddenKinds, k] }) },
              h('span', { className: 'lg-icon', style: { background: m.bg } }, h(IconSvg, { kind: k, size: 10 })),
              h('span', null, m.label), h('span', { className: 'lg-count' }, String(counts[k] || 0)),
            )
          }),
        ),
        h('div', { className: 'lg-rels' }, ['factLink', 'derived', 'yields', 'explores', 'proves'].map(r => {
          const m = G.EDGE_META[r]
          return h('span', { key: r, className: 'lg-rel' }, h('i', { style: { background: m.color } }), m.label)
        })),
      ),
      h('div', { className: 'float-panel controls', style: { position: 'absolute', bottom: 12, left: 12, zIndex: 10, background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, display: 'flex', flexDirection: 'column', padding: 4 } },
        h('button', { type: 'button', onClick: () => zoomBy(1.25), title: '放大' }, '+'),
        h('button', { type: 'button', onClick: () => zoomBy(0.8), title: '缩小' }, '−'),
        h('button', { type: 'button', onClick: () => fitViewWith(model.nodes, posRef.current), title: '适配' }, '⤢'),
      ),
      h('div', { className: 'float-panel minimap', style: { position: 'absolute', right: selectedNodeInView ? 382 : 12, bottom: 12, zIndex: 10, width: 196, height: 136, background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' } },
        h('svg', {
          id: 'minimapSvg', viewBox: `${mmMinX} ${mmMinY} ${mmMaxX - mmMinX} ${mmMaxY - mmMinY}`, style: { width: '100%', height: '100%', display: 'block', cursor: 'crosshair' },
          onPointerDown: ev => {
            const jump = e2 => {
              const r = ev.currentTarget.getBoundingClientRect()
              const wx = mmMinX + ((e2.clientX - r.left) / r.width) * (mmMaxX - mmMinX)
              const wy = mmMinY + ((e2.clientY - r.top) / r.height) * (mmMaxY - mmMinY)
              applyCamValue({ ...camRef.current, x: (stageRef.current?.clientWidth || 900) / 2 - wx * camRef.current.k, y: (stageRef.current?.clientHeight || 600) / 2 - wy * camRef.current.k })
            }
            jump(ev)
            const mv = e2 => jump(e2)
            const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up) }
            window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up)
          },
        },
          model.nodes.map(n => pos[n.id] ? h('rect', { key: n.id, x: pos[n.id].x, y: pos[n.id].y, width: G.CARD_W, height: G.CARD_H, rx: 12, fill: (G.NODE_META[n.kind] || {}).hex || '#64748b' }) : null),
          h('rect', { x: vwX, y: vwY, width: vwW, height: vwH, fill: 'rgba(59,130,246,.10)', stroke: '#3b82f6', strokeWidth: (mmMaxX - mmMinX) / 320 }),
        ),
      ),
      model.nodes.length === 0 ? h('div', { className: 'empty', style: { display: 'flex' } }, board ? '当前筛选条件下没有节点，可点图例或清空搜索恢复。' : '正在加载黑板数据…') : null,
      selectedNodeInView ? h(DetailDrawer, { selectedId, board, viewMode: viewOpts.mode, onClose: () => setSelectedId(null), onJump }) : null,
    ),
  )
}

module.exports = { BlackboardPage, SidebarGraphIcon, PANEL_ID, sharedNav, postApi, G }

      return module.exports;
    })();
    const { BlackboardPage, SidebarGraphIcon, PANEL_ID, sharedNav } = AppExports;
    let clientCtxRef = null;
    function HeaderAction(props) {
      const ReactRef = require('react');
      const label = '黑板图';
      return ReactRef.createElement('button', {
        type: 'button',
        onClick: () => sharedNav.request(props.sessionId || '', clientCtxRef?.get?.('layout')),
        title: '打开 Cairn 因果黑板图（可拖动节点、查看连线事实）',
        style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 9px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.28))', background: 'transparent', cursor: 'pointer', fontSize: 12 },
      },
        ReactRef.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 }, ReactRef.createElement('circle', { cx: 5, cy: 12, r: 3 }), ReactRef.createElement('circle', { cx: 19, cy: 5, r: 3 }), ReactRef.createElement('circle', { cx: 19, cy: 19, r: 3 }), ReactRef.createElement('path', { d: 'M8 11l7.5-4.5M8 13l7.5 4.5M19 8v8' })),
        label,
      );
    }
    module.exports = {
      name: 'dsh-cairn-blackboard-client',
      inject: ['slots'],
      apply(ctx) {
        clientCtxRef = ctx;
        ctx.effect(() => {
          const styleEl = document.createElement('style');
          styleEl.setAttribute('data-cairn-blackboard', '1');
          styleEl.textContent = SHARED_CSS;
          document.head.appendChild(styleEl);
          return () => styleEl.remove();
        }, 'cairn-blackboard: client styles');
        const safeInject = (slotKey, fn) => {
          try { return ctx.slots.inject(slotKey, fn) } catch (err) { console.warn('[cairn] slot unavailable', slotKey, err); return () => {} }
        };
        ctx.effect(() => {
          const d1 = safeInject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 35, label: () => '黑板图' }, SidebarGraphIcon));
          const d2 = safeInject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, BlackboardPage));
          const d3 = safeInject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'cairn-graph-open', order: 30, label: () => '黑板图' }, HeaderAction));
          return () => { try { d1?.() } catch {} try { d2?.() } catch {} try { d3?.() } catch {} };
        }, 'cairn-blackboard: graph slots');
      },
    };
    return module.exports;
  },
});
