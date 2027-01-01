// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { toHtml } from './export.js'

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, x-requested-with',
  'access-control-max-age': '600',
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS_HEADERS },
  })
}

function compactBoardForGraph(board) {
  const sources = {}
  for (const [fid, list] of Object.entries(board.meta?.sources || {})) {
    sources[fid] = (list || []).slice(-8).map(s => ({
      tool: s.tool || s.kind || 'manual',
      kind: s.kind || 'tool',
      callId: s.callId || '',
      agentLabel: s.agentLabel || '',
      agentId: s.agentId || '',
      arguments: String(s.arguments || '').slice(0, 400),
      excerpt: String(s.excerpt || '').slice(0, 500),
      at: s.at || '',
    }))
    const obsMap = new Map((board.meta?.observations || []).map(o => [o.id, o]))
    for (const oid of (board.meta?.factMeta?.[fid]?.evidenceObservationIds || []).slice(-4)) {
      const o = obsMap.get(oid)
      if (!o) continue
      sources[fid].unshift({ tool: `证据 ${o.id}·${o.tool}`, kind: 'observation', callId: o.callId || '', agentLabel: o.agentLabel || '', agentId: o.agentId || '', arguments: String(o.arguments || '').slice(0, 400), excerpt: String(o.description || '').slice(0, 500), at: o.createdAt || '' })
    }
  }
  return {
    project: board.project,
    facts: board.facts,
    intents: board.intents,
    hints: board.hints,
    meta: { ...board.meta, sources },
  }
}

async function resolveBoard(store, key, strict = false) {
  if (key) {
    const str = String(key)
    if (store.index.sessions[str]?.rootId) key = store.index.sessions[str].rootId
    const rootId = String(key)
    const b = await store.getBoard(rootId)
    if (b) return b
    for (const root of Object.keys(store.index.boards || {})) {
      const entry = store.index.boards[root]
      if (entry?.projectId === str) return store.getBoard(root)
    }
  }
  if (strict) return null
  const roots = Object.keys(store.index.boards || {})
  let best = null
  let bestTime = ''
  for (const root of roots) {
    const t = store.index.boards[root]?.lastActiveAt || ''
    if (!best || t > bestTime) { best = root; bestTime = t }
  }
  return best ? store.getBoard(best) : null
}

export async function boardSummaries(store) {
  const entries = Object.entries(store.index.boards || {})
    .sort((a, b) => String(b[1]?.lastActiveAt || '').localeCompare(String(a[1]?.lastActiveAt || '')))
  const out = []
  for (const [rootId, info] of entries.slice(0, 60)) {
    try {
      const board = await store.getBoard(rootId)
      out.push({
        rootId,
        projectId: board?.project?.id || info.projectId || '',
        title: board?.project?.title || info.title || rootId,
        status: board?.project?.status || 'active',
        revision: board?.meta?.revision || 0,
        facts: board?.facts?.length || 0,
        intents: board?.intents?.length || 0,
        lastActiveAt: info.lastActiveAt || '',
      })
    } catch { /* skip unreadable board */ }
  }
  return out
}

export function registerCairnGraphApi(ctx, api, { liveOrigin = '' } = {}) {
  const store = api.store
  const handle = async request => {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }
    try {
      if (request.method === 'GET') {
        const u = new URL(request.url)
        const key = u.searchParams.get('board') || ''
        const board = await resolveBoard(store, key)
        if (!board) return new Response('Board not found', { status: 404 })
        const origin = request.headers.get('host') ? `http://${request.headers.get('host')}` : ''
        return new Response(toHtml(board, store.dirFor(board.meta?.rootSessionId), origin ? `${origin}/api/cairn-blackboard/graph` : ''), {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...CORS_HEADERS },
        })
      }
      let body = {}
      try { body = await request.json() } catch { return jsonResponse({ ok: false, error: { message: 'invalid JSON body' } }, 400) }
      const summaries = async () => boardSummaries(store)

      if (body.op === 'boards') {
        return jsonResponse({ ok: true, value: { boards: await summaries() } })
      }

      if (body.op === 'deleteBoard') {
        const target = String(body.rootSessionId || body.board || '').trim()
        if (!target) return jsonResponse({ ok: false, error: { message: '缺少要删除的 rootSessionId' } }, 400)
        try {
          const deleted = await store.deleteBoard(target)
          return jsonResponse({ ok: true, deleted, value: { boards: await summaries() } })
        } catch (err) {
          return jsonResponse({ ok: false, error: { message: err?.message || String(err) } }, 400)
        }
      }

      const board = await resolveBoard(store, body.rootSessionId || body.board || '', Boolean(body.strictRoot))
      if (!board) return jsonResponse({ ok: false, error: { message: '尚未找到 Cairn 黑板（发送任务消息后自动创建）' } }, 404)
      const revision = board.meta?.revision || 0
      const rootId = board.meta?.rootSessionId || ''

      // Discover actual host HTTP origin so file:// board.html knows where to poll next time.
      const host = request.headers.get('host')
      if (host && !liveOrigin) {
        const proto = request.headers.get('x-forwarded-proto') || 'http'
        const discovered = `${proto}://${host}/api/cairn-blackboard/graph`
        if (store.liveApiUrl !== discovered) {
          store.liveApiUrl = discovered
          store.markDirty?.(rootId)
        }
      }

      if (typeof body.revision === 'number' && body.revision === revision) {
        return jsonResponse({ ok: true, unchanged: true, revision })
      }
      return jsonResponse({
        ok: true,
        revision,
        value: { board: compactBoardForGraph(board), boards: await summaries() },
      })
    } catch (err) {
      return jsonResponse({ ok: false, error: { message: err?.message || String(err) } }, 500)
    }
  }

  // Prefer built-in Connection service route registration (same pattern as dsh-context).
  ctx.inject(['connection'], inner => {
    const conn = inner.get('connection')
    const register = conn?.fetch?.register
    if (typeof register !== 'function') return
    inner.effect(() => register.call(conn.fetch, {
      path: '/api/cairn-blackboard/graph',
      methods: ['POST', 'GET'],
      requestBody: 'buffered',
      fetch: handle,
    }), 'cairn-blackboard: graph page API route')
  })
  return { handler: handle }
}
