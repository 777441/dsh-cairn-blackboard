// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import fs from 'node:fs'
import path from 'node:path'
import { intentLifecycle, isOpenIntent } from './graph.js'
import { getFactObservations, recentUnconcludedObservations } from './observations.js'

function mergedFactSources(board, fid) {
  const base = board.meta?.sources?.[fid] || []
  const linkedObs = getFactObservations(board, fid, 8)
  return [...base, ...linkedObs]
}

/**
 * Deterministic, side-effect-free history digest for Facts outside the recent window.
 * Never calls an LLM, never mutates the board, never bumps revision.
 */
export function buildHistoryDigest(board, { shownFactIds = [], maxChars = 1400, maxGroups = 12 } = {}) {
  const shown = new Set(shownFactIds)
  const hidden = board.facts.filter(f => f.id !== 'origin' && f.id !== 'goal' && !shown.has(f.id))
  if (!hidden.length) return { text: '', hiddenCount: 0, hiddenIds: [] }
  const hiddenIds = new Set(hidden.map(f => f.id))
  const groups = new Map()
  for (const f of hidden) {
    const producedBy = board.meta?.factMeta?.[f.id]?.producedByIntent || ''
    const intent = producedBy ? board.intents.find(i => i.id === producedBy && i.to === f.id) : null
    // Prefer a named exploration group for non-auto-explore intents or when several facts share a source intent.
    const imSrc = intent ? board.meta?.intentMeta?.[intent.id]?.source : ''
    const isAutoToolStep = intent && (imSrc === 'tool-auto' || imSrc === 'record-fact' || intent.description.startsWith('工具验证与观察') || intent.description.startsWith('登记确认事实'))
    const key = intent && !isAutoToolStep ? `intent:${intent.id}` : `cat:${board.meta?.factMeta?.[f.id]?.category || 'fact'}`
    if (!groups.has(key)) groups.set(key, { key, intent: key.startsWith('intent:') ? intent : null, facts: [] })
    groups.get(key).facts.push(f)
  }
  const ordered = [...groups.values()].sort((a, b) => Number(a.facts[0].id.slice(1)) - Number(b.facts[0].id.slice(1)))
  const catLabel = { fact: '事实', finding: '线索/发现', result: '结果', negative: '负结果', feedback: '反馈' }
  const short = (s, n) => {
    const t = String(s || '').split(/[。！？\n]/).map(x => x.trim()).filter(Boolean)[0] || String(s || '')
    const one = t.replace(/\s+/g, ' ').trim()
    return one.length > n ? `${one.slice(0, n - 1)}…` : one
  }
  const lines = [`历史摘要区（滚出最近窗口的 ${hidden.length} 条 Fact 已折叠保留；仅展示压缩视图，原文与完整因果仍在图中，可用 observe 查看）:`]
  const groupLines = []
  for (const g of ordered.slice(0, maxGroups)) {
    const fids = g.facts.map(f => f.id)
    const range = fids.length > 1 ? `${fids[0]}–${fids[fids.length - 1]}` : fids[0]
    const counts = {}
    for (const f of g.facts) {
      const c = board.meta?.factMeta?.[f.id]?.category || 'fact'
      counts[c] = (counts[c] || 0) + 1
    }
    const ctext = Object.entries(counts).map(([c, n]) => `${catLabel[c] || c}×${n}`).join(', ')
    const topic = g.intent ? g.intent.description.replace(/^探索方向[:：]\s*/, '') : `${ctext.split(',')[0].split('×')[0]}集合`
    // Prioritize negative/finding/result snippets as concrete anchors, then others.
    const weighted = [...g.facts].sort((a, b) => {
      const w = c => (c === 'negative' ? 0 : c === 'finding' ? 1 : c === 'result' ? 2 : 3)
      return w(board.meta?.factMeta?.[a.id]?.category) - w(board.meta?.factMeta?.[b.id]?.category)
    })
    const anchors = weighted.slice(0, 2).map(f => `${f.id} ${short(f.description, 64)}`).join('；')
    groupLines.push(`- ${range}（${ctext}）｜${short(topic, 40)}${anchors ? `：${anchors}` : ''}`)
  }
  if (ordered.length > maxGroups) {
    const rest = ordered.slice(maxGroups).flatMap(g => g.facts)
    groupLines.push(`- 更早折叠 ${rest.length} 条：${rest[0]?.id}–${rest[rest.length - 1]?.id}（observe 可查看全部）`)
  }
  // Budget inside the history section only; compact more aggressively before dropping group identity.
  for (const line of groupLines) {
    const candidate = [...lines, line].join('\n')
    if (candidate.length > maxChars) break
    lines.push(line)
  }
  if (lines.length === 1) {
    const fallback = `- 已折叠 ${hidden[0].id}–${hidden[hidden.length - 1].id} 共 ${hidden.length} 条（observe 查看）`
    if ([lines[0], fallback].join('\n').length <= maxChars) lines.push(fallback)
    else return { text: '', hiddenCount: hidden.length, hiddenIds: [...hiddenIds] }
  }
  return { text: lines.join('\n'), hiddenCount: hidden.length, hiddenIds: [...hiddenIds] }
}

