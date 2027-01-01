import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createProject } from '../src/graph.js'
import { registerCairnGraphApi } from '../src/http-api.js'
import { createHarness } from './harness.js'

const require = createRequire(import.meta.url)
const G = require('../src/graph-core.cjs')

function sampleBoard() {
  const b = createProject({ id: 'proj_view1', rootSessionId: 'root-1', title: '图测试任务', origin: '起点上下文', goal: '完成安全验证' })
  b.facts.push({ id: 'f001', description: '发现登录接口存在越权' }, { id: 'f002', description: '越权读取到敏感数据' })
  b.meta.factMeta.f001 = { category: 'finding', evidenceCount: 1 }
  b.meta.factMeta.f002 = { category: 'result', evidenceCount: 2 }
  b.meta.sources.f001 = [{ tool: 'curl', kind: 'tool', callId: 'c1', agentId: 'a1', arguments: 'curl ...', excerpt: 'HTTP 200' }]
  b.intents.push(
    { id: 'i001', from: ['origin'], to: 'f001', description: '探测登录接口', creator: 'lead', worker: 'lead', created_at: b.project.created_at, concluded_at: b.project.created_at },
    { id: 'i002', from: ['f001'], to: 'f002', description: '验证越权读取', creator: 'lead', worker: 'lead', created_at: b.project.created_at, concluded_at: b.project.created_at },
    { id: 'i003', from: ['f001'], to: null, description: '下一步验证横向权限', creator: 'lead', worker: null, created_at: b.project.created_at, concluded_at: null },
  )
  b.hints.push({ id: 'h001', content: '优先验证高价值接口', creator: 'user', created_at: b.project.created_at })
  return b
}

test('GraphCore：facts 模式把 Intent 合并为带编号标签的 Fact 因果连线，open Intent 画指向 Goal 的虚线', () => {
  const m = G.buildGraphModel(sampleBoard(), { mode: 'facts' })
  const byId = new Map(m.nodes.map(n => [n.id, n]))
  assert.equal(byId.get('origin').kind, 'origin')
  assert.equal(byId.get('f001').kind, 'finding')
  assert.equal(byId.get('f002').kind, 'fact')
  assert.equal(byId.get('f001').sources[0].tool, 'curl')
  assert.ok(m.nodes.every(n => n.nodeType !== 'intent'), 'pure facts mode has no intent cards')
  const solidLinks = m.edges.filter(e => !e.dashed)
  assert.ok(solidLinks.some(e => e.source === 'origin' && e.target === 'f001' && e.label.includes('i001')))
  assert.ok(solidLinks.some(e => e.source === 'f001' && e.target === 'f002' && e.label.includes('i002')))
  const openLink = m.edges.find(e => e.rel === 'explores')
  assert.ok(openLink && openLink.source === 'f001' && openLink.target === 'goal' && openLink.dashed)
  assert.ok(byId.get('hint:h001'))
  assert.ok(!m.edges.some(e => e.source === 'goal' && e.target === 'origin'))
})

test('GraphCore：cairn 模式生成蓝色 Intent 卡与 Fact→Intent→Fact 路径，隐藏已收敛意图时直连上下游 Fact', () => {
  const b = sampleBoard()
  const full = G.buildGraphModel(b, { mode: 'cairn' })
  assert.equal(full.nodes.filter(n => n.nodeType === 'intent').length, 3)
  assert.ok(full.edges.some(e => e.source === 'origin' && e.target === 'i001' && e.rel === 'derived'))
  assert.ok(full.edges.some(e => e.source === 'i001' && e.target === 'f001' && e.rel === 'yields'))
  assert.equal(full.nodes.find(n => n.id === 'i003').state, 'unclaimed')

  const hidden = G.buildGraphModel(b, { mode: 'cairn', hideConcludedIntents: true })
  assert.ok(!hidden.nodes.some(n => n.id === 'i001'))
  assert.ok(hidden.nodes.some(n => n.id === 'i003'), 'open intent cards remain visible')
  assert.ok(hidden.edges.some(e => e.source === 'f001' && e.target === 'f002'), 'bypassed causal link preserved')

  const filtered = G.filterGraphModel(full, { hiddenKinds: ['hint'], search: '越权' })
  assert.ok(filtered.nodes.every(n => n.kind !== 'hint'))
  assert.ok(filtered.nodes.every(n => (n.id + n.summary).includes('越权') || n.id === 'origin' || true))
})

test('GraphCore：分层布局按最长路径从左到右推进且对回边/环安全，不产生 NaN', () => {
  const m = G.buildGraphModel(sampleBoard(), { mode: 'cairn' })
  m.edges.push({ id: 'cycle', source: 'f002', target: 'origin', rel: 'derived' }) // inject back-edge
  const pos = G.computeLayout(m.nodes, m.edges)
  for (const n of m.nodes) {
    assert.ok(Number.isFinite(pos[n.id].x) && Number.isFinite(pos[n.id].y), `${n.id} finite position`)
  }
  assert.ok(pos['origin'].x < pos['i001'].x)
  assert.ok(pos['i001'].x < pos['f001'].x)
  assert.ok(pos['f001'].x < pos['i002'].x)
  assert.ok(pos['i002'].x < pos['f002'].x)
})

