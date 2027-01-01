import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'
import { extractLeadLines } from '../src/analyzer.js'
import { CairnStore } from '../src/store.js'

test('现场回归：continuable 子代理无新任务的后续 epoch 不制造幽灵 Intent 或重复汇报 Fact', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-epoch-'))
  const h = await createHarness({ dataDir })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })

  const root = h.makeSession({ id: 'root-epoch-test' })
  const rootAgent = h.makeAgent(root)
  root.user('目标：验证连续子代理会话多次 epoch 的黑板收口去重')
  await h.settle()

  const child = await h.spawnChild({ parent: rootAgent, id: 'continuable-child-1', name: 'worker-x', prompt: '检查构建脚本并给出结论' })
  await h.settle()
  h.emitExternalOutcome('win_bash', { command: 'npm run build' }, '构建通过：生成 dist/app.js 大小 42KB，退出码 0', child.agent)
  h.endChild(child, 'completed', '构建脚本检查结论：dist/app.js 成功生成，大小 42KB，退出码 0。')
  await h.settle()

  let board = h.store.requireBoardSync(root.id)
  const concludedIntent = board.intents.find(i => i.to && i.to !== 'goal' && i.worker?.startsWith('worker-x#'))
  assert.ok(concludedIntent)
  const targetFactId = concludedIntent.to
  const factsAfterFirst = board.facts.length
  const intentsAfterFirst = board.intents.length

  // Same continuable child session starts a second epoch (new runId), no new user task message.
  const epoch2 = { runId: 'run-second-epilogue', provider: 'spawn', parentSessionId: root.id, id: child.id, local: true }
  h.emitLifecycle('subagent/start', epoch2)
  await h.settle()
  board = h.store.requireBoardSync(root.id)
  assert.equal(board.intents.length, intentsAfterFirst, 'epilogue epoch without new task input does not declare a new Intent')

  h.emitLifecycle('subagent/end', {
    ...epoch2,
    stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: '补充说明：我刚刚已经把构建产物的情况汇报给主代理了，相关文件位置为 dist/app.js。' }],
  })
  await h.settle()
  board = h.store.requireBoardSync(root.id)
  assert.equal(board.facts.length, factsAfterFirst, 'epilogue closing chatter does not create duplicate summary Fact')
  assert.ok((board.meta.sources[targetFactId] || []).some(s => s.kind === 'subagent-final-report'), 'epilogue report retained as provenance on existing Fact')
  assert.equal(board.meta.members[child.id].status, 'completed')
  assert.equal(board.intents.filter(i => i.to === null && i.worker && i.worker.startsWith('worker-x#')).length, 0, 'no lingering claim after epilogue ends')
  assertGraphInvariants(board)
})

test('现场回归：严格线索匹配、自动误判线索自清理、黑板自身 I/O 与 JSON 结果去噪', async t => {
  assert.deepEqual(extractLeadLines('ℹ todo 0\ncategory: \'todo\',\n✔ 场景三：工具与下一步上下文利用\n'), [])
  assert.deepEqual(extractLeadLines('下一步线索: 检查 /api/v2/config 的只读元数据'), ['检查 /api/v2/config 的只读元数据'])
  const { analyzeToolOutcome } = await import('../src/analyzer.js')
  const svgRead = analyzeToolOutcome({ name: 'read', arguments: { path: 'icon.svg' } }, { isError: false, content: [{ type: 'text', text: Array.from({ length: 20 }, (_, i) => `${i}: <svg xmlns="http://www.w3.org/2000/svg" fill="#4D6BFE"><path d="M1 2"/></svg>`).join('\n') }] }, {})
  assert.notEqual(svgRead.action, 'fact', 'XML namespace URI does not turn SVG asset reads into Fact findings')

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-dedup-'))
  const h = await createHarness({ dataDir })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })
  const s = h.makeSession({ id: 'root-dedup-test' })
  const a = h.makeAgent(s)
  s.user('目标：测试去噪过滤和自清理')
  await h.settle()

  // Simulate earlier-version false auto leads persisted in board.json, plus a real lead.
  let board = h.store.requireBoardSync(s.id)
  h.store.mutate(s.id, b => {
    const mk = (id, desc, source = 'tool-explicit-lead') => {
      b.intents.push({ id, from: ['origin'], to: null, description: desc, creator: 'w', worker: null, last_heartbeat_at: null, created_at: b.project.created_at, concluded_at: null })
      b.meta.intentMeta[id] = { category: 'lead', source }
    }
    mk('i901', 'ℹ todo 0')
    mk('i902', "category: 'todo',")
    mk('i903', '✔ 场景三：外部工具无需手动整理即产生事实与线索，并被下一步上下文和后续行动实际利用 (451ms)')
    mk('i904', '检查 /api/v2/config 的真实线索', 'manual')
    return true
  })
  await h.store.flush(s.id)
  // Drop cache so getBoard reloads from disk and runs the prune pass.
  h.store.boards.delete(s.id)
  board = await h.store.getBoard(s.id)
  assert.ok(!board.intents.some(i => ['i901', 'i902', 'i903'].includes(i.id)), 'false auto leads pruned on load')
  assert.ok(board.intents.some(i => i.id === 'i904'), 'non-tool or valid leads untouched')

  // Board self-inspection and plugin_manager metadata are ignored by default.
  const before = board.facts.length
  h.emitExternalOutcome('win_bash', { command: `node -e "read ${dataDir}/board.json"` }, `read ${dataDir}/board.json members { intents } facts count`, a)
  h.emitExternalOutcome('plugin_manager', { action: 'list_plugins' }, '{"entries":[{"entryId":"x"}]}', a)
  await h.settle()
  board = h.store.requireBoardSync(s.id)
  assert.equal(board.facts.length, before, 'board self-IO and plugin_manager do not pollute Fact graph')

  // Structured JSON tool results summarize semantically rather than raw JSON brace lines.
  h.registerExternalTool('browser_navigate', async () => ({ url: 'http://127.0.0.1:17201/', title: 'DeepSeek Harness', summary: 'Navigated to http://127.0.0.1:17201/' }))
  await h.invokeExternal('browser_navigate', { url: 'http://127.0.0.1:17201/' }, a)
  await h.settle()
  board = h.store.requireBoardSync(s.id)
  const navFact = board.facts.at(-1)
  assert.match(navFact.description, /DeepSeek Harness/)
  assert.doesNotMatch(navFact.description, /"tabId"|"url":/)
  assertGraphInvariants(board)
})
