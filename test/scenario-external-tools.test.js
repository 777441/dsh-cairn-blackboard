import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'

test('场景三：外部工具无需手动整理即产生事实与线索，并被下一步上下文和后续行动实际利用', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-tools-'))
  const h = await createHarness({ dataDir })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })

  const session = h.makeSession({ id: 'root-tools-001', cwd: '/workspace/recon' })
  const agent = h.makeAgent(session)
  session.user('目标：利用外部工具发现内部服务元数据线索，验证可读端点并记录关键证据')
  await h.settle()

  h.registerExternalTool('mcp__inventory__scan', async () => [
    '外部扫描完成：发现开放服务 http://10.20.30.40:8080/admin 与文档 https://example.internal/openapi.json',
    '接口 /api/v2/config 返回 401 鉴权提示，存在只读元数据镜像。',
    '下一步线索: 检查 /api/v2/config 的只读配置元数据与版本字段',
  ].join('\n'))

  const scan = await h.invokeExternal('mcp__inventory__scan', { cidr: '10.20.30.0/24', ports: '8080' }, agent)
  await h.settle()

  // NO cairn_board write call has been made: registration happened purely from tools/result.
  let board = h.store.requireBoardSync(session.id)
  const toolFact = board.facts.find(f => (board.meta.sources[f.id] || []).some(s => s.callId === scan.exec.callId))
  assert.ok(toolFact, 'external MCP tool result auto-registered as Fact')
  assert.equal(board.meta.factMeta[toolFact.id].category, 'finding')
  assert.match(toolFact.description, /8080|openapi/)
  const provenance = board.meta.sources[toolFact.id][0]
  assert.equal(provenance.tool, 'mcp__inventory__scan')
  assert.equal(provenance.agentId, session.id)
  assert.ok(provenance.arguments.includes('10.20.30.0/24'), 'necessary argument context preserved')
  assert.ok(provenance.excerpt.includes('/api/v2/config'), 'bounded original excerpt preserved for traceability')

  const leadIntent = board.intents.find(i => board.meta.intentMeta[i.id]?.category === 'lead' && i.description.includes('/api/v2/config') && i.to === null)
  assert.ok(leadIntent, 'explicit next-step clue became an open lead Intent')
  assert.ok(leadIntent.from.includes(toolFact.id), 'lead Intent originates from the tool Fact')
  assert.equal(leadIntent.worker, null)

  // Subsequent model request assembly automatically receives BOTH the Fact and the lead Intent.
  const autoContext = h.contextFor(session, agent)
  assert.match(autoContext, new RegExp(toolFact.id))
  assert.match(autoContext, /8080|openapi/)
  assert.match(autoContext, new RegExp(leadIntent.id))
  assert.match(autoContext, /线索/)
  assert.match(autoContext, /mcp__inventory__scan/)

  // Noise and self-calls are filtered; Fact/Intent counts stay clean.
  const beforeNoiseFacts = board.facts.length
  const beforeNoiseOpen = board.intents.filter(i => i.to === null).length
  h.emitExternalOutcome('win_bash', { command: 'true' }, '(no output)', agent)
  h.emitExternalOutcome('win_bash', { command: 'echo ok' }, 'ok', agent)
  h.emitExternalOutcome('read', { path: '/tmp/plain.txt' }, 'plain short text', agent)
  await h.callTool('cairn_board', { action: 'observe' }, agent)
  await h.settle()
  board = h.store.requireBoardSync(session.id)
  assert.equal(board.facts.length, beforeNoiseFacts, 'noise and own observe calls do not create Facts')
  assert.equal(board.intents.filter(i => i.to === null).length, beforeNoiseOpen, 'noise and own observe calls do not create Intents')

  // Repeated identical external tool findings corroborate provenance instead of multiplying nodes.
  for (let i = 0; i < 5; i += 1) await h.invokeExternal('mcp__inventory__scan', { cidr: '10.20.30.0/24', ports: '8080' }, agent)
  await h.settle()
  board = h.store.requireBoardSync(session.id)
  assert.equal(board.facts.length, beforeNoiseFacts, '5 repeated external results do not add duplicate Fact nodes')
  assert.equal(board.intents.filter(i => i.to === null).length, beforeNoiseOpen, 'repeated results do not add duplicate open lead Intents')
  assert.ok(board.meta.sources[toolFact.id].length >= 4, 'corroborating tool sources retained')
  assertGraphInvariants(board)

  // Model consumes the auto-recorded lead: claim -> external verification -> conclude -> complete.
  const claimed = await h.callTool('cairn_board', { action: 'claim', intentId: leadIntent.id }, agent)
  assert.equal(claimed.value.ok, true)
  assert.equal(claimed.value.intent.worker, 'lead')

  h.registerExternalTool('mcp__http__get', async ({ url }) => `GET ${url} 返回 200 OK：只读配置元数据 {"version":"v9.3","maintenance":false,"source":"mirror"}，已确认版本与可用性`)
  const verify = await h.invokeExternal('mcp__http__get', { url: 'http://10.20.30.40:8080/api/v2/config' }, agent)
  await h.settle()
  board = h.store.requireBoardSync(session.id)
  const verifyFact = board.facts.find(f => (board.meta.sources[f.id] || []).some(s => s.callId === verify.exec.callId))
  assert.ok(verifyFact, 'follow-up verification also auto-registered')
  assert.match(verifyFact.description, /v9\.3/)

  const leadConcluded = await h.callTool('cairn_board', {
    action: 'conclude',
    intentId: leadIntent.id,
    description: '已利用扫描线索验证 http://10.20.30.40:8080/api/v2/config 可直接返回 200 与只读版本 v9.3、maintenance=false 元数据，线索闭环。',
  }, agent)
  assert.equal(leadConcluded.value.ok, true)
  board = h.store.requireBoardSync(session.id)
  assert.equal(board.intents.find(i => i.id === leadIntent.id).to, leadConcluded.value.fact.id)

  // Failed external tool call -> confirmed negative Fact + error-derived lead Intent; duplicates dedupe.
  for (let i = 0; i < 3; i += 1) {
    h.emitExternalOutcome('mcp__http__probe', { url: 'https://127.0.0.1:9443/v1/health' }, 'connect ECONNREFUSED 127.0.0.1:9443 握手失败，健康检查端口未开放', agent, { isError: true, code: 'ECONNREFUSED' })
  }
  // A failure on an unknown/pre-policy tool path only reaching final tools/result (bypasses tools/post-execute).
  h.emitExternalOutcome('unregistered_remote_tool', { query: 'remote schema' }, 'remote upstream timeout after 30000ms with HTTP 504 gateway timeout', agent, { isError: true, code: 'TIMEOUT' })
  await h.settle()
  board = h.store.requireBoardSync(session.id)
  const negFacts = board.facts.filter(f => board.meta.factMeta[f.id]?.category === 'negative')
  assert.ok(negFacts.some(f => f.description.includes('ECONNREFUSED')), 'connection failure recorded as negative Fact')
  assert.ok(negFacts.some(f => f.description.includes('504') || f.description.includes('timeout')), 'tools/result captures failures that bypass post-execute')
  assert.equal(negFacts.filter(f => f.description.includes('ECONNREFUSED')).length, 1, '3 identical errors deduplicated into one negative Fact')
  assert.ok(board.intents.some(i => i.to === null && board.meta.intentMeta[i.id]?.category === 'lead' && i.description.includes('ECONNREFUSED')), 'failure produced an actionable error lead Intent')
  assertGraphInvariants(board)

  const done = await h.callTool('cairn_board', {
    action: 'complete',
    from: [toolFact.id, verifyFact.id, leadConcluded.value.fact.id],
    description: '外部工具自动登记的线索已驱动后续认领与验证：8080 镜像端点返回 200 和版本 v9.3，元数据目标达成；9443 拒绝连接已作为负事实留档。',
  }, agent)
  assert.equal(done.value.ok, true, JSON.stringify(done.value))
  assert.equal(h.store.requireBoardSync(session.id).project.status, 'completed')
  assertGraphInvariants(h.store.requireBoardSync(session.id))

  // Persisted artifacts reflect all three states on disk too.
  const html = await fs.readFile(path.join(h.store.boardDir(session.id), 'board.html'), 'utf8')
  assert.match(html, /mcp__inventory__scan/)
  assert.match(html, /v9\.3/)
  assert.match(html, /ECONNREFUSED/)
})
