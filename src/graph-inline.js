// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
/* Cairn ARTEX-style interactive blackboard graph — vanilla browser engine (no external deps).
 * Shared graph model and layered layout are provided by global CairnGraphCore. */
(function () {
  const G = window.CairnGraphCore
  const payloadEl = document.getElementById('cairn-payload')
  const initial = payloadEl ? JSON.parse(payloadEl.textContent || '{}') : {}
  const stage = document.getElementById('stage')
  const world = document.getElementById('world')
  const nodesLayer = document.getElementById('nodesLayer')
  const edgesSvg = document.getElementById('edgesSvg')
  const drawer = document.getElementById('drawer')
  const legendEl = document.getElementById('legendBody')
  const minimapSvg = document.getElementById('minimapSvg')
  const statusText = document.getElementById('statusText')
  const liveDot = document.getElementById('liveDot')
  const boardSelect = document.getElementById('boardSelect')
  const searchInput = document.getElementById('searchInput')
  const pos = {}
  let manualPos = {}
  let board = initial.board || null
  let currentRootId = initial.rootId || board?.meta?.rootSessionId || ''
  let boardList = initial.boards || []
  let selectedId = null
  let draggingNode = false
  let liveConnected = false
  let liveUrl = null
  let lastRevision = board?.meta?.revision || 0
  let cam = { x: 80, y: 80, k: 1 }
  const viewOpts = { mode: 'facts', showHints: true, hideConcludedIntents: false, hiddenKinds: [], search: '' }
  const nodeEls = new Map()
  const edgeEls = new Map()

  const THEME_KEY = 'cairn-graph-theme'
  function setTheme(t) {
    document.documentElement.dataset.theme = t
    document.documentElement.style.colorScheme = t
    try { localStorage.setItem(THEME_KEY, t) } catch (e) {}
  }
  setTheme(localStorage.getItem(THEME_KEY) || 'dark')

  function loadPositions(rootId) {
    manualPos = {}
    try { manualPos = JSON.parse(localStorage.getItem('cairn-graph-pos:' + rootId) || '{}') || {} } catch (e) {}
  }
  function savePositions() {
    try { localStorage.setItem('cairn-graph-pos:' + currentRootId, JSON.stringify(manualPos)) } catch (e) {}
  }
  function loadViewOpts(rootId) {
    try {
      const saved = JSON.parse(localStorage.getItem('cairn-graph-opts:' + rootId) || '{}')
      if (saved && typeof saved === 'object') Object.assign(viewOpts, saved)
    } catch (e) {}
  }
  function saveViewOpts() {
    try { localStorage.setItem('cairn-graph-opts:' + currentRootId, JSON.stringify(viewOpts)) } catch (e) {}
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  }

  function iconSvg(kind) {
    const type = G.NODE_META[kind] ? G.NODE_META[kind].icon : 'flask'
    const paths = {
      flag: '<path d="M4 21V4m0 0h11l-2 4 2 4H4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      target: '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
      compass: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15.5 8.5l-2 5-5 2 2-5z" fill="currentColor"/>',
      flask: '<path d="M9 3h6M10 3v6l-5 10a1.5 1.5 0 001.4 2h11.2a1.5 1.5 0 001.4-2L14 9V3M7 15h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
      bug: '<rect x="6" y="7" width="12" height="13" rx="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 7a3 3 0 016 0M3 12h3m12 0h3M4 18l3-2m10 0l3 2M12 9v11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
      alert: '<path d="M12 3l10 18H2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 9v5m0 3v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
      bulb: '<path d="M9 18h6m-5 3h4M12 3a6 6 0 00-3.5 10.9c.8.6 1.5 1.2 1.5 2.1h4c0-.9.7-1.5 1.5-2.1A6 6 0 0012 3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    }
    return `<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">${paths[type] || paths.flask}</svg>`
  }

  function curModel() {
    if (!board) return { nodes: [], edges: [] }
    const m = G.buildGraphModel(board, viewOpts)
    return G.filterGraphModel(m, { hiddenKinds: viewOpts.hiddenKinds, search: viewOpts.search })
  }

  function applyBoard(nextBoard, { initialFit = false, keepPositions = true } = {}) {
    board = nextBoard
    lastRevision = board?.meta?.revision || 0
    currentRootId = board?.meta?.rootSessionId || currentRootId
    const model = curModel()
    const autoPos = G.computeLayout(model.nodes, model.edges)
    const prevPos = keepPositions ? { ...pos } : {}
    for (const k of Object.keys(pos)) delete pos[k]
    for (const n of model.nodes) pos[n.id] = manualPos[n.id] || prevPos[n.id] || autoPos[n.id]
    render(model)
    if (initialFit) fitView()
    renderHeader()
  }

  function applyFilters() {
    if (!board) return
    const model = curModel()
    const autoPos = G.computeLayout(model.nodes, model.edges)
    for (const n of model.nodes) {
      if (!pos[n.id]) pos[n.id] = autoPos[n.id]
    }
    saveViewOpts()
    render(model)
    renderLegend(model)
  }

  function applyCam() {
    world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`
    const gap = 16 * cam.k
    stage.style.backgroundSize = `${gap}px ${gap}px`
    stage.style.backgroundPosition = `${cam.x}px ${cam.y}px`
    renderMinimapViewport()
  }

  function fitView() {
    const model = curModel()
    const b = G.graphBounds(model.nodes, pos)
    const w = Math.max(300, stage.clientWidth - (selectedId ? 380 : 0))
    const h = Math.max(240, stage.clientHeight - 40)
    const k = Math.min(1.15, Math.max(0.12, Math.min(w / (b.width + 140), h / (b.height + 120))))
    const centerWorldX = b.minX + b.width / 2
    const centerWorldY = b.minY + b.height / 2
    const cx = w / 2 + (selectedId ? 170 : 0)
    cam = { k, x: cx - centerWorldX * k, y: (stage.clientHeight / 2) - centerWorldY * k }
    applyCam()
  }

  function zoomBy(factor, cx, cy) {
    const r = stage.getBoundingClientRect()
    const mx = cx !== undefined ? cx - r.left : stage.clientWidth / 2
    const my = cy !== undefined ? cy - r.top : stage.clientHeight / 2
    const k2 = Math.min(2.6, Math.max(0.12, cam.k * factor))
    cam.x = mx - (mx - cam.x) * (k2 / cam.k)
    cam.y = my - (my - cam.y) * (k2 / cam.k)
    cam.k = k2
    applyCam()
  }

  function edgePath(e, positions) {
    const s = positions[e.source]
    const t = positions[e.target]
    if (!s || !t) return ''
    const x0 = s.x + G.CARD_W
    const y0 = s.y + 52
    const x1 = t.x
    const y1 = t.y + 52
    const dx = Math.max(50, Math.abs(x1 - x0) * 0.5)
    return `M ${x0} ${y0} C ${x0 + dx} ${y0}, ${x1 - dx} ${y1}, ${x1} ${y1}`
  }

  function edgeMid(e, positions) {
    const s = positions[e.source]
    const t = positions[e.target]
    if (!s || !t) return { x: 0, y: 0 }
    return { x: (s.x + G.CARD_W + t.x) / 2, y: (s.y + t.y) / 2 + 48 }
  }

  function render(model) {
    lastRenderedModel = model
    renderLegend(model)
    const activeIds = new Set(model.nodes.map(n => n.id))
    for (const [id, el] of nodeEls) {
      if (!activeIds.has(id)) { el.remove(); nodeEls.delete(id) }
    }
    for (const n of model.nodes) {
      const meta = G.NODE_META[n.kind] || G.NODE_META.fact
      let el = nodeEls.get(n.id)
      const p = pos[n.id] || { x: 0, y: 0 }
      const selected = selectedId === n.id
      const live = n.state === 'working'
      if (!el) {
        el = document.createElement('div')
        el.dataset.nodeId = n.id
        el.addEventListener('pointerdown', onNodePointerDown)
        nodesLayer.appendChild(el)
        nodeEls.set(n.id, el)
      }
      el.className = `gcard ${selected ? 'is-selected' : ''} ${live ? 'is-live' : ''}`
      el.style.left = p.x + 'px'
      el.style.top = p.y + 'px'
      el.innerHTML = `<div class="gcard-inner" style="border-color:${selected ? '#3b82f6' : ''}">
        <div class="gcard-head">
          <span class="gicon" style="background:${meta.bg}">${iconSvg(n.kind)}</span>
          <span class="gtitle">${esc(n.label)}</span>
          ${live ? '<span class="pulse-dot"></span>' : ''}
          ${n.kind === 'fact' && n.evidenceCount > 1 ? `<span class="evbadge">证据×${n.evidenceCount}</span>` : ''}
        </div>
        <div class="gbody">${esc(n.summary)}</div>
        <div class="gfoot">
          <span class="gbadge st-${esc(n.state)}">${esc(n.stateText || n.label)}</span>
          <span class="gid">#${esc(n.id)}</span>
        </div>
      </div>`
    }
    renderEdges(model)

    const edgeIds = new Set(model.edges.map(e => e.id))
    for (const [id, els] of edgeEls) {
      if (!edgeIds.has(id)) { els.group.remove(); edgeEls.delete(id) }
    }
    const emptyEl = document.getElementById('emptyState')
    if (emptyEl) emptyEl.style.display = model.nodes.length ? 'none' : 'flex'
    renderMinimap(model)
    if (selectedId) renderDrawer()
  }

  function renderEdges(model) {
    const defs = edgesSvg.querySelector('defs') || (() => { const d = document.createElementNS('http://www.w3.org/2000/svg', 'defs'); edgesSvg.appendChild(d); return d })()
    const needColors = [...new Set(model.edges.map(e => G.EDGE_META[e.rel]?.color || '#64748b'))]
    const defSig = needColors.join(',')
    if (defs.dataset.sig !== defSig) {
      defs.dataset.sig = defSig
      defs.innerHTML = needColors.map(c => {
        const id = 'arr-' + c.slice(1)
        return `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="${c}"/></marker>`
      }).join('')
    }
    const relatedEdgeIds = new Set()
    if (selectedId) {
      for (const e of model.edges) if (e.source === selectedId || e.target === selectedId) relatedEdgeIds.add(e.id)
    }
    for (const e of model.edges) {
      const meta = G.EDGE_META[e.rel] || G.EDGE_META.derived
      const d = edgePath(e, pos)
      let pack = edgeEls.get(e.id)
      if (!pack) {
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        path.setAttribute('fill', 'none')
        path.setAttribute('marker-end', `url(#arr-${meta.color.slice(1)})`)
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text')
        text.setAttribute('text-anchor', 'middle')
        text.setAttribute('class', 'edge-label')
        group.appendChild(path)
        group.appendChild(text)
        group.style.pointerEvents = 'none'
        edgesSvg.appendChild(group)
        pack = { group, path, text }
        edgeEls.set(e.id, pack)
      }
      pack.path.setAttribute('d', d)
      pack.path.setAttribute('stroke', meta.color)
      pack.path.setAttribute('stroke-width', relatedEdgeIds.has(e.id) ? '2.8' : '2')
      pack.path.setAttribute('stroke-opacity', selectedId ? (relatedEdgeIds.has(e.id) ? '0.95' : '0.18') : (e.dashed ? '0.5' : '0.62'))
      if (e.dashed || e.animated) pack.path.setAttribute('stroke-dasharray', e.animated ? '7 5' : '5 5')
      else pack.path.removeAttribute('stroke-dasharray')
      pack.path.setAttribute('class', e.animated ? 'edge-flow' : '')
      const mid = edgeMid(e, pos)
      pack.text.setAttribute('x', mid.x)
      pack.text.setAttribute('y', mid.y - 6)
      pack.text.setAttribute('fill', meta.color)
      pack.text.textContent = e.label || meta.label
      pack.text.style.opacity = selectedId && !relatedEdgeIds.has(e.id) ? '0.2' : '0.95'
    }
  }

  function renderHeader() {
    if (!board) return
    const st = board.project?.status || 'active'
    const pill = document.getElementById('statusPill')
    pill.textContent = st
    pill.dataset.status = st
    document.getElementById('projMeta').textContent = `${board.project?.id || ''} · ${board.facts?.length || 0} Facts · ${board.intents?.length || 0} Intents`
    document.getElementById('revLabel').textContent = `修订 #${board.meta?.revision || 0}`
    document.title = `Cairn 黑板图 · ${board.project?.id || 'board'}`
    document.getElementById('btnAutoLayout').disabled = false
    renderBoardOptions()
  }

  function renderBoardOptions() {
    if (!boardList.length) return
    const sig = boardList.map(b => b.rootId + ':' + b.title).join('|')
    if (boardSelect.dataset.sig === sig) { boardSelect.value = currentRootId; return }
    boardSelect.dataset.sig = sig
    boardSelect.innerHTML = boardList.map(b => `<option value="${esc(b.rootId)}">${esc((b.title || b.rootId).slice(0, 46))}</option>`).join('')
    boardSelect.value = currentRootId
  }

  function renderLegend(model) {
    const counts = {}
    if (board) {
      for (const n of G.buildGraphModel(board, viewOpts).nodes) counts[n.kind] = (counts[n.kind] || 0) + 1
    }
    const order = ['origin', 'goal', 'fact', 'finding', 'negative', ...(viewOpts.mode === 'cairn' ? ['intent'] : []), 'hint']
    legendEl.innerHTML = `<div class="lg-grid">${order.map(k => {
      const m = G.NODE_META[k]
      const off = viewOpts.hiddenKinds.includes(k)
      return `<button type="button" class="lg-item ${off ? 'off' : ''}" data-kind="${k}" title="点击${off ? '显示' : '隐藏'}该类节点"><span class="lg-icon" style="background:${m.bg}">${iconSvg(k)}</span><span>${m.label}</span><span class="lg-count">${counts[k] || 0}</span></button>`
    }).join('')}</div>
    <div class="lg-rels">${['factLink', 'derived', 'yields', 'explores', 'proves'].map(r => {
      const m = G.EDGE_META[r]
      return `<span class="lg-rel"><i style="background:${m.color}"></i>${m.label}</span>`
    }).join('')}</div>`
    legendEl.querySelectorAll('[data-kind]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.kind
        if (viewOpts.hiddenKinds.includes(k)) viewOpts.hiddenKinds = viewOpts.hiddenKinds.filter(x => x !== k)
        else viewOpts.hiddenKinds.push(k)
        applyFilters()
      })
    })
  }

  function renderMinimap(model) {
    if (!model) model = curModel()
    const b = G.graphBounds(model.nodes, pos)
    const pad = 60
    const vwX = (0 - cam.x) / cam.k
    const vwY = (0 - cam.y) / cam.k
    const vwW = stage.clientWidth / cam.k
    const vwH = stage.clientHeight / cam.k
    const minX = Math.min(b.minX - pad, vwX)
    const minY = Math.min(b.minY - pad, vwY)
    const maxX = Math.max(b.maxX + pad, vwX + vwW)
    const maxY = Math.max(b.maxY + pad, vwY + vwH)
    minimapSvg.dataset.vp = JSON.stringify({ minX, minY, w: maxX - minX, h: maxY - minY, vwX, vwY, vwW, vwH })
    minimapSvg.setAttribute('viewBox', `${minX} ${minY} ${maxX - minX} ${maxY - minY}`)
    const nodesSvg = model.nodes.map(n => {
      const p = pos[n.id]
      const m = G.NODE_META[n.kind] || G.NODE_META.fact
      return p ? `<rect x="${p.x}" y="${p.y}" width="${G.CARD_W}" height="${G.CARD_H}" rx="12" fill="${m.hex}"/>` : ''
    }).join('')
    minimapSvg.innerHTML = `<g>${nodesSvg}</g><rect class="mm-vp" x="${vwX}" y="${vwY}" width="${vwW}" height="${vwH}" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="${Math.max(2, (maxX - minX) / 400)}"/>`
  }

  function renderMinimapViewport() {
    const raw = minimapSvg.dataset.vp
    if (!raw || !minimapSvg.querySelector('.mm-vp')) return
    const vp = JSON.parse(raw)
    const vwX = (0 - cam.x) / cam.k
    const vwY = (0 - cam.y) / cam.k
    const vwW = stage.clientWidth / cam.k
    const vwH = stage.clientHeight / cam.k
    const r = minimapSvg.querySelector('.mm-vp')
    r.setAttribute('x', vwX); r.setAttribute('y', vwY); r.setAttribute('width', vwW); r.setAttribute('height', vwH)
    // Expand viewBox if camera moved outside it so viewport rectangle stays visible.
    const out = vwX < vp.minX || vwY < vp.minY || vwX + vwW > vp.minX + vp.w || vwY + vwH > vp.minY + vp.h
    if (out) renderMinimap()
  }

  function centerOnNode(id) {
    const p = pos[id]
    if (!p) return
    const targetW = stage.clientWidth - (drawer.classList.contains('open') ? 370 : 0)
    cam.x = targetW / 2 - (p.x + G.CARD_W / 2) * cam.k
    cam.y = stage.clientHeight / 2 - (p.y + 56) * cam.k
    applyCam()
  }

  function selectNode(id, opts = {}) {
    selectedId = id
    const model = curModel()
    render(model)
    renderEdges(model)
    if (id && drawer.classList.contains('open')) {
      renderDrawer()
      if (opts.center !== false) centerOnNode(id)
    } else if (id) {
      drawer.classList.add('open')
      renderDrawer()
    }
    if (!id) drawer.classList.remove('open')
  }

  function renderDrawer() {
    if (!selectedId || !board) return
    const model = G.buildGraphModel(board, { mode: viewOpts.mode, showHints: viewOpts.showHints })
    const n = model.nodes.find(x => x.id === selectedId)
    if (!n) { selectedId = null; drawer.classList.remove('open'); return }
    const meta = G.NODE_META[n.kind] || G.NODE_META.fact
    const inc = []
    const out = []
    const fullModel = G.buildGraphModel(board, { mode: 'cairn', showHints: true })
    for (const e of fullModel.edges) {
      if (e.target === n.id) { const o = fullModel.nodes.find(x => x.id === e.source); if (o) inc.push({ node: o, edge: e }) }
      if (e.source === n.id) { const t = fullModel.nodes.find(x => x.id === e.target); if (t) out.push({ node: t, edge: e }) }
    }
    // In pure facts mode also include directly linked facts.
    if (viewOpts.mode === 'facts') {
      for (const e of model.edges) {
        if (e.target === n.id && !inc.some(i => i.node.id === e.source)) { const o = model.nodes.find(x => x.id === e.source); if (o) inc.push({ node: o, edge: e }) }
        if (e.source === n.id && !out.some(i => i.node.id === e.target)) { const t = model.nodes.find(x => x.id === e.target); if (t) out.push({ node: t, edge: e }) }
      }
    }
    const raw = JSON.stringify(n.nodeType === 'fact' ? (board.facts.find(f => f.id === n.id) || n) : n, null, 2)
    const linkList = (title, arr) => `<section class="d-sec"><h4>${title}（${arr.length}）</h4><div class="rel-list">${arr.slice(0, 60).map(({ node: rn }) => {
      const rm = G.NODE_META[rn.kind] || G.NODE_META.fact
      return `<button type="button" class="rel-item" data-select="${esc(rn.id)}"><span class="lg-icon" style="background:${rm.bg}">${iconSvg(rn.kind)}</span><span class="rel-txt"><b>${esc(rn.summary.slice(0, 48))}</b><small>${esc(rn.label)} · #${esc(rn.id)}</small></span></button>`
    }).join('') || '<p class="muted">无</p>'}</div></section>`
    drawer.innerHTML = `
      <div class="d-head">
        <span class="gicon" style="background:${meta.bg};width:32px;height:32px">${iconSvg(n.kind)}</span>
        <div class="d-title"><b>${esc(n.label)}</b><small>#${esc(n.id)}</small></div>
        <button type="button" class="icon-btn" id="closeDrawer" title="关闭">✕</button>
      </div>
      <div class="d-body">
        <section class="d-sec">
          <div class="kv"><span>类型</span><b>${esc(n.label)}</b></div>
          ${n.stateText ? `<div class="kv"><span>状态</span><b><i class="dot" style="background:${meta.hex}"></i>${esc(n.stateText)}</b></div>` : ''}
          ${n.workerLabel ? `<div class="kv"><span>Worker</span><code>${esc(n.workerLabel)}</code></div>` : ''}
          ${n.creator ? `<div class="kv"><span>Creator</span><code>${esc(n.creator)}</code></div>` : ''}
          ${n.createdAt ? `<div class="kv"><span>创建时间</span><code>${esc(n.createdAt)}</code></div>` : ''}
          ${n.concludedAt ? `<div class="kv"><span>收敛时间</span><code>${esc(n.concludedAt)}</code></div>` : ''}
          ${n.evidenceCount ? `<div class="kv"><span>证据条数</span><b>${n.evidenceCount}</b></div>` : ''}
        </section>
        <section class="d-sec"><h4>${n.nodeType === 'intent' ? '探索方向' : '完整内容'}</h4><p class="full-text">${esc(n.full)}</p></section>
        ${n.sources && n.sources.length ? `<section class="d-sec"><h4>可追溯来源（${n.sources.length}${n.evidenceCount > n.sources.length ? ` / 共${n.evidenceCount}` : ''}）</h4>${n.sources.map(s => `<div class="src-card"><div class="src-top"><b>${esc(s.tool)}</b>${s.callId ? `<code>#${esc(String(s.callId).slice(0, 14))}</code>` : ''}<span>${esc(s.agentLabel)}</span></div>${s.arguments ? `<div class="src-args">${esc(s.arguments)}</div>` : ''}${s.excerpt ? `<pre>${esc(s.excerpt)}</pre>` : ''}</div>`).join('')}</section>` : ''}
        ${linkList('上游来源节点', inc)}
        ${linkList('下游推导节点', out)}
        <section class="d-sec"><div class="d-row"><h4>原始 JSON</h4><button type="button" class="mini-btn" id="copyJson">复制</button></div><pre class="json-pre" id="rawJson">${esc(raw)}</pre></section>
      </div>`
    drawer.querySelector('#closeDrawer').addEventListener('click', () => { selectedId = null; drawer.classList.remove('open'); render(curModel()); renderEdges(curModel()) })
    drawer.querySelectorAll('[data-select]').forEach(btn => btn.addEventListener('click', () => {
      const targetId = btn.dataset.select
      // Ensure target visible in current filters.
      const targetKind = (fullModel.nodes.find(x => x.id === targetId) || {}).kind
      if (targetKind && viewOpts.hiddenKinds.includes(targetKind)) viewOpts.hiddenKinds = viewOpts.hiddenKinds.filter(k => k !== targetKind)
      viewOpts.search = ''
      searchInput.value = ''
      applyFilters()
      selectNode(targetId, { center: true })
    }))
    drawer.querySelector('#copyJson')?.addEventListener('click', (ev) => {
      const btn = ev.currentTarget
      const done = () => { btn.textContent = '已复制'; setTimeout(() => { btn.textContent = '复制' }, 1500) }
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(raw).then(done).catch(done)
      else done()
    })
  }

  // ---- Pointer interactions: node drag vs click, background pan, wheel zoom, minimap pan ----
  function onNodePointerDown(ev) {
    if (ev.button !== 0) return
    if (ev.target.closest('button')) return
    ev.stopPropagation()
    const el = ev.currentTarget
    const id = el.dataset.nodeId
    const startX = ev.clientX, startY = ev.clientY
    const orig = { ...(pos[id] || { x: 0, y: 0 }) }
    let moved = false
    draggingNode = false
    const onMove = e => {
      const dx = e.clientX - startX, dy = e.clientY - startY
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true
      draggingNode = true
      pos[id] = { x: orig.x + dx / cam.k, y: orig.y + dy / cam.k }
      el.style.left = pos[id].x + 'px'
      el.style.top = pos[id].y + 'px'
      renderEdgesLiveConnected()
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      draggingNode = false
      if (moved) { manualPos[id] = pos[id]; savePositions(); renderMinimap() }
      else selectNode(id, { center: false })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  let lastRenderedModel = null
  function renderEdgesLiveConnected() {
    if (lastRenderedModel) renderEdges(lastRenderedModel)
  }

  stage.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 && ev.button !== 1) return
    if (ev.target.closest('.gcard') || ev.target.closest('.float-panel')) return
    const sx = ev.clientX, sy = ev.clientY
    const ox = cam.x, oy = cam.y
    stage.setPointerCapture?.(ev.pointerId)
    const onMove = e => { cam.x = ox + (e.clientX - sx); cam.y = oy + (e.clientY - sy); applyCam() }
    const onUp = () => { stage.removeEventListener('pointermove', onMove); stage.removeEventListener('pointerup', onUp) }
    stage.addEventListener('pointermove', onMove)
    stage.addEventListener('pointerup', onUp)
  })
  stage.addEventListener('wheel', ev => {
    ev.preventDefault()
    zoomBy(Math.exp(-ev.deltaY * 0.0012), ev.clientX, ev.clientY)
  }, { passive: false })

  function jumpMinimap(ev) {
    const rect = minimapSvg.getBoundingClientRect()
    const vp = minimapSvg.dataset.vp ? JSON.parse(minimapSvg.dataset.vp) : null
    if (!vp) return
    const wx = vp.minX + ((ev.clientX - rect.left) / rect.width) * vp.w
    const wy = vp.minY + ((ev.clientY - rect.top) / rect.height) * vp.h
    cam.x = stage.clientWidth / 2 - wx * cam.k
    cam.y = stage.clientHeight / 2 - wy * cam.k
    applyCam()
  }
  let mmDragging = false
  minimapSvg.addEventListener('pointerdown', ev => { mmDragging = true; minimapSvg.setPointerCapture?.(ev.pointerId); jumpMinimap(ev); ev.stopPropagation() })
  minimapSvg.addEventListener('pointermove', ev => { if (mmDragging) jumpMinimap(ev) })
  minimapSvg.addEventListener('pointerup', () => { mmDragging = false })

  // ---- Controls & top bar ----
  document.getElementById('zoomIn').addEventListener('click', () => zoomBy(1.25))
  document.getElementById('zoomOut').addEventListener('click', () => zoomBy(0.8))
  document.getElementById('fitBtn').addEventListener('click', fitView)
  document.getElementById('btnFit').addEventListener('click', fitView)
  document.getElementById('themeBtn').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'))
  document.getElementById('btnAutoLayout').addEventListener('click', () => {
    manualPos = {}
    savePositions()
    for (const k of Object.keys(pos)) delete pos[k]
    applyBoard(board, { initialFit: true, keepPositions: false })
  })
  document.getElementById('btnRefresh').addEventListener('click', () => pollNow(true))
  document.getElementById('btnDeleteBoard').addEventListener('click', async () => {
    if (!currentRootId) return
    if (!window.confirm(`确定删除这块黑板及其本地文件吗？\n\n只删除黑板数据（board.json / graph.yaml / board.html 等），不会删除或改动 DSH 聊天会话。\n此操作不可恢复。`)) return
    const url = liveUrl || candidateUrls()[0]
    try {
      const j = await fetchApi(url, { op: 'deleteBoard', rootSessionId: currentRootId }, 6000)
      if (!j.ok) throw new Error(j.error?.message || '删除失败')
      const oldRoot = currentRootId
      boardList = j.value?.boards || []
      try { localStorage.removeItem('cairn-graph-pos:' + oldRoot); localStorage.removeItem('cairn-graph-opts:' + oldRoot) } catch (e) {}
      selectedId = null
      drawer.classList.remove('open')
      for (const k of Object.keys(pos)) delete pos[k]
      if (boardList.length) {
        switchBoard(boardList[0].rootId)
      } else {
        board = null
        boardSelect.innerHTML = ''
        statusText.textContent = '当前黑板已删除，暂无其他黑板'
        render({ nodes: [], edges: [] })
        renderHeaderEmpty()
      }
    } catch (err) {
      window.alert('删除未完成：' + (err?.message || err))
    }
  })
  function renderHeaderEmpty() {
    document.getElementById('projMeta').textContent = '暂无黑板'
    document.getElementById('revLabel').textContent = ''
    document.getElementById('statusPill').textContent = '-'
  }
  searchInput.addEventListener('input', () => { viewOpts.search = searchInput.value; applyFilters() })

  function syncModeButtons() {
    document.getElementById('modeFacts').classList.toggle('active', viewOpts.mode === 'facts')
    document.getElementById('modeCairn').classList.toggle('active', viewOpts.mode === 'cairn')
    document.getElementById('cairnExtraOpts').style.display = viewOpts.mode === 'cairn' ? 'inline-flex' : 'none'
    document.getElementById('hideConcludedChk').checked = Boolean(viewOpts.hideConcludedIntents)
    document.getElementById('showHintsChk').checked = viewOpts.showHints !== false
  }
  document.getElementById('modeFacts').addEventListener('click', () => { viewOpts.mode = 'facts'; syncModeButtons(); manualPos = {}; savePositions(); applyBoard(board, { initialFit: true }) })
  document.getElementById('modeCairn').addEventListener('click', () => { viewOpts.mode = 'cairn'; syncModeButtons(); manualPos = {}; savePositions(); applyBoard(board, { initialFit: true }) })
  document.getElementById('hideConcludedChk').addEventListener('change', e => { viewOpts.hideConcludedIntents = e.target.checked; applyFilters() })
  document.getElementById('showHintsChk').addEventListener('change', e => { viewOpts.showHints = e.target.checked; applyFilters() })
  boardSelect.addEventListener('change', () => { switchBoard(boardSelect.value) })
  window.addEventListener('resize', () => { applyCam(); renderMinimap() })

  async function fetchApi(url, body, timeoutMs = 2200) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    const crossOrigin = !url.startsWith(location.origin)
    try {
      const res = await fetch(url, {
        method: 'POST',
        // text/plain is a CORS simple request so file:// pages avoid an OPTIONS preflight.
        headers: { 'content-type': crossOrigin ? 'text/plain;charset=utf-8' : 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      })
      const json = await res.json()
      if (!res.ok || !json.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`)
      return json
    } finally {
      clearTimeout(timer)
    }
  }

  function candidateUrls() {
    const list = []
    try { const saved = localStorage.getItem('cairn-live-api'); if (saved) list.push(saved) } catch (e) {}
    if (initial.liveUrl) list.push(initial.liveUrl)
    if (location.protocol === 'http:' || location.protocol === 'https:') list.push(location.origin + '/api/cairn-blackboard/graph')
    for (const u of (initial.candidates || [])) list.push(u)
    return [...new Set(list)]
  }

  function switchBoard(rootId) {
    if (!rootId) return
    currentRootId = rootId
    lastRevision = -1
    selectedId = null
    drawer.classList.remove('open')
    loadPositions(rootId)
    loadViewOpts(rootId)
    syncModeButtons()
    for (const k of Object.keys(pos)) delete pos[k]
    pollNow(true)
  }

  let polling = false
  async function pollNow(force = false) {
    if (polling) return
    polling = true
    const candidates = liveUrl ? [liveUrl, ...candidateUrls().filter(u => u !== liveUrl)] : candidateUrls()
    let ok = false
    for (const url of candidates) {
      try {
        const json = await fetchApi(url, { op: 'graph', rootSessionId: currentRootId, revision: force ? -1 : lastRevision })
        ok = true
        liveUrl = url
        try { localStorage.setItem('cairn-live-api', url) } catch (e) {}
        if (!liveConnected) {
          liveConnected = true
          const boardRes = await fetchApi(url, { op: 'boards' }).catch(() => null)
          if (boardRes?.value?.boards) boardList = boardRes.value.boards
        }
        liveDot.className = 'live-dot on'
        const linkOn = document.getElementById('liveOnlineLink'); if (linkOn) linkOn.style.display = 'none'
        if (json.unchanged) {
          statusText.textContent = `实时已连接 · 修订 #${lastRevision}`
        } else if (json.value?.board) {
          const next = json.value.board
          const rootChanged = (next.meta?.rootSessionId || '') !== (board?.meta?.rootSessionId || '')
          if (!rootChanged && json.value.boards) boardList = json.value.boards
          currentRootId = next.meta?.rootSessionId || currentRootId
          applyBoard(next, { initialFit: !board || rootChanged, keepPositions: true })
          statusText.textContent = `实时已连接 · 修订 #${lastRevision}`
          if (!initial.loadedOnce) initial.loadedOnce = true
        }
        break
      } catch (e) {
        continue
      }
    }
    if (!ok) {
      liveConnected = false
      liveDot.className = 'live-dot off'
      statusText.textContent = `本地快照 · 修订 #${lastRevision}（DSH 在线时点击左侧链接看实时同步图）`
      const linkEl = document.getElementById('liveOnlineLink')
      if (linkEl) {
        linkEl.href = (initial.candidates && initial.candidates[0]) || liveUrl || linkEl.href
        linkEl.style.display = 'inline'
      }
    }
    polling = false
  }

  // Initial boot
  if (board) {
    loadPositions(currentRootId)
    loadViewOpts(currentRootId)
    syncModeButtons()
    const firstModel = curModel()
    const autoPos = G.computeLayout(firstModel.nodes, firstModel.edges)
    for (const n of firstModel.nodes) { pos[n.id] = manualPos[n.id] || autoPos[n.id] }
    applyBoard(board, { initialFit: true, keepPositions: false })
  } else {
    statusText.textContent = '未找到内嵌黑板数据'
  }
  pollNow(true)
  setInterval(() => {
    if (document.visibilityState === 'hidden' || draggingNode) return
    pollNow(false)
  }, 2500)
})()