function y(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  return JSON.stringify(String(value))
}

export function toYamlGraph(board) {
  const factDesc = id => board.facts.find(f => f.id === id)?.description || ''
  const lines = [
    'project:',
    `  title: ${y(board.project.title)}`,
    `  origin: ${y(factDesc('origin'))}`,
    `  goal: ${y(factDesc('goal'))}`,
    `  bootstrap_enabled: ${y(board.project.bootstrap_enabled)}`,
    `  status: ${y(board.project.status)}`,
  ]
  if (board.hints.length) {
    lines.push('hints:')
    for (const h of board.hints) {
      lines.push(`  - id: ${y(h.id)}`, `    content: ${y(h.content)}`, `    creator: ${y(h.creator)}`, `    created_at: ${y(h.created_at)}`)
    }
  }
  lines.push('facts:')
  for (const f of board.facts) lines.push(`  - id: ${y(f.id)}`, `    description: ${y(f.description)}`)
  if (board.intents.length) {
    lines.push('intents:')
    for (const i of board.intents) {
      const category = board.meta?.intentMeta?.[i.id]?.category
      lines.push(
        `  - id: ${y(i.id)}`,
        `    from: [${i.from.map(y).join(', ')}]`,
        `    to: ${y(i.to)}`,
        `    description: ${y(i.description)}`,
        `    creator: ${y(i.creator)}`,
        `    worker: ${y(i.worker)}`,
        `    created_at: ${y(i.created_at)}`,
        `    concluded_at: ${y(i.concluded_at)}`,
      )
      if (category) lines.push(`    category: ${y(category)}`)
    }
  }
  return `${lines.join('\n')}\n`
}

function memberLabel(board, workerId) {
  if (!workerId) return ''
  return board.meta?.members?.[workerId]?.label || workerId.slice(0, 14)
}

export function toTimeline(board) {
  const events = []
  let order = 0
  events.push({ t: board.project.created_at, order: order++, text: `[${board.project.created_at}] PROJECT CREATED (${board.project.id})\n  origin: ${board.facts[0]?.description}\n  goal: ${board.facts[1]?.description}` })
  for (const h of board.hints) {
    events.push({ t: h.created_at, order: order++, text: `[${h.created_at}] HINT ${h.id} by ${h.creator}\n  ${h.content}` })
  }
  for (const i of board.intents) {
    events.push({ t: i.created_at, order: order++, text: `[${i.created_at}] INTENT DECLARED ${i.id} by ${i.creator}\n  from: ${i.from.join(', ')}\n  ${i.description}` })
    if (!i.concluded_at || !i.to) continue
    if (i.to === 'goal') {
      events.push({ t: i.concluded_at, order: order++, text: `[${i.concluded_at}] PROJECT COMPLETED by ${memberLabel(board, i.worker) || i.worker}\n  via: ${i.id} from ${i.from.join(', ')}\n  ${i.description}` })
    } else {
      const fact = board.facts.find(f => f.id === i.to)
      const sources = (board.meta?.sources?.[i.to] || []).slice(-3)
      const srcText = sources.map(s => s.tool ? `    evidence: ${s.tool} (${s.callId || s.kind}) by ${s.agentLabel || s.agentId || 'unknown'}` : '').filter(Boolean).join('\n')
      events.push({
        t: i.concluded_at,
        order: order++,
        text: `[${i.concluded_at}] INTENT CONCLUDED ${i.id} by ${memberLabel(board, i.worker) || i.worker}\n  from: ${i.from.join(', ')}\n  produced: ${i.to}\n  ${fact?.description || ''}${srcText ? `\n${srcText}` : ''}`,
      })
    }
  }
  events.sort((a, b) => String(a.t).localeCompare(String(b.t)) || a.order - b.order)
  return `${events.map(e => e.text).join('\n\n')}\n`
}

function categoryBadge(board, fid) {
  const cat = board.meta?.factMeta?.[fid]?.category || 'fact'
  return { fact: '事实', finding: '线索/发现', result: '结果', negative: '负结果', feedback: '反馈事实' }[cat] || cat
}

