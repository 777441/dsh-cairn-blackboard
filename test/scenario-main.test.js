import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'
import { CairnStore } from '../src/store.js'

async function tempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('场景一：主代理独立完成任务（自动初始化、去重、Hint、to=goal 硬停止、reopen、持久化与 /cairn）', async t => {
  const dataDir = await tempDir('cairn-main-')
  const h = await createHarness({ dataDir })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })

  const session = h.makeSession({ id: 'root-main-001', cwd: '/workspace/alpha' })
  const agent = h.makeAgent(session)
  session.user('目标：验证阿尔法模块并产出报告\n验收：确认版本号为 v2.4.0 且自检全部通过')
  await h.settle()

  const rootId = session.id
  let board = await h.store.getBoard(rootId)
  assert.equal(board.project.status, 'active')
  assert.equal(board.project.bootstrap_enabled, true)
  assert.deepEqual(board.facts.map(f => f.id), ['origin', 'goal'])
  assert.match(board.facts[1].description, /v2\.4\.0/)
  assertGraphInvariants(board)

  // Bootstrap / direct exploration intent claimed by lead.
  const proposed = await h.callTool('cairn_board', {
    action: 'propose',
    from: ['origin'],
    description: '运行阿尔法模块自检并核验版本号与测试通过率',
    claim: true,
  }, agent)
  assert.equal(proposed.value.ok, true)
  const intentId = proposed.value.intentIds[0]
  assert.equal(proposed.value.intents[0].worker, 'lead')

  h.registerExternalTool('alpha_probe', async () => '阿尔法模块自检通过：版本 v2.4.0，测试 18/18 PASS，报告已写入 report-alpha.md')
  const firstTool = await h.invokeExternal('alpha_probe', { target: 'alpha' }, agent)
  await h.settle()

  board = await h.store.getBoard(rootId)
  assert.equal(board.intents.find(i => i.id === intentId).to, null, '沿途工具事实不提前粗暴关闭大方向 Intent')
  const autoFact = board.facts.find(f => f.id !== 'origin' && f.id !== 'goal')
  assert.ok(autoFact, 'external tool automatically produced a Fact')
  assert.match(autoFact.description, /v2\.4\.0/)
  assert.equal(board.meta.sources[autoFact.id][0].tool, 'alpha_probe')
  assert.equal(board.meta.sources[autoFact.id][0].callId, firstTool.exec.callId)
  assert.equal(board.meta.sources[autoFact.id][0].agentId, rootId)

  // Identical finding again under another callId: corroboration, not a duplicate Fact node.
  const beforeDupCount = board.facts.length
  await h.invokeExternal('alpha_probe', { target: 'alpha' }, agent)
  await h.settle()
  board = h.store.requireBoardSync(rootId)
  assert.equal(board.facts.length, beforeDupCount, '重复工具结果不会反复建 Fact')
  assert.ok(board.meta.sources[autoFact.id].length >= 2, '重复证据追加来源佐证')
  assertGraphInvariants(board)

  // Subsequent model context actually reads the auto-recorded Fact and active claim.
  const ctxText = h.contextFor(session, agent)
  assert.match(ctxText, /v2\.4\.0/)
  assert.match(ctxText, new RegExp(autoFact.id))
  assert.match(ctxText, new RegExp(intentId))
  assert.match(ctxText, /via alpha_probe/)
  assert.match(ctxText, /worker="lead"/)

  // Conclude the exploration direction with an incremental, non-duplicate wrap-up.
  const concluded = await h.callTool('cairn_board', {
    action: 'conclude',
    intentId,
    description: '阿尔法模块发布门禁已确认：v2.4.0 版本匹配且全部 18 项自检零失败，门禁结果可放行。',
  }, agent)
  assert.equal(concluded.value.ok, true)
  const conclusionFactId = concluded.value.fact.id

  // A routine file-mutation receipt goes to the Observation evidence layer (not a Fact card), and is readable live.
  const factsBeforeWrite = h.store.requireBoardSync(rootId).facts.length
  h.registerExternalTool('write', async () => '已成功写入 /workspace/alpha/report-alpha.md（2.1 KB，包含版本号与 18 项自检日志摘要）')
  await h.invokeExternal('write', { file_path: '/workspace/alpha/report-alpha.md' }, agent)
  await h.settle()
  assert.equal(h.store.requireBoardSync(rootId).facts.length, factsBeforeWrite, 'routine file-write receipt stays in Observation layer, not Fact')
  assert.match(h.contextFor(session, agent), /report-alpha\.md/)
  const fileFact = await h.callTool('cairn_board', {
    action: 'record_fact',
    description: '已确认交付文件 /workspace/alpha/report-alpha.md 落盘且包含 v2.4.0 自检摘要。',
    category: 'result',
  }, agent)
  assert.equal(fileFact.value.ok, true)

  // Real human follow-up becomes a Cairn Hint and is absorbed in the next graph snapshot.
  session.user('补充提示：最终验收结论必须明确写出 v2.4.0 已通过 18 项测试。')
  await h.settle()
  board = h.store.requireBoardSync(rootId)
  assert.ok(board.hints.some(x => x.creator === 'user' && x.content.includes('18 项测试')), 'user follow-up registered as Hint')
  assert.match(h.contextFor(session, agent), /补充提示|18 项测试/)
  assertGraphInvariants(board)

  const reportFact = board.facts.find(f => f.id === fileFact.value.fact.id)
  const completed = await h.callTool('cairn_board', {
    action: 'complete',
    from: [...new Set([conclusionFactId, reportFact.id])],
    description: '已验证 v2.4.0 自检全部通过，并生成包含版本和自检摘要的报告文件，满足验收目标。',
  }, agent)
  assert.equal(completed.value.ok, true)
  board = h.store.requireBoardSync(rootId)
  assert.equal(board.project.status, 'completed')
  const goalEdge = board.intents.find(i => i.to === 'goal')
  assert.ok(goalEdge)
  assert.deepEqual(goalEdge.from, [conclusionFactId, reportFact.id])
  assert.match(h.contextFor(session, agent), /已标记完成|Goal 已通过|status=completed/)

  // Hard stop: no new Intent or claim after completion.
  const afterDone = await h.callTool('cairn_board', { action: 'propose', from: [conclusionFactId], description: '完成后又冒出的一条探索' }, agent)
  assert.equal(afterDone.value.ok, false)
  assert.equal(afterDone.value.code, 'PROJECT_NOT_ACTIVE')
  const claimAfterDone = await h.callTool('cairn_board', { action: 'claim' }, agent)
  assert.equal(claimAfterDone.value.ok, false)

  // Cairn timeline includes PROJECT COMPLETED before reopen; exported files exist and are non-empty.
  await h.store.flush(rootId)
  const boardDir = h.store.boardDir(rootId)
  const yamlBeforeReopen = await fs.readFile(path.join(boardDir, 'graph.yaml'), 'utf8')
  const timelineBeforeReopen = await fs.readFile(path.join(boardDir, 'timeline.md'), 'utf8')
  const htmlBeforeReopen = await fs.readFile(path.join(boardDir, 'board.html'), 'utf8')
  assert.match(yamlBeforeReopen, /to: "goal"/)
  assert.match(timelineBeforeReopen, /PROJECT COMPLETED/)
  assert.match(htmlBeforeReopen, /<!doctype html>/)
  assert.match(htmlBeforeReopen, /Cairn 黑板图/)

  const slashResult = await h.runCommand(agent, '/cairn')
  assert.equal(slashResult.kind, 'success')
  assert.match(slashResult.text, /Cairn 共享黑板/)
  assert.match(slashResult.text, /board\.html/)
  const yamlCmd = await h.runCommand(agent, '/cairn yaml')
  assert.match(yamlCmd.text, /facts:/)

  // Reopen follows Cairn external_feedback lifecycle.
  const reopened = await h.callTool('cairn_board', {
    action: 'reopen',
    description: '外部复核指出 report-alpha.md 还缺少 SHA-256 摘要，需补写后再验收。',
  }, agent)
  assert.equal(reopened.value.ok, true)
  board = h.store.requireBoardSync(rootId)
  assert.equal(board.project.status, 'active')
  assert.equal(board.intents.some(i => i.to === 'goal'), false)
  assert.ok(board.intents.some(i => i.description === 'external_feedback' && i.to === reopened.value.fact.id))
  assert.deepEqual(board.intents.find(i => i.id === reopened.value.intentId).from, goalEdge.from)
  assertGraphInvariants(board)

  // Reload with an independent store instance: nothing relies only on process memory.
  await h.store.flush(rootId)
  const freshStore = await new CairnStore({ dataDir }).init()
  const reloaded = await freshStore.getBoard(rootId)
  assert.equal(reloaded.facts.length, board.facts.length)
  assert.equal(reloaded.intents.length, board.intents.length)
  assert.equal(reloaded.hints.length, board.hints.length)
  assertGraphInvariants(reloaded)
  await freshStore.close()
})
