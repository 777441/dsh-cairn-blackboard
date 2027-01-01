#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// Standalone verifier for a persisted Cairn board directory (no runtime/model needed).
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

function resolveBoardDir(input) {
  if (input) return path.resolve(input)
  const dataDir = process.env.CAIRN_DATA_DIR || path.join(os.homedir(), '.dsh', 'cairn-boards')
  const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'))
  const entries = Object.values(index.boards || {}).filter(b => b.dir && fs.existsSync(path.join(b.dir, 'board.json')))
  if (!entries.length) throw new Error(`No boards found under ${dataDir}`)
  entries.sort((a, b) => String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')))
  return entries[0].dir
}

const dir = resolveBoardDir(process.argv[2])
const board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'))
const errors = []
const factIds = new Set(board.facts.map(f => f.id))
if (!factIds.has('origin') || !factIds.has('goal')) errors.push('missing origin or goal Fact')
for (const f of board.facts) {
  if (Object.keys(f).sort().join(',') !== 'description,id') errors.push(`Fact ${f.id} has non-Cairn fields`)
}
const intentIds = new Set()
for (const i of board.intents) {
  if (intentIds.has(i.id)) errors.push(`duplicate Intent id ${i.id}`)
  intentIds.add(i.id)
  if (!Array.isArray(i.from) || !i.from.length) errors.push(`${i.id}: empty from`)
  for (const fid of i.from || []) {
    if (!factIds.has(fid)) errors.push(`${i.id}: missing from Fact ${fid}`)
    if (fid === 'goal') errors.push(`${i.id}: goal used in from`)
  }
  if (i.to !== null && i.to !== 'goal' && !factIds.has(i.to)) errors.push(`${i.id}: target Fact ${i.to} missing`)
  if (i.to !== null && !i.concluded_at) errors.push(`${i.id}: to set without concluded_at`)
}
for (const f of board.facts) {
  if (f.id !== 'origin' && f.id !== 'goal' && !board.intents.some(i => i.to === f.id)) errors.push(`orphan Fact ${f.id} not reached by an Intent`)
}
const goalEdges = board.intents.filter(i => i.to === 'goal')
if (board.project.status === 'completed' && goalEdges.length !== 1) errors.push('completed project must have exactly one to=goal intent')
if (board.project.status !== 'completed' && goalEdges.length !== 0) errors.push('non-completed project must not retain to=goal intent')

for (const file of ['board.json', 'graph.yaml', 'timeline.md', 'board.html']) {
  if (!fs.existsSync(path.join(dir, file))) errors.push(`missing export file ${file}`)
}

const provenance = Object.entries(board.meta?.sources || {}).flatMap(([factId, list]) => list.map(s => ({ factId, ...s })))
const subagentIds = new Set(Object.values(board.meta?.members || {}).filter(m => m.role !== 'root').map(m => m.id))
const subagentEvidence = provenance.filter(s => (s.agentId && subagentIds.has(s.agentId)) || String(s.tool || '').startsWith('subagent/'))

const report = {
  ok: errors.length === 0,
  dir,
  project: board.project.id,
  status: board.project.status,
  revision: board.meta?.revision,
  counts: {
    facts: board.facts.length,
    openIntents: board.intents.filter(i => i.to === null).length,
    workingIntents: board.intents.filter(i => i.to === null && i.worker).length,
    unclaimedIntents: board.intents.filter(i => i.to === null && !i.worker).length,
    concludedIntents: board.intents.filter(i => i.to !== null && i.to !== 'goal').length,
    goalEdges: goalEdges.length,
    hints: board.hints.length,
    members: Object.keys(board.meta?.members || {}).length,
    subagentMembers: subagentIds.size,
    toolEvidenceRecords: provenance.filter(s => s.kind === 'tool').length,
    subagentEvidenceRecords: subagentEvidence.length,
  },
  errors,
}
console.log(JSON.stringify(report, null, 2))
process.exit(report.ok ? 0 : 1)