function sourceSummary(board, fid) {
  const sources = mergedFactSources(board, fid)
  if (!sources.length) return ''
  const s = sources[sources.length - 1]
  const label = s.tool ? `${s.tool}${s.callId ? `#${String(s.callId).slice(0, 10)}` : ''}` : (s.kind || 'manual')
  const who = s.agentLabel || memberLabel(board, s.agentId) || s.agentId
  return ` <来源: ${label}${who ? ` by ${who}` : ''}${sources.length > 1 ? `，共${sources.length}条证据` : ''}>`
}

export function toMarkdown(board, options = {}) {
  const dir = options.dir || ''
  const actorId = options.actorId || ''
  const maxFacts = options.maxFacts ?? 40
  const maxIntents = options.maxIntents ?? 40
  const showConcluded = options.includeConcluded ?? true
  const facts = board.facts.filter(f => f.id !== 'origin' && f.id !== 'goal')
  const shownFacts = facts.slice(-maxFacts)
  const openIntents = board.intents.filter(i => isOpenIntent(i))
  const working = openIntents.filter(i => i.worker)
  const unclaimed = openIntents.filter(i => !i.worker)
  const concluded = board.intents.filter(i => !isOpenIntent(i) && i.to !== 'goal')
  const lines = [
    `# Cairn 共享黑板：${board.project.title}`,
    '',
    `- **Project**: \`${board.project.id}\` · 状态 **${board.project.status}** · 根会话 \`${board.meta?.rootSessionId || ''}\` · 修订 #${board.meta?.revision || 1}`,
    `- **actor**: \`${actorId || 'unknown'}\`${actorId ? ` (${memberLabel(board, actorId)})` : ''}${board.project.reason ? ` · Reason 租约: ${memberLabel(board, board.project.reason.worker)}` : ''}`,
    `- **统计**: Facts ${board.facts.length}（origin/goal + ${facts.length}） · 未认领待办 ${unclaimed.length} · 进行中 ${working.length} · Hints ${board.hints.length}`,
    dir ? `- **黑板文件**: board.json \`${path.join(dir, 'board.json')}\` · graph.yaml \`${path.join(dir, 'graph.yaml')}\` · timeline.md \`${path.join(dir, 'timeline.md')}\` · HTML \`${path.join(dir, 'board.html')}\`` : '',
    '',
    `## Origin → Goal`,
    '',
    `- **origin**: ${board.facts[0]?.description}`,
    `- **goal**: ${board.facts[1]?.description}`,
    '',
    `## Hints（人类判断 / 即时提示，${board.hints.length}）`,
    ...(board.hints.length ? board.hints.slice(-20).map(h => `- \`${h.id}\` [${h.creator}] ${h.content}`) : ['- （暂无）']),
    '',
    `## Facts（已确认事实 / 发现 / 结果，显示 ${shownFacts.length}/${facts.length}）`,
    ...(shownFacts.length ? shownFacts.map(f => `- \`${f.id}\` **[${categoryBadge(board, f.id)}]** ${f.description}${sourceSummary(board, f.id)}`) : ['- （尚无新增 Fact；工具验证与子代理结论会自动写入，也可 conclude 当前 Intent）']),
    '',
    `## Open Intents（待办 / 线索 / 进行中，共 ${openIntents.length}）`,
  ].filter(line => line !== '' || true)
  // Keep intentional blank lines, remove the empty string placeholder filter above's effect cleanly.
  const cleanLines = lines.filter(l => l !== undefined)

  const intentLine = (i) => {
    const cat = board.meta?.intentMeta?.[i.id]?.category === 'lead' ? '线索' : '待办'
    const state = i.worker ? (i.worker === actorId ? `你认领中 worker=${i.worker}` : `进行中 worker=${i.worker} (${memberLabel(board, i.worker)})`) : '未认领'
    return `- \`${i.id}\` **[${cat}·${state}]** from=[${i.from.join(', ')}] ${i.description}（by ${memberLabel(board, i.creator) || i.creator}）`
  }
  cleanLines.push(...(unclaimed.length ? unclaimed.slice(0, maxIntents).map(intentLine) : ['- （无未认领待办）']))
  if (working.length) {
    cleanLines.push('', `### 进行中（${working.length}）`, ...working.slice(0, maxIntents).map(intentLine))
  }
  if (showConcluded) {
    cleanLines.push('', `### 最近已收敛 Intent（${concluded.length}）`)
    for (const i of concluded.slice(-8)) {
      cleanLines.push(`- \`${i.id}\` from=[${i.from.join(', ')}] → \`${i.to}\`：${i.description}`)
    }
  }
  const obsList = recentUnconcludedObservations(board, { maxItems: 8 })
  cleanLines.push('', `## 最近工具观察（Observation 证据层，${(board.meta?.observations || []).length} 条；未收口前不重复建 Fact 卡）`)
  cleanLines.push(...(obsList.length ? obsList.map(o => `- \`${o.id}\` [${o.tool}${o.agentLabel ? ` by ${o.agentLabel}` : ''}] ${o.description}`) : ['- （暂无待观察工具结果）']))
  const digest = buildHistoryDigest(board, { shownFactIds: shownFacts.map(f => f.id) })
  if (digest.text) cleanLines.push('', digest.text)
  return cleanLines.join('\n')
}

