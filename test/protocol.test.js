import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  addHint,
  claimIntent,
  completeProject,
  concludeIntent,
  createProject,
  expireLeases,
  heartbeat,
  proposeIntents,
  reasonClaim,
  reasonHeartbeat,
  reasonRelease,
  releaseIntents,
  reopenProject,
  setProjectStatus,
} from '../src/graph.js'
import { createHarness } from './harness.js'
import { assertGraphInvariants } from './assertions.js'

function expectCairnCode(fn, code) {
  assert.throws(fn, err => err?.code === code)
}

test('Cairn 协议细节：来源校验、claim/heartbeat/release、懒超时、reason 租约、硬停止与完成语义', () => {
  const t0 = Date.parse('2027-01-01T00:00:00.000Z')
  const board = createProject({ id: 'proj_test', title: '协议', origin: '起点', goal: '目标', now: t0 })

  expectCairnCode(() => proposeIntents(board, [{ from: ['goal'], description: '错误来源' }], { creator: 'A' }), 'GOAL_IN_FROM')
  expectCairnCode(() => proposeIntents(board, [{ from: ['f999'], description: '不存在' }], { creator: 'A' }), 'FACT_NOT_FOUND')
  expectCairnCode(() => proposeIntents(board, [{ from: ['origin'], description: '预认领' }], { creator: 'A', worker: 'B' }), 'INVALID_WORKER')

  const made = proposeIntents(board, [
    { from: ['origin'], description: '方向甲：验证登录接口' },
    { from: ['origin'], description: '方向乙：验证导出接口' },
    { from: ['origin'], description: '方向甲：验证登录接口' },
  ], { creator: 'lead', maxIntents: 4 })
  assert.equal(made.length, 3)
  assert.equal(made[2].deduplicated, true, 'same batch duplicate open intent merged')
  const [i1, i2] = made.map(x => x.intent)

  claimIntent(board, i1.id, 'W1', { now: t0 })
  expectCairnCode(() => claimIntent(board, i1.id, 'W2', { now: t0 + 1000 }), 'INTENT_CLAIMED')
  expectCairnCode(() => releaseIntents(board, 'W2', i1.id, { now: t0 + 1000 }), 'INTENT_CLAIMED')
  const hb = heartbeat(board, 'W2', i2.id, { now: t0 + 1000 })
  assert.deepEqual(hb, [i2.id], 'heartbeat also claims an unclaimed intent')
  expectCairnCode(() => heartbeat(board, 'W1', i2.id, { now: t0 + 2000 }), 'INTENT_CLAIMED')

  // Lazy lease expiry releases stale W1 so W2 can claim after timeout.
  const tExpired = t0 + 200_000
  assert.equal(expireLeases(board, tExpired, { intentTimeoutMs: 180_000, reasonTimeoutMs: 120_000 }), true)
  assert.equal(board.intents.find(i => i.id === i1.id).worker, null)
  // i2 also had last heartbeat at t0+1000, so it expired as well; re-claim and release preserves last_heartbeat_at.
  claimIntent(board, i1.id, 'W2', { now: tExpired })
  const lastHb = board.intents.find(i => i.id === i1.id).last_heartbeat_at
  releaseIntents(board, 'W2', i1.id, { now: tExpired + 10 })
  const releasedI1 = board.intents.find(i => i.id === i1.id)
  assert.equal(releasedI1.worker, null)
  assert.equal(releasedI1.last_heartbeat_at, lastHb, 'release keeps last_heartbeat_at like Cairn SQL')

  // conclude may act on an unclaimed intent and keeps final worker permanently.
  const out = concludeIntent(board, i1.id, { worker: 'W3', description: '登录接口返回 200 并签发会话令牌' }, { now: tExpired + 20 })
  assert.equal(out.intent.to, out.fact.id)
  assert.equal(out.intent.worker, 'W3')
  expectCairnCode(() => concludeIntent(board, i1.id, { worker: 'W3', description: '再次提交' }), 'INTENT_CONCLUDED')

  // Reason lease semantics: idempotent same-worker claim does not renew timestamp or change trigger.
  reasonClaim(board, { worker: 'W1', trigger: 'initial' }, { now: t0 + 300_000 })
  const firstHb = board.project.reason.last_heartbeat_at
  reasonClaim(board, { worker: 'W1', trigger: 'changed_trigger' }, { now: t0 + 310_000 })
  assert.equal(board.project.reason.last_heartbeat_at, firstHb)
  assert.equal(board.project.reason.trigger, 'initial')
  expectCairnCode(() => reasonClaim(board, { worker: 'W2', trigger: 'parallel' }, { now: t0 + 311_000 }), 'REASON_CLAIMED')
  expectCairnCode(() => reasonHeartbeat(board, 'W2', { now: t0 + 311_000 }), 'REASON_CLAIMED')
  expectCairnCode(() => reasonRelease(board, 'W2', { now: t0 + 311_000 }), 'REASON_CLAIMED')
  reasonRelease(board, 'W1', { now: t0 + 312_000 })
  expectCairnCode(() => reasonHeartbeat(board, 'W1', { now: t0 + 313_000 }), 'REASON_UNCLAIMED')

  // complete does not require owning reason lease (Cairn server behavior) and clears reason.
  reasonClaim(board, { worker: 'W2', trigger: 'other_reason' }, { now: tExpired + 400_000 })
  const goalIntent = completeProject(board, { from: [out.fact.id], worker: 'W1', description: '证据已证明目标' }, { now: tExpired + 401_000 })
  assert.equal(goalIntent.to, 'goal')
  assert.equal(board.project.status, 'completed')
  assert.equal(board.project.reason, null)
  expectCairnCode(() => addHint(board, { content: '' }), 'EMPTY_HINT')
  const hintOnCompleted = addHint(board, { content: '完成后仍可写 Hint', creator: 'user' })
  assert.ok(hintOnCompleted.hint.id)
  expectCairnCode(() => setProjectStatus(board, 'active'), 'PROJECT_COMPLETED')

  const reopened = reopenProject(board, { description: '验收发现令牌过期策略不符', creator: 'W1' })
  assert.equal(reopened.intent.description, 'external_feedback')
  assert.equal(board.project.status, 'active')
  assertGraphInvariants(board)

  // Stopped hard stop clears workers and reason; resume active allowed; propose rejected while stopped.
  const stopMade = proposeIntents(board, [{ from: [out.fact.id], description: '待停止后验证的方向' }], { creator: 'lead' })[0].intent
  claimIntent(board, stopMade.id, 'lead', {})
  reasonClaim(board, { worker: 'lead', trigger: 'check' }, {})
  setProjectStatus(board, 'stopped')
  assert.equal(board.intents.find(i => i.id === stopMade.id).worker, null)
  assert.equal(board.project.reason, null)
  expectCairnCode(() => proposeIntents(board, [{ from: ['origin'], description: 'stopped 时禁止' }], { creator: 'lead' }), 'PROJECT_NOT_ACTIVE')
  setProjectStatus(board, 'active')
  assert.equal(board.project.status, 'active')
  assertGraphInvariants(board)
})

test('工具层批量提案按 Cairn Reason max_intents 截断并报告截断数', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-cap-'))
  const h = await createHarness({ dataDir, config: { maxIntentsPerReason: 3 } })
  t.after(async () => {
    await h.close()
    await fs.rm(dataDir, { recursive: true, force: true })
  })
  const s = h.makeSession({ id: 'root-cap' })
  const a = h.makeAgent(s)
  s.user('目标：测试提案上限')
  await h.settle()

  const result = await h.callTool('cairn_board', {
    action: 'propose',
    intents: [1, 2, 3, 4, 5].map(n => ({ from: ['origin'], description: `独立探索方向 ${n}` })),
  }, a)
  assert.equal(result.value.ok, true)
  assert.equal(result.value.intents.length, 3)
  assert.equal(result.value.truncated, 2)
  await h.settle()
})