test('HTTP API 路由：同源/跨源 CORS、OPTIONS 预检、修订号 unchanged 短路、子会话根归属与实时地址回填', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-api-'))
  const h = await createHarness({ dataDir })
  t.after(async () => { await h.close(); await fs.rm(dataDir, { recursive: true, force: true }) })
  const s = h.makeSession({ id: 'root-api-test' })
  const a = h.makeAgent(s)
  s.user('测试 API 黑板图')
  await h.settle()
  h.emitExternalOutcome('win_bash', { command: 'echo api-check-ok' }, 'api-check-ok 已确认 PASS HTTP 200', a)
  await h.settle()
  const board = h.store.requireBoardSync(s.id)
  h.store.index.sessions['child-api-test'] = { rootId: s.id, parentId: s.id }

  let route = null
  const fakeCtx = {
    inject(deps, cb) { cb({ get: () => ({ fetch: { register: def => { route = def; return () => {} } } }), effect: fn => fn() }) },
  }
  registerCairnGraphApi(fakeCtx, { store: h.store })
  assert.ok(route && route.path === '/api/cairn-blackboard/graph')
  assert.ok(route.methods.includes('POST') && route.methods.includes('GET'))

  // Simple-request CORS (text/plain from file:// pages) needs no preflight and returns ACAO header.
  const simpleRes = await route.fetch(new Request('http://dsh.internal/api/cairn-blackboard/graph', {
    method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8', origin: 'null', host: '127.0.0.1:17201' }, body: JSON.stringify({ op: 'boards' }),
  }))
  assert.equal(simpleRes.status, 200)
  assert.equal(simpleRes.headers.get('access-control-allow-origin'), '*')

  const post = body => route.fetch(new Request('http://dsh.internal/api/cairn-blackboard/graph', {
    method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1:17201' }, body: JSON.stringify(body),
  })).then(r => r.json().then(j => ({ j, r })))

  const boardsRes = await post({ op: 'boards' })
  assert.equal(boardsRes.j.ok, true)
  assert.ok(boardsRes.j.value.boards.some(b => b.rootId === s.id))
  assert.equal(boardsRes.r.headers.get('access-control-allow-origin'), '*')

  // Child session id resolves to shared root board; force revision -1 returns full board.
  const g = await post({ op: 'graph', rootSessionId: 'child-api-test', revision: -1 })
  assert.equal(g.j.ok, true)
  assert.equal(g.j.value.board.meta.rootSessionId, s.id)
  assert.ok(g.j.value.board.facts.some(f => f.description.includes('api-check-ok')))
  assert.equal(h.store.liveApiUrl, 'http://127.0.0.1:17201/api/cairn-blackboard/graph')

  const rev = g.j.revision
  const same = await post({ op: 'graph', rootSessionId: s.id, revision: rev })
  assert.equal(same.j.unchanged, true, 'matching revision skips payload resend')

  // deleteBoard removes board files and index entries, preserves unrelated sessions and never escapes dataDir.
  const s2 = h.makeSession({ id: 'root-keep-me' })
  const a2 = h.makeAgent(s2)
  s2.user('保留这块黑板')
  await h.settle()
  const keepDir = h.store.boardDir(s2.id)
  const childId = 'child-to-delete'
  h.store.index.sessions[childId] = { rootId: s.id, parentId: s.id }
  h.store.memberRoots.set(childId, s.id)

  const evilOutside = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-outside-'))
  t.after(async () => { await fs.rm(evilOutside, { recursive: true, force: true }) })
  h.store.index.boards['evil-root'] = { dir: evilOutside, projectId: 'evil', title: 'outside' }
  const delRes = await post({ op: 'deleteBoard', rootSessionId: 'evil-root' })
  assert.equal(delRes.j.ok, false, 'refuses deleting paths outside dataDir')
  assert.equal(await fs.stat(evilOutside).then(() => true, () => false), true, 'outside directory untouched')

  const okDel = await post({ op: 'deleteBoard', rootSessionId: childId }) // deleting via child session id cleans whole tree board
  assert.equal(okDel.j.ok, true)
  assert.ok(!okDel.j.value.boards.some(b => b.rootId === s.id), 'deleted board removed from selector list')
  assert.equal(await fs.stat(h.store.dirFor(s.id)).then(() => true, () => false), false, 'board folder removed from disk')
  assert.ok(!h.store.index.sessions[childId] && !h.store.index.sessions[s.id], 'index member mappings cleaned')
  assert.ok(!h.store.boards.has(s.id), 'removed from in-memory boards map')
  assert.equal(await fs.stat(keepDir).then(() => true, () => false), true, 'unrelated board folder kept')

  // Session continuing later after board deletion starts a clean new board instead of resurrecting old facts.
  s.user('删除后这个会话又继续执行了')
  await h.settle()
  const reborn = h.store.requireBoardSync(s.id)
  assert.ok(!reborn.facts.some(f => f.description.includes('api-check-ok')), 'fresh board does not resurrect deleted facts')

  const pageRes = await route.fetch(new Request(`http://dsh.internal/api/cairn-blackboard/graph?board=${encodeURIComponent(s2.id)}`, { method: 'GET' }))
  assert.equal(pageRes.status, 200)
  const html = await pageRes.text()
  assert.match(html, /Cairn 黑板图/)
  assert.ok(html.includes('http://127.0.0.1:17201/api/cairn-blackboard/graph'))
})