export function toContextText(board, actor, config = {}) {
  const actorId = actor?.workerKey || actor?.worker || actor?.sessionId || ''
  const label = actor?.label || memberLabel(board, actor?.sessionId || actorId) || 'agent'
  const facts = board.facts.filter(f => f.id !== 'origin' && f.id !== 'goal')
  const maxFacts = config.contextMaxFacts ?? 16
  const maxIntents = config.contextMaxIntents ?? 14
  const maxHints = config.contextMaxHints ?? 8
  const maxObs = config.contextObservationMax ?? 6
  const historyBudget = config.contextHistoryDigest === false ? 0 : (config.contextHistoryMaxChars ?? 1400)
  const totalBudget = config.contextMaxChars ?? 6800
  const open = board.intents.filter(i => isOpenIntent(i))
  const mine = open.filter(i => i.worker === actorId)
  const unclaimed = open.filter(i => !i.worker)
  const others = open.filter(i => i.worker && i.worker !== actorId)
  const clipOneLine = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim()
    return t.length > n ? `${t.slice(0, n - 1)}…` : t
  }
  const header = [
    `[Cairn 共享黑板] project=${board.project.id} status=${board.project.status} rev=${board.meta?.revision || 1} | 你的黑板 worker="${actorId}" (${label})，根会话=${board.meta?.rootSessionId || ''}。本图由主代理和全部子代理实时共享。`,
    `origin: ${clipOneLine(board.facts[0]?.description, 420)}`,
    `goal: ${clipOneLine(board.facts[1]?.description, 1400)}`,
    `统计: facts=${board.facts.length} obs=${(board.meta?.observations || []).length} openIntents=${open.length}(未认领${unclaimed.length}/你认领${mine.length}/他人认领${others.length}) hints=${board.hints.length}${board.project.reason ? ` reasonWorker=${memberLabel(board, board.project.reason.worker)}` : ''}`,
  ]
  const hintsBlock = (() => {
    const hints = board.hints.slice(-maxHints)
    return hints.length ? ['Hints（最新判断，须吸收）:', ...hints.map(h => `- ${h.id} [${h.creator}] ${clipOneLine(h.content, 240)}`)] : []
  })()
  const intentsBlock = (() => {
    const out = [`Open Intents（待办/线索；未认领 ${unclaimed.length}）:`]
    if (!open.length) out.push('- （当前无 open Intent）')
    const orderedOpen = [...mine, ...unclaimed, ...others]
    for (const i of orderedOpen.slice(0, maxIntents)) {
      const cat = board.meta?.intentMeta?.[i.id]?.category === 'lead' ? '线索' : '待办'
      const state = i.worker === actorId && i.worker ? '你认领中' : i.worker ? `他人:${memberLabel(board, i.worker)}` : '未认领'
      out.push(`- ${i.id} [${cat}·${state}] from=[${i.from.join(', ')}] ${clipOneLine(i.description, 220)}`)
    }
    return out
  })()
  const factsBlock = (() => {
    const shown = facts.slice(-maxFacts)
    const out = [`Facts（精炼事实结论，最近 ${shown.length}/${facts.length}；工具过程证据见下方观察层）:`]
    if (!shown.length) out.push('- （暂无 f 系列 Fact；可用 cairn_board conclude 收口方向形成精炼结论）')
    for (const f of shown) {
      const cat = board.meta?.factMeta?.[f.id]?.category || 'fact'
      const src = mergedFactSources(board, f.id).slice(-1)[0]
      const via = src?.tool ? ` [via ${src.tool}${src.agentLabel ? ` by ${src.agentLabel}` : ''}]` : ''
      out.push(`- ${f.id} [${cat}] ${clipOneLine(f.description, 260)}${via}`)
    }
    return out
  })()
  const obsBlock = (() => {
    const items = recentUnconcludedObservations(board, { maxItems: maxObs })
    if (!items.length) return []
    const out = ['最近工具观察（Observation 证据层，供吸收；有定论后用 conclude 收口，勿手抄原文）:']
    for (const o of items) {
      out.push(`- ${o.id} [${o.tool}${o.agentLabel ? ` by ${o.agentLabel}` : ''}${o.relatedIntentIds.length ? ` for ${o.relatedIntentIds.slice(0, 3).join(',')}` : ''}] ${clipOneLine(o.description, 210)}`)
    }
    return out
  })()
  const pathBlock = (() => {
    const recentConcluded = board.intents.filter(i => !isOpenIntent(i) && i.to !== 'goal').slice(-3)
    if (!recentConcluded.length) return []
    const out = ['最近收敛路径（供复用，避免重走）:']
    for (const i of recentConcluded) out.push(`- ${i.id} [${i.from.join(',')}] -> ${i.to}: ${clipOneLine(board.facts.find(f => f.id === i.to)?.description || i.description, 180)}`)
    return out
  })()
  let advice
  if (board.project.status === 'completed') advice = '当前态势建议：Goal 已通过指向 goal 的完成 Intent 验证。不要再认领或提出探索；直接基于已引用 Fact 向用户交付最终结论。若用户指出新缺口，先 cairn_board action="reopen"。'
  else if (board.project.status === 'stopped') advice = '当前态势建议：项目处于 stopped 硬停止态，不要派发新探索，等待用户恢复。'
  else if (mine.length) advice = `当前态势建议：先推进你已认领的 ${mine.map(i => i.id).join(', ')}；工具过程输出在观察层实时共享，方向有定论后用 conclude 收口为精炼 Fact。`
  else if (unclaimed.length) advice = '当前态势建议：可 claim 一个未认领 Intent 并行探索，或在已有 Fact 已足够证明 goal 时 complete；也可先 reason_claim 做 Reason。'
  else advice = `当前态势建议：无未认领待办。做一次 Reason（先 reason_claim 防多代理重复规划），判断 complete 或 propose 至多 ${config.maxIntentsPerReason ?? 3} 个不重叠高价值 Intent；已有计划方向可直接 propose/执行。`
  const adviceBlock = [advice]

  // Core blocks (except final advice line) are non-negotiable; history digest consumes only its reserved slice,
  // and the final situation advice is always placed last for the model to read right before acting.
  const bodySections = [header, hintsBlock, intentsBlock, obsBlock, factsBlock, pathBlock].filter(s => s.length)
  const bodyText = bodySections.map(s => s.join('\n')).join('\n')
  const adviceText = adviceBlock.join('\n')
  let digestText = ''
  if (historyBudget > 0) {
    const room = Math.max(0, Math.min(historyBudget, totalBudget - bodyText.length - adviceText.length - 2))
    if (room >= 110) {
      digestText = buildHistoryDigest(board, { shownFactIds: facts.slice(-maxFacts).map(f => f.id), maxChars: room }).text
    }
  }
  return [bodyText, digestText, adviceText].filter(Boolean).join('\n')
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

