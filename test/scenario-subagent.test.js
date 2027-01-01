import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'
import { CairnStore } from '../src/store.js'

test('场景二：主代理派发多个子代理与外部子代理协同，记录实时共享且不丢失', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-sub-'))
  const h = await createHarness({ dataDir })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })

  const rootSession = h.makeSession({ id: 'root-tree-alpha', cwd: '/workspace/shared' })
  const rootAgent = h.makeAgent(rootSession)
  rootSession.user('目标：并行调查模块 A、模块 B 和外部构建链，汇总兼容性结论并给出放行判断')
  await h.settle()

  // Child 1: prompt committed before subagent/start.
  const child1 = await h.spawnChild({ parent: rootAgent, id: 'child-session-a', name: 'research-a', prompt: '调查模块 A 的接口与兼容返回码', commitPromptBeforeStart: true })
  await h.settle()

  // Child 2: prompt committed after subagent/start (tests provisional task enrichment).
  const child2 = await h.spawnChild({ parent: rootAgent, id: 'child-session-b', name: 'research-b', prompt: '调查模块 B 的兼容约束与超时参数', commitPromptBeforeStart: false })
  await h.settle()

  let board = h.store.requireBoardSync(rootSession.id)
  const intentsForChild = child => board.intents.filter(i => board.meta.intentMeta[i.id]?.childSessionId === child.id)
  const i1 = intentsForChild(child1).at(-1)
  const i2 = intentsForChild(child2).at(-1)
  assert.ok(i1 && i2, 'each child gets an explore Intent on the shared root board')
  assert.notEqual(i1.id, i2.id)
  assert.equal(i1.creator, 'lead')
  assert.match(i1.worker, /^research-a#/)
  assert.equal(i2.creator, 'lead')
  assert.match(i2.worker, /^research-b#/)
  assert.match(i1.description, /模块 A/)
  assert.match(i2.description, /模块 B/, 'late-arriving child prompt updates provisional Intent')

  // Root and sibling immediately see each worker identity and claim state in their own context.
  assert.match(h.contextFor(rootSession, rootAgent), /research-a/)
  assert.match(h.contextFor(child2.session, child2.agent), /模块 A/)
  assert.match(h.contextFor(child2.session, child2.agent), new RegExp(i2.id))

  // Child 1 uses an external tool; Fact lands on shared board with child provenance BEFORE child ends.
  h.registerExternalTool('probe_module_a', async () => '模块 A 接口探测成功：支持 v3 协议，endpoint=/api/a/v3 返回 200，兼容矩阵包含 legacy-v2 与 v3')
  const childTool = await h.invokeExternal('probe_module_a', { module: 'A', url: 'http://127.0.0.1:18081/api/a/v3' }, child1.agent)
  await h.settle()

  board = h.store.requireBoardSync(rootSession.id)
  const factFromChild1 = board.facts.find(f => (board.meta.sources[f.id] || []).some(s => s.callId === childTool.exec.callId))
  assert.ok(factFromChild1, 'child tool result automatically produced a shared Fact')
  const child1Source = board.meta.sources[factFromChild1.id].find(s => s.callId === childTool.exec.callId)
  assert.equal(child1Source.agentId, child1.id)
  assert.equal(child1Source.agentLabel, 'research-a')
  assert.equal(child1Source.tool, 'probe_module_a')
  assert.ok(child1Source.relatedIntents.includes(i1.id), 'source links to child active claim Intent')
  assert.ok((board.meta.intentMeta[i1.id].observedFactIds || []).includes(factFromChild1.id))

  // Live read by root AND by sibling subagent while child 1 is still running.
  assert.match(h.contextFor(rootSession, rootAgent), /\/api\/a\/v3/)
  assert.match(h.contextFor(rootSession, rootAgent), new RegExp(factFromChild1.id))
  assert.match(h.contextFor(child2.session, child2.agent), /\/api\/a\/v3/, 'sibling reads child 1 finding without direct messaging')

  // Child 1 finishes normally -> its preclaimed Intent concludes into Fact (deduping if summary repeats evidence).
  h.endChild(child1, 'completed', '模块 A 探索结论：/api/a/v3 稳定返回 200，支持 v3 与 legacy-v2 双协议；调用方必须携带 X-Api-Version: 3 请求头。')
  await h.settle()
  board = h.store.requireBoardSync(rootSession.id)
  const i1After = board.intents.find(i => i.id === i1.id)
  assert.ok(i1After.to && i1After.to !== 'goal', 'subagent/end concluded child 1 Intent to a Fact')
  assert.ok(i1After.concluded_at)
  assert.match(i1After.worker, /^research-a#/)
  const i1Fact = board.facts.find(f => f.id === i1After.to)
  assert.match(i1Fact.description, /X-Api-Version|v3/)
  assertGraphInvariants(board)

  // Child 2 also uses cairn_board itself and its own external tool, then concludes its claimed Intent.
  const child2Observe = await h.callTool('cairn_board', { action: 'observe', format: 'markdown' }, child2.agent)
  assert.equal(child2Observe.value.ok, true)
  assert.match(child2Observe.value.text, /\/api\/a\/v3/, 'child cairn_board tool reads sibling discoveries')

  h.registerExternalTool('probe_module_b', async () => '模块 B 超时约束确认：默认握手超时 2500ms，重试 3 次；设置 MAX_CONN=32 时并发压测 500 请求零失败')
  await h.invokeExternal('probe_module_b', { module: 'B', timeoutMs: 2500 }, child2.agent)
  await h.settle()
  const child2Conclude = await h.callTool('cairn_board', {
    action: 'conclude',
    intentId: i2.id,
    description: '模块 B 已确认在握手超时 2500ms、重试 3 次、MAX_CONN=32 配置下通过 500 请求并发测试，与模块 A v3 接口兼容。',
  }, child2.agent)
  assert.equal(child2Conclude.value.ok, true, JSON.stringify(child2Conclude.value))
  assert.equal(child2Conclude.value.intentId, i2.id)
  h.endChild(child2, 'completed', '模块 B 验证完成：2500ms 超时和 MAX_CONN=32 下与模块 A 完全兼容，详见共享 Fact。')
  await h.settle()

  // External out-of-process child (local:false): no local Agent/session in registries.
  rootSession.append('tool/call', {
    turn: 2, step: 1, callId: 'delegate-ext-1', name: 'agents_delegate',
    arguments: JSON.stringify({ target: 'harness:codex', description: '检查外部构建日志', prompt: '检查外部构建日志并提炼阻塞原因' }),
  })
  const extInfo = { runId: 'run-external-001', provider: 'codex', parentSessionId: rootSession.id, id: 'external-child-001', local: false }
  h.emitLifecycle('subagent/start', extInfo)
  await h.settle()

  board = h.store.requireBoardSync(rootSession.id)
  const extIntent = board.intents.find(i => board.meta.intentMeta[i.id]?.childSessionId === extInfo.id)
  assert.ok(extIntent, 'external child mapped to root board without local Agent object')
  assert.equal(extIntent.worker, board.meta.members[extInfo.id].workerKey)
  assert.ok(!h.agents.get(extInfo.id), 'mock confirms external child has no local DSH Agent')

  h.emitLifecycle('subagent/end', {
    ...extInfo,
    stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: '外部构建链结论：CMake 链接失败根因是缺少 libfoo.so 开发包，安装 libfoo-dev 后链接通过并生成 build/app.bin；建议后续流水线固定该依赖。' }],
  })
  await h.settle()
  board = h.store.requireBoardSync(rootSession.id)
  const extIntentAfter = board.intents.find(i => i.id === extIntent.id)
  assert.ok(extIntentAfter.to)
  const extFact = board.facts.find(f => f.id === extIntentAfter.to)
  assert.match(extFact.description, /libfoo/)
  const extSource = board.meta.sources[extFact.id].find(s => s.kind === 'subagent-result')
  assert.ok(extSource?.artifactPath, 'long subagent output persisted as artifact and referenced from Fact source')
  assert.match(await fs.readFile(extSource.artifactPath, 'utf8'), /build\/app\.bin/)

  // Aborted child does NOT get a fake success Fact and its stale claim is released for others.
  const child3 = await h.spawnChild({ parent: rootAgent, id: 'child-session-c', name: 'research-c', prompt: '验证模块 C 的离线降级路径' })
  await h.settle()
  board = h.store.requireBoardSync(rootSession.id)
  const i3 = board.intents.find(i => board.meta.intentMeta[i.id]?.childSessionId === child3.id && i.to === null)
  assert.ok(i3?.worker, 'child 3 intent claimed while running')
  h.endChild(child3, 'aborted', '')
  await h.settle()
  board = h.store.requireBoardSync(rootSession.id)
  const i3After = board.intents.find(i => i.id === i3.id)
  assert.equal(i3After.to, null)
  assert.equal(i3After.worker, null, 'aborted child claim released')
  assert.ok(board.hints.some(hint => hint.creator === 'dispatcher.cairn' && hint.content.includes('research-c')))
  assertGraphInvariants(board)

  // Aborted open Intent remains available and can be taken over by root.
  const reclaim = await h.callTool('cairn_board', { action: 'claim', intentId: i3.id }, rootAgent)
  assert.equal(reclaim.value.ok, true)
  const reclaimRelease = await h.callTool('cairn_board', { action: 'release', intentId: i3.id }, rootAgent)
  assert.equal(reclaimRelease.value.ok, true)

  // Persist child findings and reload from disk with a fresh store instance (records never lost).
  await h.store.flush(rootSession.id)
  const diskRaw = JSON.parse(await fs.readFile(path.join(h.store.boardDir(rootSession.id), 'board.json'), 'utf8'))
  const childSourceHits = Object.values(diskRaw.meta.sources).flat().filter(s => [child1.id, child2.id, extInfo.id].includes(s.agentId))
  assert.ok(childSourceHits.length >= 3, 'board.json persists provenance for every subagent')

  const freshStore = await new CairnStore({ dataDir }).init()
  const reloaded = await freshStore.getBoard(rootSession.id)
  assert.equal(reloaded.intents.find(i => i.id === i1.id).to, i1After.to)
  assert.ok(reloaded.facts.some(f => f.id === extFact.id))
  assert.ok(reloaded.meta.members[child1.id] && reloaded.meta.members[extInfo.id])
  assertGraphInvariants(reloaded)
  await freshStore.close()

  // Main agent reads shared child facts from context and converges project to goal using them.
  const rootContext = h.contextFor(rootSession, rootAgent)
  assert.match(rootContext, /X-Api-Version|v3/)
  assert.match(rootContext, /2500ms|MAX_CONN/)
  assert.match(rootContext, /libfoo/)

  const completion = await h.callTool('cairn_board', {
    action: 'complete',
    from: [i1Fact.id, child2Conclude.value.fact.id, extFact.id],
    description: '已汇合三个执行分支的证据：模块 A v3 接口可用、模块 B 在 2500ms 参数下并发兼容、外部构建补齐 libfoo-dev 后产物生成，目标达成。',
  }, rootAgent)
  assert.equal(completion.value.ok, true, JSON.stringify(completion.value))
  board = h.store.requireBoardSync(rootSession.id)
  assert.equal(board.project.status, 'completed')
  assertGraphInvariants(board)
  await h.store.flush(rootSession.id)
  assert.match(await fs.readFile(path.join(h.store.boardDir(rootSession.id), 'timeline.md'), 'utf8'), /PROJECT COMPLETED/)
})
