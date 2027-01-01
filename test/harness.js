import { EventEmitter } from 'node:events'
import { createCairnController } from '../index.js'

class MockSession {
  constructor({ id, parentSession = undefined, origin = undefined, cwd = '/tmp/cairn-workspace', delegationDepth = 0 }) {
    this.id = id
    this.header = { id, createdAt: Date.now(), cwd, parentSession, origin, delegationDepth, version: 1 }
    this.events = []
    this._nextSeq = 1
    this._bus = null
  }

  append(type, data) {
    const event = { type, seq: this._nextSeq++, time: Date.now(), data }
    this.events.push(event)
    this._bus?.emit('session/event', this, event)
    return event
  }

  ownEvents() { return this.events.slice() }
  snapshotEvents() { return this.events.slice() }

  user(text, sourceKind = 'user') {
    return this.append('user/message', {
      id: `msg-${this.id}-${this._nextSeq}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: sourceKind },
    })
  }
}

export async function createHarness(options = {}) {
  const emitter = new EventEmitter()
  emitter.setMaxListeners(100)
  const disposers = []
  const tools = new Map()
  const sections = new Map()
  const contexts = new Map()
  const commands = new Map()
  const sessions = new Map()
  const agents = new Map()
  const memberNames = new Map()
  const rootIds = new Map()

  const ctx = {
    logger: options.logger || { info() {}, warn() {}, error() {} },
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    },
    on(event, listener) {
      emitter.on(event, listener)
      const dispose = () => emitter.off(event, listener)
      disposers.push(dispose)
      return dispose
    },
    get(key) { return ctx[key] },
    tools: {
      register(def) {
        if (tools.has(def.name)) throw new Error(`duplicate tool ${def.name}`)
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
      get(name) { return tools.get(name) },
      getAll() { return [...tools.values()] },
    },
    systemPrompt: {
      section(def) { sections.set(def.name, def); return () => sections.delete(def.name) },
      context(def) { contexts.set(def.name, def); return () => contexts.delete(def.name) },
    },
    sessions: {
      get(id) { return sessions.get(String(id)) },
      list() { return [...sessions.values()] },
    },
    agents: {
      get(id) { return agents.get(String(id)) },
      list() { return [...agents.values()] },
    },
    subagents: {
      rootOf(agent) {
        const id = String(agent.id)
        const rootId = rootIds.get(id) || id
        const rootAgent = agents.get(rootId)
        return rootAgent || { id: rootId }
      },
      namesOf(agent) { return { self: memberNames.get(String(agent.id)) || String(agent.id) } },
    },
    commands: {
      register(def) { commands.set(def.name, def); return () => commands.delete(def.name) },
      find(_agent, name) { return commands.get(name) },
    },
  }

  function makeSession({ id, parentSession, origin, cwd } = {}) {
    const sid = id || `session-${sessions.size + 1}`
    const s = new MockSession({ id: sid, parentSession, origin, cwd })
    s._bus = emitter
    sessions.set(sid, s)
    return s
  }

  function makeAgent(session, name) {
    const agent = { id: session.id, session }
    agents.set(String(session.id), agent)
    if (name) memberNames.set(String(session.id), name)
    rootIds.set(String(session.id), rootIds.get(String(session.id)) || String(session.id))
    return agent
  }

  let callCounter = 0
  function emitToolResult(exec, result) {
    emitter.emit('tools/result', Object.freeze(exec), Object.freeze(result))
  }

  async function callTool(name, args, agent, options = {}) {
    const def = tools.get(name)
    if (!def) throw new Error(`Tool ${name} not registered in mock`)
    const callId = options.callId || `call-${++callCounter}`
    const exec = {
      callId,
      rootCallId: callId,
      name,
      arguments: args,
      agent: options.omitAgent ? undefined : agent,
      signal: new AbortController().signal,
      deferContext() {},
      concludeTurn() {},
    }
    if (agent?.session && options.logCall !== false) {
      agent.session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args ?? {}) })
    }
    let value
    try {
      value = await def.execute(args ?? {}, exec)
    } catch (err) {
      const failed = { isError: true, error: { message: err.message, name: err.name, info: err.code ? { code: err.code } : undefined }, content: [{ type: 'text', text: `Error: ${err.message}` }] }
      emitToolResult(exec, failed)
      return { ok: false, error: err, exec, result: failed }
    }
    const content = def.output.render(args ?? {}, value)
    const result = { isError: false, value, content }
    emitToolResult(exec, result)
    return { ok: value && typeof value === 'object' && 'ok' in value ? Boolean(value.ok) : true, value, content, exec, result }
  }

  function registerExternalTool(name, handler) {
    tools.set(name, {
      name,
      description: `mock external ${name}`,
      parameters: { type: 'object', additionalProperties: true },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] },
      async execute(args, exec) { return handler(args, exec) },
    })
  }

  async function invokeExternal(name, args, agent, options = {}) {
    const def = tools.get(name)
    if (!def) throw new Error(`External tool ${name} not registered`)
    const callId = options.callId || `ext-${++callCounter}`
    const exec = { callId, rootCallId: callId, name, arguments: args, agent, signal: new AbortController().signal, deferContext() {}, concludeTurn() {} }
    let value
    let failed
    try {
      value = await def.execute(args ?? {}, exec)
    } catch (err) {
      failed = { isError: true, error: { message: err.message, info: { code: err.code || 'EXTERNAL_FAIL', name: err.name } }, content: [{ type: 'text', text: `Error: ${err.message}` }] }
    }
    const result = failed || (options.wrapError ? { isError: true, error: { message: String(value) }, content: [{ type: 'text', text: String(value) }] } : { isError: false, value: typeof value === 'object' ? value : { output: value }, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] })
    emitToolResult(exec, result)
    return { exec, result, value }
  }

  function emitExternalOutcome(name, args, text, agent, options = {}) {
    const callId = options.callId || `raw-${++callCounter}`
    const exec = { callId, rootCallId: callId, name, arguments: args, agent, signal: new AbortController().signal }
    const isError = Boolean(options.isError)
    const result = isError
      ? { isError: true, error: { message: text, info: { code: options.code || 'TOOL_FAILED' } }, content: [{ type: 'text', text: `Error: ${text}` }] }
      : { isError: false, value: { text }, content: [{ type: 'text', text }] }
    emitToolResult(exec, result)
    return { exec, result }
  }

  async function emitSerial(event, payload) {
    // Mirror Cordis serial mode enough for listener return promises; ctx.on handlers are plain functions.
    for (const listener of emitter.listeners(event)) await listener(payload)
  }

  async function spawnChild({ parent, id, name, prompt, local = true, commitPromptBeforeStart = true, provider = 'spawn' } = {}) {
    const childId = id || `child-${sessions.size + 1}`
    const runId = `run-${childId}-1`
    rootIds.set(childId, rootIds.get(String(parent.id)) || String(parent.id))
    let session = null
    let agent = null
    if (local) {
      session = makeSession({ id: childId, parentSession: String(parent.id), origin: 'subagent' })
      agent = makeAgent(session, name)
      if (commitPromptBeforeStart && prompt) session.user(prompt)
      await emitSerial('agent/created', { agent, source: 'startup' })
    }
    memberNames.set(childId, name || childId)
    const info = { runId, provider, parentSessionId: String(parent.id), id: childId, local }
    emitter.emit('subagent/start', info)
    if (local && !commitPromptBeforeStart && prompt) session.user(prompt)
    return { id: childId, runId, info, session, agent, name: name || childId }
  }

  function endChild(child, stopReason = 'completed', text = '') {
    const info = {
      ...child.info,
      stopReason,
      lastAssistantMessage: text ? [{ type: 'text', text }] : undefined,
    }
    emitter.emit('subagent/end', info)
    return info
  }

  const controller = await createCairnController(ctx, { dataDir: options.dataDir, ...options.config })

  return {
    ctx,
    controller,
    store: controller.store,
    sessions,
    agents,
    tools,
    sections,
    contexts,
    commands,
    makeSession,
    makeAgent,
    callTool,
    registerExternalTool,
    invokeExternal,
    emitExternalOutcome,
    emitLifecycle(event, info) { emitter.emit(event, info) },
    spawnChild,
    endChild,
    async settle() {
      for (let i = 0; i < 8; i += 1) {
        await controller.idle()
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      await controller.idle()
    },
    contextFor(session, agent) {
      const provider = contexts.get('cairn:graph')
      return provider.text({ session, scope: agent || { id: session.id }, agent: agent || { id: session.id, session } })
    },
    async runCommand(agent, line = '/cairn') {
      const def = commands.get('cairn')
      const space = line.indexOf(' ')
      const rawInput = space === -1 ? '' : line.slice(space + 1)
      return def.handler({ commandId: 'cmd-1', agent, rawInput, attachments: [], signal: new AbortController().signal })
    },
    async close() {
      for (const d of [...disposers].reverse()) {
        try {
          if (typeof d === 'function') await d()
        } catch { /* cleanup */ }
      }
    },
  }
}