function boardDisplayTitle(board) {
  const t = String(board.project.title || '').trim()
  if (t && t.length <= 34 && !/^(?:原话\s*[:：]\s*)?https?:\/\//i.test(t)) return t
  return String(board.project.id || 'board').replace(/^proj_/, '任务 ')
}

let cachedGraphAssets = null
function graphAssets() {
  if (cachedGraphAssets) return cachedGraphAssets
  const coreSrc = fs.readFileSync(new URL('./graph-core.cjs', import.meta.url), 'utf8')
  const inlineSrc = fs.readFileSync(new URL('./graph-inline.js', import.meta.url), 'utf8')
  if (inlineSrc.includes('</script') || coreSrc.includes('</script')) throw new Error('graph inline source must not contain </script')
  cachedGraphAssets = { coreSrc, inlineSrc }
  return cachedGraphAssets
}

export function graphPageStyles() {
  return `
:root{color-scheme:dark;--bg:#0a0a0a;--dot:rgba(113,113,122,.42);--panel:rgba(23,23,26,.94);--panel-solid:#17171a;--text:#f4f4f5;--muted:#a1a1aa;--faint:#71717a;--border:rgba(255,255,255,.1);--card:#171717;--accent:#3b82f6;--soft:rgba(59,130,246,.15)}
:root[data-theme="light"]{color-scheme:light;--bg:#f0f2f7;--dot:rgba(148,163,184,.55);--panel:rgba(255,255,255,.95);--panel-solid:#ffffff;--text:#27272a;--muted:#52525b;--faint:#a1a1aa;--border:rgba(15,23,42,.1);--card:#ffffff;--accent:#2563eb;--soft:rgba(37,99,235,.1)}
*{box-sizing:border-box}html,body{height:100%;margin:0;overflow:hidden}
body{background:var(--bg);color:var(--text);font:13px/1.45 system-ui,"Segoe UI","Microsoft YaHei",sans-serif}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer}
.app{height:100%;display:flex;flex-direction:column}
.topbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--border);background:var(--panel);z-index:20;min-height:50px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px;margin-right:4px;white-space:nowrap}
.status-pill{padding:2px 9px;border-radius:999px;font-size:11px;font-weight:600;background:var(--border)}
.status-pill[data-status="active"]{background:rgba(16,185,129,.16);color:#10b981}
.status-pill[data-status="completed"]{background:rgba(16,185,129,.22);color:#10b981}
.status-pill[data-status="stopped"]{background:rgba(239,68,68,.18);color:#ef4444}
.meta-line{font-size:11px;color:var(--muted);white-space:nowrap}
.sep{width:1px;height:22px;background:var(--border);margin:0 2px}
.seg{display:inline-flex;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--panel-solid)}
.seg button{border:0;background:transparent;padding:5px 10px;font-size:12px}
.seg button.active{background:var(--accent);color:#fff}
.btn,.sel,.search{border:1px solid var(--border);background:var(--panel-solid);border-radius:8px;padding:5px 10px;font-size:12px}
.btn:hover{background:var(--soft)}
.sel{max-width:250px}
.search{width:180px}
.chk{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);white-space:nowrap}
.live-wrap{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);margin-left:auto;white-space:nowrap}
.live-dot{width:8px;height:8px;border-radius:50%;background:#a1a1aa}
.live-dot.on{background:#10b981;box-shadow:0 0 0 3px rgba(16,185,129,.18)}
.live-dot.off{background:#f59e0b}
.stage-wrap{position:relative;flex:1;min-height:0;overflow:hidden}
#stage{position:absolute;inset:0;overflow:hidden;background-color:var(--bg);background-image:radial-gradient(circle,var(--dot) 1px,transparent 1.2px);cursor:grab;touch-action:none}
#stage:active{cursor:grabbing}
#world{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;will-change:transform}
#edgesSvg{position:absolute;left:0;top:0;width:2px;height:2px;overflow:visible;pointer-events:none}
#nodesLayer{position:absolute;left:0;top:0}
.gcard{position:absolute;width:244px;cursor:grab;pointer-events:auto;user-select:none;transform:translateZ(0)}
.gcard:active{cursor:grabbing}
.gcard-inner{background:var(--card);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 3px rgba(0,0,0,.22);transition:box-shadow .15s,border-color .15s;overflow:hidden}
.gcard:hover .gcard-inner{box-shadow:0 8px 24px rgba(0,0,0,.32)}
.gcard.is-selected .gcard-inner{border:2px solid #3b82f6;box-shadow:0 0 0 4px rgba(59,130,246,.22),0 10px 28px rgba(0,0,0,.3)}
.gcard.is-live .gcard-inner{border-color:rgba(59,130,246,.65)}
.gcard-head{display:flex;align-items:center;gap:7px;padding:10px 11px 4px}
.gicon{width:24px;height:24px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;color:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25)}
.gtitle{flex:1;font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gbody{padding:0 11px 8px;font-size:12.5px;line-height:1.4;color:var(--muted);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;min-height:34px}
.gfoot{display:flex;align-items:center;justify-content:space-between;padding:0 11px 9px;gap:6px}
.gbadge{font-size:10px;padding:1px 6px;border-radius:5px;background:var(--border);color:var(--muted);white-space:nowrap}
.gbadge.st-working,.gbadge.st-unclaimed{background:rgba(59,130,246,.16);color:#60a5fa}
.gbadge.st-concluded{background:rgba(16,185,129,.15);color:#34d399}
.gbadge.st-completed{background:rgba(16,185,129,.24);color:#10b981}
.gid{font:10.5px/1.2 ui-monospace,Consolas,monospace;color:var(--faint)}
.pulse-dot{width:8px;height:8px;border-radius:50%;background:#3b82f6;box-shadow:0 0 0 4px rgba(59,130,246,.2);animation:pulse 1.4s infinite}
@keyframes pulse{50%{box-shadow:0 0 0 7px rgba(59,130,246,0)}}
.evbadge{font-size:10px;color:#f59e0b;white-space:nowrap}
.edge-label{font-size:10.5px;font-weight:600;paint-order:stroke;stroke:var(--bg);stroke-width:3.5px;stroke-linejoin:round}
.edge-flow{animation:edgeFlow 1s linear infinite}
@keyframes edgeFlow{to{stroke-dashoffset:-24}}
.float-panel{position:absolute;background:var(--panel);border:1px solid var(--border);border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.25);backdrop-filter:blur(8px)}
.legend{top:12px;left:12px;padding:10px 11px;max-width:520px;z-index:10}
.lg-title{font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px;display:flex;justify-content:space-between;gap:12px}
.lg-grid{display:flex;flex-wrap:wrap;gap:4px 8px}
.lg-item{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;font-size:11px;padding:2px 4px;border-radius:6px;color:var(--text)}
.lg-item:hover{background:var(--soft)}
.lg-item.off{opacity:.32;text-decoration:line-through}
.lg-icon{width:16px;height:16px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;color:#fff;flex:none}
.lg-icon svg{width:10px;height:10px}
.lg-count{font-size:10px;color:var(--faint);font-variant-numeric:tabular-nums}
.lg-rels{display:flex;flex-wrap:wrap;gap:4px 12px;border-top:1px solid var(--border);margin-top:6px;padding-top:6px;font-size:10.5px;color:var(--muted)}
.lg-rel{display:inline-flex;align-items:center;gap:5px}
.lg-rel i{display:inline-block;width:15px;height:3px;border-radius:2px}
.lg-path{margin-top:6px;font-size:10px;color:var(--faint);max-width:480px;overflow-wrap:anywhere}
.controls{bottom:12px;left:12px;display:flex;flex-direction:column;padding:4px;gap:2px;z-index:10}
.controls button{width:32px;height:30px;border:0;border-radius:6px;background:transparent;font-size:15px;color:var(--text)}
.controls button:hover{background:var(--soft)}
.minimap{right:12px;bottom:12px;width:196px;height:136px;padding:0;overflow:hidden;z-index:10}
#minimapSvg{width:100%;height:100%;display:block;cursor:crosshair}
.empty{position:absolute;inset:0;display:none;align-items:center;justify-content:center;color:var(--muted);pointer-events:none;font-size:14px}
#drawer{position:absolute;top:0;right:0;bottom:0;width:370px;background:var(--panel-solid);border-left:1px solid var(--border);box-shadow:-10px 0 28px rgba(0,0,0,.2);z-index:30;display:none;flex-direction:column}
#drawer.open{display:flex}
.d-head{display:flex;align-items:center;gap:10px;padding:13px 14px;border-bottom:1px solid var(--border)}
.d-title{flex:1;min-width:0;display:flex;flex-direction:column}
.d-title b{font-size:14px}.d-title small{font:11px ui-monospace,Consolas,monospace;color:var(--muted)}
.icon-btn{border:0;background:transparent;font-size:15px;color:var(--muted);padding:4px 6px;border-radius:6px}
.icon-btn:hover{background:var(--soft)}
.d-body{flex:1;overflow-y:auto;padding:4px 14px 20px}
.d-sec{border-bottom:1px solid var(--border);padding:10px 0}
.d-sec:last-child{border-bottom:0}
.d-sec h4{margin:0 0 7px;font-size:12px;color:var(--muted)}
.kv{display:flex;justify-content:space-between;gap:12px;padding:3px 0;font-size:12px}.kv span{color:var(--muted);flex:none}.kv b,.kv code{font-weight:500;text-align:right;word-break:break-all}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px}
.full-text{margin:0;white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.55;user-select:text}
.src-card{border:1px solid var(--border);border-radius:8px;padding:7px 8px;margin-bottom:6px;font-size:11px}
.src-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.src-top span{color:var(--muted);margin-left:auto}
.src-args{color:var(--muted);margin-top:3px;overflow-wrap:anywhere}
.src-card pre,.json-pre{margin:5px 0 0;background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:7px;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:240px;overflow:auto;user-select:text}
.rel-list{display:flex;flex-direction:column;gap:5px}
.rel-item{display:flex;align-items:flex-start;gap:7px;text-align:left;border:1px solid var(--border);background:var(--bg);border-radius:8px;padding:6px 8px}
.rel-item:hover{border-color:#3b82f6}
.rel-txt{min-width:0;display:flex;flex-direction:column;gap:2px}.rel-txt b{font-weight:500;font-size:11.5px;overflow-wrap:anywhere}.rel-txt small{font-size:10px;color:var(--muted)}
.d-row{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
.mini-btn{border:1px solid var(--border);background:transparent;border-radius:6px;padding:2px 8px;font-size:11px}
.muted{color:var(--muted)}
@media(max-width:760px){.search{width:120px}.legend{max-width:calc(100% - 24px)}.minimap{width:140px;height:100px}#drawer{width:min(370px,100vw)}}
`
}

export function toHtml(board, boardDir = '', liveUrl = '') {
  const { coreSrc, inlineSrc } = graphAssets()
  const htmlBase = locationDefaultBase(boardDir, liveUrl)
  const payload = JSON.stringify({ board, rootId: board.meta?.rootSessionId || '', liveUrl, candidates: htmlBase }).replace(/</g, '\\u003c')
  const staticStatusNote = board.project.status === 'stopped'
    ? '项目已停止（status=stopped），仍可浏览、拖动与手动刷新'
    : board.project.status === 'completed'
      ? 'Goal 已完成（status=completed），仍可浏览拖动；若 reopen 将自动同步'
      : '活动状态：连接 DSH 后每 2.5s 自动同步新事实与连线'
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cairn 黑板图 · ${esc(boardDisplayTitle(board))}</title><link rel="icon" href="data:,">
<style>${graphPageStyles()}</style></head><body>
<div class="app">
  <div class="topbar">
    <div class="brand">Cairn 黑板图 <span id="statusPill" class="status-pill" data-status="${esc(board.project.status)}">${esc(board.project.status)}</span></div>
    <span id="projMeta" class="meta-line">${esc(board.project.id)}</span>
    <span class="sep"></span>
    <label class="meta-line">黑板</label><select id="boardSelect" class="sel"></select>
    <input id="searchInput" class="search" placeholder="搜索节点文字 / Fact id / worker…">
    <div class="seg"><button type="button" id="modeFacts" class="active" title="只显示事实节点，连线标注推导 Intent">只看 Fact</button><button type="button" id="modeCairn" title="同时显示 Fact 与蓝色 Intent 节点">Fact + Intent</button></div>
    <span id="cairnExtraOpts" style="display:none;align-items:center;gap:8px"><label class="chk"><input type="checkbox" id="hideConcludedChk">隐藏已收敛意图</label></span>
    <label class="chk"><input type="checkbox" id="showHintsChk" checked>Hints</label>
    <button type="button" id="btnAutoLayout" class="btn" title="清空手动拖动位置并重新分层排列">自动整理</button>
    <button type="button" id="btnFit" class="btn">适配视图</button>
    <button type="button" id="btnRefresh" class="btn">刷新</button>
    <button type="button" id="btnDeleteBoard" class="btn" style="color:#ef4444" title="删除当前这块黑板的文件（不影响聊天会话）">删除此黑板</button>
    <button type="button" id="themeBtn" class="btn">浅/深色</button>
    <div class="live-wrap"><a id="liveOnlineLink" href="${esc(liveUrl || 'http://127.0.0.1:17201/api/cairn-blackboard/graph')}" style="display:none;color:#3b82f6;text-decoration:none">点此打开在线实时图 ↗</a><span id="liveDot" class="live-dot off"></span><span id="statusText">${esc(staticStatusNote)}</span><span id="revLabel" class="meta-line">修订 #${esc(board.meta?.revision || 1)}</span></div>
  </div>
  <div class="stage-wrap">
    <div id="stage">
      <div id="world">
        <svg id="edgesSvg"><defs></defs></svg>
        <div id="nodesLayer"></div>
      </div>
    </div>
    <div class="float-panel legend">
      <div class="lg-title"><span>图例（点击筛选显隐 · 拖节点移动 · 滚轮缩放 · 拖空白平移）</span></div>
      <div id="legendBody"></div>
      <div class="lg-path">数据目录：${esc(boardDir || '')} ｜ board.json · graph.yaml · timeline.md · board.html</div>
    </div>
    <div class="float-panel controls">
      <button type="button" id="zoomIn" title="放大">+</button>
      <button type="button" id="zoomOut" title="缩小">−</button>
      <button type="button" id="fitBtn" title="全部适配到视图">⤢</button>
    </div>
    <div class="float-panel minimap"><svg id="minimapSvg" aria-label="缩略导航图"></svg></div>
    <div id="emptyState" class="empty">当前筛选条件下没有可显示的节点，可点图例或清空搜索恢复。</div>
    <aside id="drawer" aria-label="节点详情"></aside>
  </div>
</div>
<script id="cairn-payload" type="application/json">${payload}</script>
<script>var CairnGraphCore=(function(){var module={exports:{}};(function(module,exports){${coreSrc}\n})(module,module.exports);return module.exports;})();</script>
<script>${inlineSrc}</script>
</body></html>`
}

function locationDefaultBase(boardDir, liveUrl) {
  const list = ['http://127.0.0.1:17201/api/cairn-blackboard/graph', 'http://localhost:17201/api/cairn-blackboard/graph']
  if (liveUrl) list.unshift(liveUrl)
  return list
}
