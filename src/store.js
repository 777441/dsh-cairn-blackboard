// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { createProject, ensureMeta, expireLeases, isoNow, touch } from './graph.js'
import { isErrorLeadWorthy, looksLikeStoredLead } from './analyzer.js'
import { toHtml, toMarkdown, toTimeline, toYamlGraph } from './export.js'

async function atomicWrite(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`
  try {
    await fs.writeFile(tmp, content, 'utf8')
    try {
      await fs.rename(tmp, file)
    } catch (err) {
      if (err && ['EPERM', 'EEXIST', 'EACCES'].includes(err.code)) {
        await fs.rm(file, { force: true })
        await fs.rename(tmp, file)
      } else throw err
    }
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (err) {
    if (err?.code === 'ENOENT') return fallback
    throw err
  }
}

export class CairnStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir
    if (!this.dataDir) throw new Error('CairnStore requires dataDir')
    this.logger = options.logger || console
    this.intentTimeoutMs = options.intentTimeoutMs
    this.reasonTimeoutMs = options.reasonTimeoutMs
    this.debounceMs = options.flushDebounceMs ?? 120
    this.rootResolver = options.rootResolver || null
    this.sessionHeaderGetter = options.sessionHeaderGetter || null
    this.boards = new Map()
    this.memberRoots = new Map()
    this.parentOverrides = new Map()
    this.writeChains = new Map()
    this.deletedRoots = new Set()
    this.indexChain = Promise.resolve()
    this.dirtyRoots = new Set()
    this.flushTimer = null
    this.indexPath = path.join(this.dataDir, 'index.json')
    this.index = { version: 1, sessions: {}, boards: {} }
    this.closed = false
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true })
    const loaded = await readJson(this.indexPath, null)
    if (loaded && loaded.version === 1) {
      this.index = { version: 1, sessions: loaded.sessions || {}, boards: loaded.boards || {} }
      for (const [sid, info] of Object.entries(this.index.sessions)) {
        if (info?.rootId) this.memberRoots.set(sid, info.rootId)
      }
    }
    return this
  }

  safeDirName(rootId) {
    const slug = String(rootId).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 72) || 'board'
    return `${slug}-${crypto.createHash('sha256').update(String(rootId)).digest('hex').slice(0, 8)}`
  }

  dirFor(rootId) {
    return this.index.boards[rootId]?.dir || path.join(this.dataDir, this.safeDirName(rootId))
  }

  async getBoard(rootId) {
    rootId = String(rootId)
    if (this.boards.has(rootId)) return this.boards.get(rootId)
    const file = path.join(this.dirFor(rootId), 'board.json')
    const board = await readJson(file, null)
    if (!board || !board.project || !Array.isArray(board.facts) || !Array.isArray(board.intents)) return null
    ensureMeta(board)
    this.pruneInvalidAutoLeads(board)
    this.boards.set(rootId, board)
    this.memberRoots.set(rootId, rootId)
    return board
  }

  pruneInvalidAutoLeads(board) {
    const bad = board.intents.filter(i => {
      if (i.to !== null || i.worker) return false
      const source = board.meta?.intentMeta?.[i.id]?.source
      if (source === 'tool-explicit-lead') return !looksLikeStoredLead(i.description)
      if (source === 'tool-error-lead') return !looksLikeStoredLead(i.description) || !isErrorLeadWorthy(i.description)
      return false
    })
    const beforeHints = board.hints.length
    board.hints = board.hints.filter(h => !(h.creator === 'user' && /^\s*\[Thread digest:/.test(h.content)))
    if (!bad.length && board.hints.length === beforeHints) return 0
    const ids = new Set(bad.map(i => i.id))
    board.intents = board.intents.filter(i => !ids.has(i.id))
    for (const id of ids) delete board.meta.intentMeta[id]
    touch(board)
    return bad.length + (beforeHints - board.hints.length)
  }

  requireBoardSync(rootId) {
    const board = this.boards.get(String(rootId))
    if (!board) throw new Error(`Board ${rootId} is not loaded`)
    return board
  }

  async ensureBoard(input) {
    const rootId = String(input.rootId)
    await this.getBoard(rootId)
    return this.mutate(rootId, board => {
      const placeholder = !board.meta.initializedFromUser
      if (input.origin && input.goal && (placeholder || input.forceMeta)) {
        board.facts[0].description = input.origin
        board.facts[1].description = input.goal
        board.meta.factMeta.origin.description = input.origin
        board.meta.factMeta.goal.description = input.goal
      }
      if (input.title && (placeholder || !board.titleSetByUser)) board.project.title = String(input.title).slice(0, 120)
      if (input.cwd && !board.meta.cwd) board.meta.cwd = input.cwd
      if (input.origin && input.goal) board.meta.initializedFromUser = true
      this.registerMemberSync(board, { sessionId: rootId, parentId: null, label: 'lead', role: 'root', kind: 'root' })
      this.markDirty(rootId)
      return board
    })
  }

  async createIfMissing(input) {
    const rootId = String(input.rootId)
    this.deletedRoots.delete(rootId)
    const existing = await this.getBoard(rootId)
    if (existing) return this.ensureBoard({ ...input, rootId })
    const board = createProject({
      id: input.projectId || `proj_${crypto.createHash('sha256').update(rootId).digest('hex').slice(0, 10)}`,
      rootSessionId: rootId,
      title: input.title,
      origin: input.origin,
      goal: input.goal,
      bootstrapEnabled: input.bootstrapEnabled !== false,
      now: input.now ?? Date.now(),
    })
    board.meta.initializedFromUser = Boolean(input.origin && input.goal)
    if (input.cwd) board.meta.cwd = input.cwd
    this.boards.set(rootId, board)
    this.memberRoots.set(rootId, rootId)
    this.registerMemberSync(board, { sessionId: rootId, parentId: null, label: 'lead', role: 'root', kind: 'root' })
    this.index.boards[rootId] = {
      dir: this.dirFor(rootId),
      projectId: board.project.id,
      title: board.project.title,
      createdAt: board.project.created_at,
      lastActiveAt: isoNow(),
    }
    this.markDirty(rootId)
    this.scheduleIndexSave()
    return board
  }

  registerMemberSync(board, info) {
    const rootId = board.meta.rootSessionId || board.project.id
    const sid = String(info.sessionId)
    const prev = board.meta.members[sid]
    const timestamp = isoNow(info.now ?? Date.now())
    const label = (prev?.label && info.label && prev.label.startsWith('sub-') && !String(info.label).startsWith('sub-'))
      ? info.label
      : (info.label || prev?.label || (sid === rootId ? 'lead' : sid.slice(0, 10)))
    const cleanSuffix = sid.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || sid.slice(0, 6)
    board.meta.members[sid] = {
      id: sid,
      parentId: info.parentId !== undefined ? info.parentId : prev?.parentId ?? null,
      label,
      workerKey: prev?.workerKey || (sid === rootId ? 'lead' : `${label}#${cleanSuffix}`),
      role: info.role || prev?.role || (sid === rootId ? 'root' : 'subagent'),
      kind: info.kind || prev?.kind || 'local',
      provider: info.provider || prev?.provider,
      status: info.status || prev?.status || 'active',
      lastRunId: info.runId || prev?.lastRunId,
      lastPromptSeq: info.lastPromptSeq !== undefined ? info.lastPromptSeq : prev?.lastPromptSeq,
      firstSeenAt: prev?.firstSeenAt || timestamp,
      lastSeenAt: timestamp,
    }
    this.memberRoots.set(sid, rootId)
    this.index.sessions[sid] = { rootId, parentId: board.meta.members[sid].parentId }
    this.scheduleIndexSave()
    this.markDirty(rootId)
  }

  async registerMember(rootId, info) {
    await this.getBoard(rootId)
    return this.mutate(rootId, board => {
      this.registerMemberSync(board, info)
      touch(board)
      return board.meta.members[String(info.sessionId)]
    })
  }

  rememberSubagentParent(childId, parentId) {
    this.parentOverrides.set(String(childId), String(parentId))
    const knownRoot = this.memberRoots.get(String(parentId)) || this.resolveRootFromHeaders(String(parentId))
    if (knownRoot) {
      this.memberRoots.set(String(childId), knownRoot)
      this.index.sessions[String(childId)] = { rootId: knownRoot, parentId: String(parentId) }
      this.scheduleIndexSave()
    }
  }

  resolveRootSync(sessionId, agent = null) {
    sessionId = String(sessionId)
    if (agent && this.rootResolver) {
      try {
        const rootAgent = this.rootResolver(agent)
        if (rootAgent?.id) {
          const rootId = String(rootAgent.id)
          this.memberRoots.set(sessionId, rootId)
          return rootId
        }
      } catch {
        // Fall through to synchronous maps and headers.
      }
    }
    if (this.memberRoots.has(sessionId)) return this.memberRoots.get(sessionId)
    const rootId = this.resolveRootFromHeaders(sessionId)
    this.memberRoots.set(sessionId, rootId)
    return rootId
  }

  seedSync(input) {
    const rootId = String(input.rootId)
    let board = this.boards.get(rootId)
    if (!board) {
      board = createProject({
        id: `proj_${crypto.createHash('sha256').update(rootId).digest('hex').slice(0, 10)}`,
        rootSessionId: rootId,
        title: input.title,
        origin: input.origin || input.title || '任务起点',
        goal: input.goal || input.origin || '完成用户任务',
        bootstrapEnabled: input.bootstrapEnabled !== false,
      })
      board.meta.initializedFromUser = Boolean(input.goal)
      this.boards.set(rootId, board)
      this.memberRoots.set(rootId, rootId)
    } else if (!board.meta.initializedFromUser && input.goal) {
      board.facts[0].description = input.origin || board.facts[0].description
      board.facts[1].description = input.goal
      board.meta.initializedFromUser = true
      touch(board)
    }
    if (input.cwd && !board.meta.cwd) board.meta.cwd = input.cwd
    this.registerMemberSync(board, { sessionId: rootId, parentId: null, label: 'lead', role: 'root', kind: 'root' })
    this.index.boards[rootId] = {
      dir: this.dirFor(rootId),
      projectId: board.project.id,
      title: board.project.title,
      createdAt: board.project.created_at,
      lastActiveAt: isoNow(),
    }
    this.markDirty(rootId)
    return board
  }

  resolveRootFromHeaders(sessionId) {
    if (this.memberRoots.has(sessionId)) return this.memberRoots.get(sessionId)
    if (this.parentOverrides.has(sessionId)) {
      return this.resolveRootFromHeaders(this.parentOverrides.get(sessionId))
    }
    let current = String(sessionId)
    const seen = new Set([current])
    for (let depth = 0; depth < 32; depth += 1) {
      if (this.memberRoots.has(current)) return this.memberRoots.get(current)
      if (this.parentOverrides.has(current)) {
        current = this.parentOverrides.get(current)
        continue
      }
      const header = this.sessionHeaderGetter ? this.sessionHeaderGetter(current) : null
      const parent = header?.parentSession
      const isSub = header?.origin === 'subagent' || (header?.delegationDepth || 0) > 0
      if (!parent || !isSub || seen.has(parent)) break
      seen.add(parent)
      current = String(parent)
    }
    return current
  }

  async resolveRootForSession(sessionId, agent = null) {
    sessionId = String(sessionId)
    if (agent && this.rootResolver) {
      try {
        const rootAgent = this.rootResolver(agent)
        if (rootAgent?.id) {
          const rootId = String(rootAgent.id)
          this.memberRoots.set(sessionId, rootId)
          return rootId
        }
      } catch {
        // Agent may be non-resident or an external child; fall back to durable parent chain.
      }
    }
    if (this.memberRoots.has(sessionId)) return this.memberRoots.get(sessionId)
    const header = this.sessionHeaderGetter ? this.sessionHeaderGetter(sessionId) : (agent?.session?.header || null)
    if (header) {
      // Header walk distinguishes subagent lineage from ordinary session forks.
      let current = sessionId
      const seen = new Set([current])
      let h = header
      for (let depth = 0; depth < 32; depth += 1) {
        if (this.memberRoots.has(current)) return this.memberRoots.get(current)
        const isSub = h?.origin === 'subagent' || this.parentOverrides.has(current)
        const parent = h?.parentSession
        if (!isSub || !parent || seen.has(String(parent))) break
        seen.add(String(parent))
        current = String(parent)
        h = this.sessionHeaderGetter ? this.sessionHeaderGetter(current) : null
        if (!h) break
      }
      this.memberRoots.set(sessionId, current)
      return current
    }
    for (const [sid, entry] of Object.entries(this.index.sessions)) {
      if (sid === sessionId && entry?.rootId) {
        this.memberRoots.set(sessionId, entry.rootId)
        return entry.rootId
      }
    }
    // Last resort: inspect persisted member tables for cold-restored sessions.
    for (const [rootId] of Object.entries(this.index.boards).slice(-200)) {
      const board = await this.getBoard(rootId)
      if (board?.meta?.members?.[sessionId]) {
        this.memberRoots.set(sessionId, rootId)
        return rootId
      }
    }
    return sessionId
  }

  mutate(rootId, fn) {
    rootId = String(rootId)
    const board = this.boards.get(rootId)
    if (!board) throw new Error(`Board ${rootId} not loaded; call createIfMissing/getBoard first`)
    const beforeRevision = board.meta?.revision || 0
    const result = fn(board)
    if ((board.meta?.revision || 0) !== beforeRevision) {
      this.index.boards[rootId] = {
        ...(this.index.boards[rootId] || {}),
        dir: this.dirFor(rootId),
        projectId: board.project.id,
        title: board.project.title,
        createdAt: board.project.created_at,
        lastActiveAt: isoNow(),
        status: board.project.status,
      }
      this.scheduleIndexSave()
    }
    this.markDirty(rootId)
    return result
  }

  markDirty(rootId) {
    if (this.closed) return
    this.dirtyRoots.add(String(rootId))
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush().catch(err => this.logger.warn?.(`[cairn] background flush failed: ${err.message}`))
    }, this.debounceMs)
    this.flushTimer.unref?.()
  }

  scheduleIndexSave() {
    if (this.closed) return
    this._indexDirty = true
    if (this._indexScheduled) return
    this._indexScheduled = true
    queueMicrotask(() => {
      this._indexScheduled = false
      if (this._indexDirty && !this.closed) this.saveIndex().catch(err => this.logger.warn?.(`[cairn] index save failed: ${err.message}`))
    })
  }

  async saveIndex() {
    if (this.closed) return
    const snapshot = JSON.stringify(this.index, null, 2)
    const task = this.indexChain.catch(() => {}).then(() => atomicWrite(this.indexPath, snapshot))
    this.indexChain = task.catch(() => {})
    await task
    this._indexDirty = false
  }

  enqueueWrite(rootId, taskFn) {
    const prev = this.writeChains.get(rootId) || Promise.resolve()
    const next = prev.catch(() => {}).then(taskFn)
    this.writeChains.set(rootId, next.catch(() => {}))
    return next
  }

  async flush(rootId = null) {
    if (!rootId && this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    const targets = rootId ? [String(rootId)] : [...this.dirtyRoots]
    this.dirtyRoots.delete(String(rootId))
    if (!rootId) this.dirtyRoots.clear()
    for (const id of targets) {
      if (!this.boards.has(id) || this.deletedRoots.has(id)) continue
      await this.enqueueWrite(id, async () => {
        if (this.closed && rootId === null) return
        const current = this.boards.get(id)
        if (!current) return
        const snapshot = structuredClone(current)
        const dir = this.dirFor(id)
        await Promise.all([
          atomicWrite(path.join(dir, 'board.json'), JSON.stringify(snapshot, null, 2)),
          atomicWrite(path.join(dir, 'graph.yaml'), toYamlGraph(snapshot)),
          atomicWrite(path.join(dir, 'timeline.md'), toTimeline(snapshot)),
          atomicWrite(path.join(dir, 'board.html'), toHtml(snapshot, dir, this.liveApiUrl || '')),
        ])
      })
    }
    if (this._indexDirty) await this.saveIndex().catch(() => {})
  }

  async saveArtifact(rootId, fileName, text, maxBytes = 96 * 1024) {
    const safeName = String(fileName).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)
    const fullPath = path.join(this.dirFor(rootId), 'artifacts', safeName)
    const content = Buffer.byteLength(String(text), 'utf8') > maxBytes ? String(text).slice(0, maxBytes) + '\n...[truncated]' : String(text)
    await atomicWrite(fullPath, content)
    return fullPath
  }

  contextSnapshot(rootId, actor, config = {}) {
    const board = this.boards.get(String(rootId))
    if (!board) return ''
    const changed = expireLeases(board, Date.now(), { intentTimeoutMs: this.intentTimeoutMs, reasonTimeoutMs: this.reasonTimeoutMs })
    if (changed) this.markDirty(rootId)
    return toMarkdown(board, { dir: this.dirFor(rootId), actorId: actor?.sessionId, maxFacts: config.maxFacts, maxIntents: config.maxIntents })
  }

  markdownFor(rootId, options = {}) {
    const board = this.boards.get(String(rootId))
    if (!board) return ''
    return toMarkdown(board, { dir: this.dirFor(rootId), ...options })
  }

  boardDir(rootId) {
    return this.dirFor(String(rootId))
  }

  /**
   * Delete a board's on-disk directory and index entries (chat sessions themselves are untouched).
   * Safe by construction: only removes directories strictly inside dataDir, and blocks queued
   * async flushes from recreating files for the deleted board. If the session later runs again,
   * createIfMissing starts a fresh empty board for it.
   */
  async deleteBoard(key) {
    let rootId = String(key || '').trim()
    if (!rootId) throw new Error('deleteBoard requires rootSessionId')
    if (this.index.sessions[rootId]?.rootId) rootId = String(this.index.sessions[rootId].rootId)
    else if (this.memberRoots.get(rootId)) rootId = this.memberRoots.get(rootId)

    const dir = path.resolve(this.dirFor(rootId))
    const base = path.resolve(this.dataDir)
    if (!dir.startsWith(base + path.sep)) {
      throw new Error(`拒绝删除数据目录之外的路径: ${dir}`)
    }

    this.deletedRoots.add(rootId)
    this.boards.delete(rootId)
    this.dirtyRoots.delete(rootId)
    delete this.index.boards[rootId]
    for (const [sid, info] of Object.entries(this.index.sessions)) {
      if (sid === rootId || info?.rootId === rootId) delete this.index.sessions[sid]
    }
    for (const [sid, mappedRoot] of [...this.memberRoots]) {
      if (sid === rootId || mappedRoot === rootId) this.memberRoots.delete(sid)
    }
    for (const sid of [...this.parentOverrides.keys()]) {
      if (sid === rootId || this.parentOverrides.get(sid) === rootId) this.parentOverrides.delete(sid)
    }

    // Wait for any already-running file writes for this board to settle before removing the folder.
    await (this.writeChains.get(rootId) || Promise.resolve()).catch(() => {})
    await fs.rm(dir, { recursive: true, force: true }).catch(err => { if (err?.code !== 'ENOENT') throw err })
    await this.saveIndex()
    return { rootId, dir }
  }

  async close() {
    await this.flush().catch(err => this.logger.warn?.(`[cairn] close flush failed: ${err.message}`))
    await this.indexChain.catch(() => {})
    this.closed = true
  }
}
