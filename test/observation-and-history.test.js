// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'
import { CairnStore } from '../src/store.js'
import { buildHistoryDigest, toContextText } from '../src/export.js'
import { createProject, addHint } from '../src/graph.js'
import { attachObservationsToFact, recordObservation } from '../src/observations.js'

async function tmp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('精炼 Fact：文件改动与普通过程回执进入 Observation 层且不污染 from，conclude 归拢证据', async t => {
  const dataDir = await tmp('cairn-obs-fact-')
  const h = await createHarness({ dataDir })
  t.after(async () => { await h.close(); await fs.rm(dataDir, { recursive: true, force: true }) })

  const s = h.makeSession({ id: 'root-obs-main' })
  const a = h.makeAgent(s)
  s.user('目标：验证 Observation 证据层与精炼 Fact 收口')
  await h.settle()

  const p = await h.callTool('cairn_board', { action: 'propose', from: ['origin'], description: '改造观察层并运行测试', claim: true }, a)
  const intentId = p.value.intentIds[0]

  // 1) routine file edits + non-conclusive shell runs: go to Observation, zero extra Facts
  for (let i = 0; i < 5; i += 1) {
    h.emitExternalOutcome('write', { file_path: `src/file-${i}.js` }, `The file src/file-${i}.js has been updated successfully.`, a)
    h.emitExternalOutcome('win_bash', { command: `ls src/batch-${i}` }, `file-${i}.js  batch-${i}.js  index-${i}.ts`, a)
  }
  await h.settle()
  let board = h.store.requireBoardSync(s.id)
  assert.equal(board.facts.length, 2, 'only origin and goal Facts exist after routine file writes and plain command output')
  assert.ok(board.meta.observations.length >= 8, 'tool outcomes stored in Observation evidence layer')
  assert.ok(board.meta.observations.every(o => o.tool && o.agentId === s.id && o.callId), 'observations preserve tool, agent and callId provenance')
  assert.ok((board.meta.intentMeta[intentId].observationIds || []).length >= 8, 'observations linked to active claimed Intent')
  for (const i of board.intents) {
    assert.ok(i.from.every(fid => fid !== 'goal' && board.facts.some(f => f.id === fid)), 'no Intent from references an observation id')
  }
  const ctxWithObs = h.contextFor(s, a)
  assert.match(ctxWithObs, /最近工具观察/)
  assert.match(ctxWithObs, /src\/file-4\.js/)
  assertGraphInvariants(board)

  // 2) A deduplicated repeat observation merges provenance without multiplying observation records.
  const obsCountBefore = board.meta.observations.length
  h.emitExternalOutcome('win_bash', { command: 'ls src/batch-4' }, 'file-4.js  batch-4.js  index-4.ts', a)
  await h.settle()
  board = h.store.requireBoardSync(s.id)
  assert.equal(board.meta.observations.length, obsCountBefore, 'duplicate observation merged instead of appended')

  // 3) conclude produces ONE refined Fact carrying linked observation evidence (not raw concatenated logs).
  const concl = await h.callTool('cairn_board', {
    action: 'conclude',
    intentId,
    description: '观察层分层策略确认：文件写入类过程回执统一进入证据层，精炼结论与因果边保持独立。',
  }, a)
  assert.equal(concl.value.ok, true)
  assert.ok(concl.value.linkedObservationCount >= 8, `conclude attached linked observations (got ${concl.value.linkedObservationCount})`)
  board = h.store.requireBoardSync(s.id)
  const conclusionFact = board.facts.find(f => f.id === concl.value.fact.id)
  assert.equal(conclusionFact.description, '观察层分层策略确认：文件写入类过程回执统一进入证据层，精炼结论与因果边保持独立。')
  assert.ok(board.meta.factMeta[conclusionFact.id].evidenceObservationIds.length >= 8)
  assertGraphInvariants(board)

  // 4) Persisted to board.json and visible in reloaded store.
  await h.store.flush(s.id)
  const persisted = JSON.parse(await fs.readFile(path.join(h.store.boardDir(s.id), 'board.json'), 'utf8'))
  assert.ok(Array.isArray(persisted.meta.observations) && persisted.meta.observations.length >= 8)
  assert.ok(persisted.meta.factMeta[conclusionFact.id].evidenceObservationIds.length >= 8)
})

test('Observation-only 结果带显式线索时 lead Intent 的 from 仍引用合法 Fact（origin），不引用观察 ID', async t => {
  const dataDir = await tmp('cairn-obs-lead-')
  const h = await createHarness({ dataDir, config: { toolFactMode: 'selective' } })
  t.after(async () => { await h.close(); await fs.rm(dataDir, { recursive: true, force: true }) })
  const s = h.makeSession({ id: 'root-obs-lead' })
  const a = h.makeAgent(s)
  s.user('目标：验证观察层线索挂接')
  await h.settle()

  // Plain read-like output containing an explicit next-step line without strong promotion markers.
  h.emitExternalOutcome('win_bash', { command: 'cat note.txt' }, 'note content line one\n下一步线索: 复核子目录 shadow-cache 中的索引映射\n', a)
  await h.settle()
  const board = h.store.requireBoardSync(s.id)
  const lead = board.intents.find(i => board.meta.intentMeta[i.id]?.category === 'lead' && i.description.includes('shadow-cache'))
  assert.ok(lead, 'lead Intent generated')
  assert.ok(lead.from.every(fid => board.facts.some(f => f.id === fid) && fid !== 'goal'), `lead from=[${lead.from}] are valid Fact ids`)
  assertGraphInvariants(board)
})

