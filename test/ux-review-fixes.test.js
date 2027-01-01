import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { analyzeToolOutcome } from '../src/analyzer.js'
import { toHtml } from '../src/export.js'
import { createProject } from '../src/graph.js'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'

test('UX 修复回归：UI 交互回执与内置排除工具不再污染 Fact，allowTools 可显式恢复', () => {
  for (const name of ['browser_click', 'browser_scroll', 'browser_snapshot', 'browser_find', 'browser_screenshot', 'browser_type', 'history_read', 'history_search', 'skill']) {
    const out = analyzeToolOutcome({ name, arguments: { ref: 283 } }, { isError: false, content: [{ type: 'text', text: `Clicked ref 283 on https://example.com/api endpoint 200 OK PASS 已确认成功` }] }, {})
    assert.equal(out.action, 'skip', `${name} must be excluded from auto Facts`)
    assert.equal(out.reason, 'excluded_tool')
  }
  const restored = analyzeToolOutcome({ name: 'browser_click', arguments: {} }, { isError: false, content: [{ type: 'text', text: 'Clicked endpoint https://example.com/v2/api confirmed 200 OK PASS' }] }, { allowTools: ['browser_click'] })
  assert.equal(restored.action, 'fact', 'allowTools can opt back in explicitly')

  const receiptOnly = analyzeToolOutcome({ name: 'browser_evaluate', arguments: {} }, { isError: false, content: [{ type: 'text', text: 'Evaluated expression and read 880 characters as object' }], value: { valueType: 'object' } }, {})
  assert.equal(receiptOnly.action, 'skip')
  assert.equal(receiptOnly.reason, 'receipt_only')

  const editRes = analyzeToolOutcome({ name: 'edit', arguments: { file_path: 'src/a.js' } }, { isError: false, content: [{ type: 'text', text: 'The file src/a.js has been updated successfully\n{"path":"src/a.js","before":"' + 'x'.repeat(600) + '"}' }] }, {})
  assert.equal(editRes.action, 'fact')
  assert.equal(editRes.description, 'The file src/a.js has been updated successfully')
})

test('UX 修复回归：board.html 为 ARTEX 风格可拖动因果图页，无 meta refresh 且状态文案准确', () => {
  const origin = '工作目录测试起点 ' + 'A'.repeat(900)
  const goal = '目标：验证黑板界面 ' + 'B'.repeat(1200)
  const board = createProject({ id: 'proj_abc123', title: '原话：https://github.com/oritera/Cairn 使用7897端口代理下载', origin, goal })
  board.facts.push({ id: 'f001', description: '真实第一条增量事实：接口返回 200 <script>alert(1)</script>' })
  board.meta.factMeta.f001 = { category: 'fact', evidenceCount: 1 }
  board.meta.sources.f001 = [{ tool: 'win_bash', kind: 'tool', callId: 'c1', agentId: 'a1' }]
  board.intents.push({ id: 'i001', from: ['origin'], to: 'f001', description: '验证方向', creator: 'lead', worker: 'lead', last_heartbeat_at: board.project.created_at, created_at: board.project.created_at, concluded_at: board.project.created_at })

  const html = toHtml(board, '/tmp/board-dir')
  assert.ok(!html.includes('http-equiv="refresh"'), 'no meta refresh')
  assert.ok(html.includes('id="nodesLayer"') && html.includes('id="edgesSvg"') && html.includes('id="minimapSvg"'))
  assert.ok(html.includes('localStorage') && html.includes('cairn-graph-pos'), 'manual node positions persist in localStorage')
  assert.ok(!html.includes('<script>alert(1)</script>'), 'embedded JSON escapes < to prevent script breakout')
  assert.match(html, /<title>Cairn 黑板图 · 任务 3fd|^.*?Cairn 黑板图 · 任务 abc123/s)
  assert.ok(html.includes('/tmp/board-dir'), 'legend shows board directory path')
  assert.ok(html.includes('id="modeFacts"') && html.includes('id="modeCairn"'), 'pure Fact and Fact+Intent modes switchable')

  board.project.status = 'stopped'
  assert.match(toHtml(board, '/tmp/board-dir'), /项目已停止（status=stopped）/)
  board.project.status = 'completed'
  assert.match(toHtml(board, '/tmp/board-dir'), /Goal 已完成（status=completed）/)
})

test('UX 修复回归：工具与 /cairn 的路径、completed 的 reopen 指引、未知参数提示与 locale 一致性', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-ux-'))
  const h = await createHarness({ dataDir })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })
  const s = h.makeSession({ id: 'root-ux-test' })
  const a = h.makeAgent(s)
  s.user('目标：完成 UX 反馈测试')
  await h.settle()

  h.emitExternalOutcome('win_bash', { command: 'probe --version' }, 'probe v3.1 自检通过 PASS 版本 v3.1 已确认', a)
  await h.settle()
  const board = h.store.requireBoardSync(s.id)
  const factId = board.facts.find(f => f.id !== 'origin' && f.id !== 'goal').id

  const done = await h.callTool('cairn_board', { action: 'complete', from: [factId], description: '证据满足目标' }, a)
  assert.equal(done.value.ok, true)
  assert.equal(done.content[0].text.includes(done.value.files.html), true, 'rendered model text includes full html file path')

  const rejected = await h.callTool('cairn_board', { action: 'propose', from: [factId], description: '完成后继续探索' }, a)
  assert.equal(rejected.value.ok, false)
  assert.equal(rejected.value.status, 'completed')
  assert.ok(typeof rejected.value.revision === 'number')
  assert.match(rejected.content[0].text, /reopen/)
  assertGraphInvariants(h.store.requireBoardSync(s.id))

  const unknown = await h.runCommand(a, '/cairn unknown-flag')
  assert.match(unknown.text, /未识别的参数/)
  const help = await h.runCommand(a, '/cairn help')
  assert.match(help.text, /file:\/\/\//)
  const yamlObserve = await h.callTool('cairn_board', { action: 'observe', format: 'yaml' }, a)
  assert.match(yamlObserve.value.text, /# boardDir:/)

  const rootDir = path.resolve(import.meta.dirname, '..')
  const en = JSON.parse(await fs.readFile(path.join(rootDir, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(await fs.readFile(path.join(rootDir, 'locale/zh.json'), 'utf8'))
  assert.equal(en.meta.detail, 'docs/DETAIL.en.md')
  for (const file of [en.meta.detail, zh.meta.detail]) await fs.access(path.join(rootDir, file))
  assert.match(en.meta.description, /\/cairn/)
  assert.match(zh.meta.description, /board\.html/)
})
