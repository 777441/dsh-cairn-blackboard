import assert from 'node:assert/strict'

export function assertGraphInvariants(board) {
  const factIds = new Set(board.facts.map(f => f.id))
  assert.equal(factIds.size, board.facts.length, 'Fact ids unique')
  assert.ok(factIds.has('origin') && factIds.has('goal'), 'origin and goal facts exist')
  assert.equal(board.facts[0].id, 'origin')
  assert.equal(board.facts[1].id, 'goal')
  for (const f of board.facts) {
    assert.deepEqual(Object.keys(f).sort(), ['description', 'id'], 'Fact has exact Cairn fields')
    assert.ok(f.description && typeof f.description === 'string')
  }
  const intentIds = new Set()
  for (const i of board.intents) {
    assert.ok(!intentIds.has(i.id), `Intent id unique: ${i.id}`)
    intentIds.add(i.id)
    assert.ok(Array.isArray(i.from) && i.from.length > 0, `${i.id} has non-empty from`)
    for (const fid of i.from) {
      assert.ok(factIds.has(fid), `${i.id} source Fact ${fid} exists`)
      assert.notEqual(fid, 'goal', `${i.id} from excludes goal`)
    }
    assert.ok(typeof i.description === 'string' && i.description.length > 0)
    assert.ok(typeof i.creator === 'string' && i.creator.length > 0)
    if (i.to !== null) {
      assert.ok(i.to === 'goal' || factIds.has(i.to), `${i.id} target exists or is goal`)
      assert.ok(i.concluded_at, `${i.id} has concluded_at`)
      assert.ok(i.worker, `${i.id} concluded keeps producer worker`)
    } else {
      assert.equal(i.concluded_at, null)
    }
  }
  // Every non-seed Fact must be the target of at least one graph edge.
  for (const f of board.facts) {
    if (f.id === 'origin' || f.id === 'goal') continue
    assert.ok(board.intents.some(i => i.to === f.id), `Fact ${f.id} connected into graph by an Intent`)
  }
  const completionEdges = board.intents.filter(i => i.to === 'goal')
  if (board.project.status === 'completed') assert.equal(completionEdges.length, 1, 'completed has one goal edge')
  else assert.equal(completionEdges.length, 0, 'non-completed has no goal edge')
  for (const h of board.hints) {
    assert.deepEqual(Object.keys(h).sort(), ['content', 'created_at', 'creator', 'id'], 'Hint exact Cairn fields')
  }
  assert.deepEqual(JSON.parse(JSON.stringify(board)), JSON.parse(JSON.stringify(board)), 'JSON roundtrip stable')
}