test('子代理运行中的普通工具过程 Observation 实时共享给主代理，结束时结论归拢证据', async t => {
  const dataDir = await tmp('cairn-obs-sub-')
  const h = await createHarness({ dataDir })
  t.after(async () => { await h.close(); await fs.rm(dataDir, { recursive: true, force: true }) })
  const root = h.makeSession({ id: 'root-obs-sub' })
  const rootAgent = h.makeAgent(root)
  root.user('目标：验证子代理观察实时共享与结论收口')
  await h.settle()

  const child = await h.spawnChild({ parent: rootAgent, id: 'obs-sub-1', name: 'obs-worker', prompt: '排查模块构建过程' })
  await h.settle()
  h.emitExternalOutcome('win_bash', { command: 'ls dist' }, 'dist 目录包含 bundle-abc.js 与 runtime.js', child.agent)
  await h.settle()
  let board = h.store.requireBoardSync(root.id)
  const obs = board.meta.observations.find(o => o.description.includes('bundle-abc.js'))
  assert.ok(obs, 'child tool output stored in shared Observation layer')
  assert.equal(obs.agentId, child.id)
  assert.match(h.contextFor(root, rootAgent), /bundle-abc\.js/, 'root sees child observation live before child ends')

  h.endChild(child, 'completed', '构建产物排查结论：dist 下已生成 bundle-abc.js 与 runtime.js，打包结构完整。')
  await h.settle()
  board = h.store.requireBoardSync(root.id)
  const subIntent = board.intents.find(i => board.meta.intentMeta[i.id]?.childSessionId === child.id && i.to && i.to !== 'goal')
  assert.ok(subIntent, 'child intent concluded')
  assert.ok(board.meta.factMeta[subIntent.to].evidenceObservationIds.includes(obs.id), 'child conclusion links child observation evidence')
  assertGraphInvariants(board)
})

test('toolFactMode: off / all / autoToolFacts=false 兼容行为准确', async t => {
  for (const [mode, expectFactsFromTool] of [['off', 0], ['all', 1]]) {
    const dataDir = await tmp(`cairn-mode-${mode}-`)
    const h = await createHarness({ dataDir, config: { toolFactMode: mode } })
    try {
      const s = h.makeSession({ id: `root-mode-${mode}` })
      const a = h.makeAgent(s)
      s.user('测试 toolFactMode')
      await h.settle()
      h.emitExternalOutcome('win_bash', { command: 'ls src' }, `mode-${mode} plain listing output alpha beta gamma delta epsilon zeta theta`, a)
      h.emitExternalOutcome('write', { file_path: `src/${mode}.js` }, `The file src/${mode}.js has been updated successfully.`, a)
      await h.settle()
      const b = h.store.requireBoardSync(s.id)
      const toolFacts = b.facts.filter(f => f.id !== 'origin' && f.id !== 'goal').length
      assert.equal(toolFacts, expectFactsFromTool, `mode=${mode} tool Fact count`)
      assert.ok(b.meta.observations.length >= 1, 'observations recorded in both modes')
    } finally {
      await h.close()
      await fs.rm(dataDir, { recursive: true, force: true })
    }
  }

  const dataDir = await tmp('cairn-autotool-off-')
  const h = await createHarness({ dataDir, config: { autoToolFacts: false } })
  try {
    const s = h.makeSession({ id: 'root-autotool-off' })
    const a = h.makeAgent(s)
    s.user('测试 autoToolFacts=false')
    await h.settle()
    h.emitExternalOutcome('win_bash', { command: 'ls src' }, 'plain listing output with flag{keep_it} PASS', a)
    await h.settle()
    const b = h.store.requireBoardSync(s.id)
    assert.equal(b.facts.length, 2)
    assert.equal(b.meta.observations.length, 0)
  } finally {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  }
})

test('确定性历史摘要区：滚出窗口的旧 Fact 被折叠保留，不增 revision、不改图数据，且重启/重算一致', () => {
  const board = createProject({ id: 'proj-hist', title: '历史摘要测试', origin: '起点环境', goal: '验证历史摘要机制' })
  board.facts[1].description = '验证历史摘要机制'
  const intentsAdded = []
  for (let n = 1; n <= 40; n += 1) {
    const fid = `f${String(n).padStart(3, '0')}`
    const iid = `i${String(n).padStart(3, '0')}`
    const category = n % 7 === 0 ? 'negative' : n % 3 === 0 ? 'finding' : 'result'
    board.facts.push({ id: fid, description: `第 ${n} 号探索结论：模块${n}的端到端结果已记录 ${category}` })
    board.meta.factMeta[fid] = { category, evidenceCount: 1, producedByIntent: iid }
    board.meta.sources[fid] = [{ kind: 'agent-conclusion', tool: 'conclude', agentLabel: 'lead' }]
    board.intents.push({ id: iid, from: ['origin'], to: fid, description: `方向 ${n} 验证`, creator: 'lead', worker: 'lead', created_at: board.project.created_at, concluded_at: board.project.created_at, last_heartbeat_at: board.project.created_at })
    intentsAdded.push(iid)
  }
  addHint(board, { content: '人类补充的验收约束：不能丢历史索引', creator: 'user' })
  board.intents.push({ id: 'i100', from: ['f040'], to: null, description: '进行中的最新探索意图', creator: 'lead', worker: 'lead', created_at: board.project.created_at, concluded_at: null, last_heartbeat_at: new Date().toISOString() })
  board.meta.intentMeta.i100 = { category: 'lead', source: 'manual' }

  const cfg = { contextMaxFacts: 8, contextHistoryDigest: true, contextHistoryMaxChars: 1100, contextMaxChars: 12000 }
  const revBefore = board.meta.revision
  const jsonBefore = JSON.stringify(board)
  const t1 = toContextText(board, { workerKey: 'lead', sessionId: 'r' }, cfg)
  const t2 = toContextText(board, { workerKey: 'lead', sessionId: 'r' }, cfg)
  assert.equal(t1, t2, 'deterministic output')
  assert.equal(board.meta.revision, revBefore, 'history digest rendering never touches revision')
  assert.equal(JSON.stringify(board), jsonBefore, 'history digest rendering never mutates board data')

  assert.match(t1, /历史摘要区/)
  assert.match(t1, /f001/) // oldest hidden Fact anchor visible
  assert.doesNotMatch(t1.split('历史摘要区')[0].split('Facts（')[1], /f001\[/) // recent 8 window only has f033-f040
  assert.match(t1, /进行中的最新探索意图/)
  assert.match(t1, /人类补充的验收约束/)
  assert.match(t1, /当前态势建议/)

  // Tight total budget: history shrinks first, core blocks (Hints/OpenIntents/recent Facts/advice) remain.
  const tight = toContextText(board, { workerKey: 'lead', sessionId: 'r' }, { ...cfg, contextHistoryMaxChars: 80, contextMaxChars: 6000 })
  assert.ok(!tight.includes('历史摘要区'), 'history digest drops out before squeezing core sections')
  assert.match(tight, /进行中的最新探索意图/)
  assert.match(tight, /人类补充的验收约束/)
  assert.match(tight, /f040 \[/)
  assert.match(tight, /当前态势建议/)

  const direct = buildHistoryDigest(board, { shownFactIds: board.facts.slice(-8).map(f => f.id), maxChars: 600, maxGroups: 5 })
  assert.ok(direct.text.length <= 600)
  assert.equal(direct.hiddenCount, 32)
})

test('重启后从 board.json 重算历史摘要完全一致，Observation 层保留且不改变 Fact 数量', async t => {
  const dataDir = await tmp('cairn-obs-reload-')
  const h = await createHarness({ dataDir })
  const s = h.makeSession({ id: 'root-obs-reload' })
  const a = h.makeAgent(s)
  s.user('目标：验证重载一致性')
  await h.settle()
  for (let n = 1; n <= 24; n += 1) {
    await h.callTool('cairn_board', { action: 'record_fact', description: `第 ${n} 号独立模块复核确认：接口 /svc/${n}/status 返回状态码 ${200 + n} 且响应字节数 ${1200 + n * 37}` }, a)
  }
  for (let n = 0; n < 5; n += 1) {
    h.emitExternalOutcome('write', { file_path: `src/m${n}.js` }, `The file src/m${n}.js has been updated successfully.`, a)
  }
  await h.settle()
  const ctxBefore = h.contextFor(s, a)
  const b = h.store.requireBoardSync(s.id)
  assert.equal(b.facts.length, 26, '24 record_fact + origin + goal')
  assert.ok(b.meta.observations.length >= 5)
  assert.ok(ctxBefore.includes('历史摘要区'))
  await h.store.flush(s.id)
  await h.close()

  const store2 = await new CairnStore({ dataDir }).init()
  try {
    const loaded = await store2.getBoard(s.id)
    const ctxAfter = toContextText(loaded, { workerKey: 'lead', sessionId: s.id, label: 'lead' }, { contextMaxFacts: 16 })
    assert.equal(ctxAfter, toContextText(b, { workerKey: 'lead', sessionId: s.id, label: 'lead' }, { contextMaxFacts: 16 }))
    assert.equal(loaded.meta.observations.length, b.meta.observations.length)
    assert.equal(loaded.facts.length, 26)
  } finally {
    await store2.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  }
})
