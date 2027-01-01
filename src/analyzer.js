// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { cleanText, fingerprint } from './graph.js'

const DEFAULT_EXCLUDE = new Set([
  'context_compact', 'history_list', 'history_read', 'history_search', 'skill', 'list_mcp_resources', 'list_mcp_resource_templates',
  // Pure UI interaction receipts (clicked ref, screenshot metadata, scroll/typing acks) are not domain findings.
  'browser_click', 'browser_hover', 'browser_press', 'browser_type', 'browser_scroll', 'browser_snapshot', 'browser_find', 'browser_tabs', 'browser_screenshot',
  'browser_close', 'browser_wait',
])

const NOISE_TEXT = /^(?:\(no output\)|no output|ok|done|success|unchanged|already exists|null|undefined|\{\}|\[\]|running\.\.\.|still running.*)$/i
const HIGH_SIGNAL_RE = /(?:https?:\/\/|flag\{[^}]*\}|cve-\d{4}-\d+|\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b|password|passwd|secret|api[_ -]?key|access[_ -]?token|endpoint|openapi|swagger|graphql|status\s*[=:]\s*[245]\d\d|exit\s*(?:code)?\s*[=:]?\s*[1-9]|exception|traceback|failed|failure|denied|timeout|refused|error\b|\bPASS(?:ED)?\b|(?:自检|验证|测试)?通过|漏洞|鉴权|端点|凭据|报错|失败|异常|成功|已验证|已确认|下一步|线索)/i
const MUTATE_RE = /^(?:write|edit|apply_patch|str_replace_editor)$|(?:file|workspace).*?(?:write|edit|patch)|^(?:create|update|delete|move)_file/i
const SHELL_RE = /(?:^|_)(?:bash|pwsh|sh|shell)$|win_bash|run_command|exec_command/i
const READ_RE = /^(?:read|read_file|glob|grep|find|ls|dir|list_files)$/i
const DELEGATION_RE = /(?:subagent|agents_delegate|squads_run)/i

function stripAnsi(text) {
  return String(text ?? '').replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g, '')
}

function safeStringify(value, max = 12000) {
  if (value === undefined) return ''
  if (typeof value === 'string') return value.slice(0, max)
  const seen = new WeakSet()
  try {
    const text = JSON.stringify(value, (key, val) => {
      if (/password|passwd|secret|apikey|api_key|authorization|cookie|token/i.test(key) && typeof val === 'string') return '***'
      if (typeof val === 'string' && val.length > 800) return `${val.slice(0, 800)}…`
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]'
        seen.add(val)
      }
      return val
    })
    return String(text || '').slice(0, max)
  } catch {
    return String(value).slice(0, max)
  }
}

export function contentBlocksText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'file' && block.attachment?.name) parts.push(`[file: ${block.attachment.name}]`)
  }
  return parts.join('\n')
}

export function extractResultText(result) {
  if (!result || typeof result !== 'object') return String(result ?? '')
  const text = contentBlocksText(result.content)
  const errorMessage = result.isError && result.error?.message && !text.includes(result.error.message)
    ? `Error [${result.error.info?.code || result.error.name || 'TOOL_ERROR'}]: ${result.error.message}`
    : ''
  const structuredValueWanted = Boolean(
    result.value && typeof result.value === 'object'
      && (text.length < 40
        || /^Evaluated expression and read \d+ characters/.test(text)
        || typeof result.value.valueText === 'string'),
  )
  const valueText = structuredValueWanted ? safeStringify(result.value) : ''
  return stripAnsi([errorMessage, text, valueText].filter(Boolean).join('\n'))
}

export function summarizeArguments(args, max = 420) {
  if (!args || typeof args !== 'object') return cleanText(safeStringify(args), max)
  const preferred = ['path', 'file_path', 'filePath', 'url', 'query', 'command', 'pattern', 'action', 'target', 'description', 'title', 'intentId', 'from']
  const picked = {}
  for (const key of preferred) {
    if (args[key] !== undefined) picked[key] = typeof args[key] === 'string' ? cleanText(args[key], 260) : args[key]
  }
  const source = Object.keys(picked).length ? picked : args
  return cleanText(safeStringify(source, 1600), max)
}

export function extractSignals(text, args) {
  const urls = [...new Set([...(text.match(/https?:\/\/[^\s"'<>)\]，。；]+/g) || [])
    .map(u => u.replace(/[.,;:)]+$/g, ''))
    .filter(u => !/^https?:\/\/(?:www\.)?w3\.org\//i.test(u))])].slice(0, 6)
  const ips = [...new Set(text.match(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{2,5})?\b/g) || [])].slice(0, 6)
  const flags = [...new Set(text.match(/(?:flag|ctf)\{[^}\n]{1,120}\}/gi) || [])].slice(0, 4)
  const paths = []
  for (const key of ['path', 'file_path', 'filePath']) {
    if (typeof args?.[key] === 'string' && args[key].length < 240) paths.push(args[key])
  }
  for (const m of text.matchAll(/[A-Za-z]:\\[^\s"'<>|*?]{4,160}/g)) paths.push(m[0])
  return { urls, ips, flags, paths: [...new Set(paths)].slice(0, 6) }
}

const EXPLICIT_LEAD_RE = /^(?:next\s+steps?|todo|fixme|follow[- ]?up|下一步(?:线索)?|后续线索|待办(?:事项)?|建议验证|建议检查|需要进一步(?:验证|处理)?)\s*[:：\-—]\s*(.+)$/i

export function extractLeadLines(text, maxLeads = 2) {
  const leads = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^(?:[-*#]|\d+[.)])\s+/, '').trim()
    const match = EXPLICIT_LEAD_RE.exec(line)
    if (!match) continue
    const cleaned = match[1].trim()
    if (cleaned.length < 8 || /^[`'"\d\s.]+$/.test(cleaned)) continue
    leads.push(cleanText(cleaned, 240))
    if (leads.length >= maxLeads) break
  }
  return leads
}

export function isErrorLeadWorthy(text) {
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|timeout|timed out|network|HTTP\s*5\d\d|\b50[234]\b|\b40[13]\b|refused|denied|unreachable|连接失败|超时|不可达|拒绝连接/i.test(String(text || ''))
}

/** Guard used to prune only known false-positive auto-generated leads from earlier versions. */
export function looksLikeStoredLead(description) {
  const text = String(description || '').trim()
  if (text.length < 12 || text.length > 260) return false
  if (/^(?:ℹ|✔|✖|category\s*:|meta\b|\{|\}|\[|\])/i.test(text)) return false
  if (/\btodo\s+\d+\b/i.test(text)) return false
  return true
}

export function summarizeStructuredValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const parts = []
  if (value.url) parts.push(`地址 ${value.url}`)
  if (value.title) parts.push(`标题「${String(value.title).slice(0, 80)}」`)
  if (value.summary && value.summary !== value.title) parts.push(String(value.summary).slice(0, 120))
  if (typeof value.valueText === 'string' && value.valueText.length) parts.push(`结果: ${value.valueText.slice(0, 220)}`)
  for (const key of ['application', 'stage', 'status', 'statusCode', 'version', 'enabled', 'error', 'message', 'total', 'count']) {
    const v = value[key]
    if (v === undefined || v === null || typeof v === 'object') continue
    if (key === 'title' || key === 'status') continue
    parts.push(`${key}=${typeof v === 'string' ? v.slice(0, 100) : String(v)}`)
  }
  return parts.join('，')
}

export function selectSalientSummary(text, maxLength = 460) {
  const cleanedLines = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^\s{2,}/, '')
    if (!line || line === '```' || line.startsWith('```')) continue
    if (/^[A-Za-z0-9+/]{180,}={0,2}$/.test(line)) continue
    if (line.startsWith('{') && line.length > 160 && line.includes('"')) continue
    if (NOISE_TEXT.test(line) && text.trim().length < 80) continue
    const compact = line.replace(/\s+/g, ' ')
    if (compact.length > 500 && !HIGH_SIGNAL_RE.test(compact)) continue
    cleanedLines.push(compact.slice(0, 240))
  }
  if (!cleanedLines.length) return cleanText(text.replace(/\s+/g, ' '), maxLength)
  const salient = cleanedLines.filter(l => HIGH_SIGNAL_RE.test(l))
  const chosen = []
  for (const line of [...salient.slice(0, 4), ...cleanedLines.slice(0, 4)]) {
    if (!chosen.some(c => c === line || textSimilarityLoose(c, line))) chosen.push(line)
    if (chosen.length >= 5) break
  }
  return cleanText(chosen.join(' | '), maxLength)
}

function textSimilarityLoose(a, b) {
  return a.includes(b.slice(0, 24)) || b.includes(a.slice(0, 24))
}

export function classifyToolName(name) {
  if (/^cairn_/i.test(name)) return 'own'
  if (DEFAULT_EXCLUDE.has(name)) return 'excluded'
  if (MUTATE_RE.test(name)) return 'mutator'
  if (SHELL_RE.test(name)) return 'shell'
  if (READ_RE.test(name)) return 'read'
  if (DELEGATION_RE.test(name)) return 'delegation'
  return 'external'
}

/**
 * Pure classifier/summarizer for host tool outcomes. It never calls a model and never
 * mutates a board. Signal score and dedupe keep noisy observations out of the Fact graph.
 */
export function analyzeToolOutcome(exec, result, config = {}) {
  const name = String(exec?.name || 'unknown')
  const kind = classifyToolName(name)
  if (kind === 'own') return { action: 'skip', reason: 'own_tool', kind }
  if (kind === 'excluded' && !(Array.isArray(config.allowTools) && config.allowTools.includes(name))) {
    return { action: 'skip', reason: 'excluded_tool', kind }
  }
  if (kind === 'delegation') return { action: 'skip', reason: 'delegation_lifecycle_hook', kind }
  if (config.dataDir) {
    const argText = safeStringify(exec?.arguments, 2000)
    if (argText.includes(config.dataDir) || (name === 'read' && argText.includes('cairn-boards'))) {
      return { action: 'skip', reason: 'board_self_io', kind }
    }
  }
  const excludePatterns = Array.isArray(config.excludeTools) ? config.excludeTools : []
  if (excludePatterns.some(p => p && name.includes(p))) return { action: 'skip', reason: 'excluded_tool', kind }
  if (Array.isArray(config.includeOnlyTools) && config.includeOnlyTools.length > 0 && !config.includeOnlyTools.includes(name) && kind !== 'mutator') {
    return { action: 'skip', reason: 'include_only_filter', kind }
  }

  const text = extractResultText(result).trim()
  const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
  if (name === 'browser_evaluate' && /^Evaluated expression and read \d+ characters/.test(text) && (!result?.value || typeof result.value.valueText !== 'string' || !result.value.valueText.trim())) {
    return { action: 'skip', reason: 'receipt_only', kind }
  }
  const argsSummary = summarizeArguments(args)
  const isError = Boolean(result?.isError)
  const signals = extractSignals(text, args)
  const boilerplate = NOISE_TEXT.test(text.replace(/\s+/g, ' ').trim())

  if (!isError && boilerplate) {
    return { action: 'skip', reason: 'boilerplate', kind, textPreview: text.slice(0, 120) }
  }
  if (!isError && !text && kind !== 'mutator') {
    return { action: 'skip', reason: 'empty_result', kind }
  }

  let score = 0
  if (kind === 'mutator') score += isError ? 4 : 5
  else if (kind === 'shell' || kind === 'external') score += 2
  else if (kind === 'delegation') score += 2
  if (text.length >= 50) score += 1
  if (text.length >= 300) score += 1
  if (isError) score += 3
  if (HIGH_SIGNAL_RE.test(text)) score += 2
  if (/\bv\d+\.\d+(?:\.\d+)?\b/.test(text) && /通过|PASS|版本/i.test(text)) score += 1
  if (signals.urls.length || signals.flags.length || signals.ips.some(ip => ip.includes(':'))) score += 2
  if (kind === 'read' && !HIGH_SIGNAL_RE.test(text)) score = Math.min(score, 2)
  if (boilerplate && !isError) score = Math.min(score, 1)

  const minSignalScore = config.minSignalScore ?? 4
  const readMinSignalScore = config.readMinSignalScore ?? 6
  const threshold = kind === 'read' ? readMinSignalScore : minSignalScore
  const isLowSignal = score < threshold

  const structuredSummary = summarizeStructuredValue(result?.value)
  const looksRawJson = text.startsWith('{') || text.startsWith('[\n') || text.startsWith('{\n')
  const summary = looksRawJson && structuredSummary
    ? cleanText(structuredSummary, config.factMaxChars ?? 480)
    : selectSalientSummary(text, config.factMaxChars ?? 480)
  if (!summary || NOISE_TEXT.test(summary)) return { action: 'skip', reason: 'no_summary', kind }
  if (isLowSignal) {
    // Low-signal process output is still valuable Observation evidence, never an immediate Fact.
    return {
      action: config.toolFactMode === 'off' || config.autoToolFacts !== false ? 'observation' : 'skip',
      reason: 'low_signal',
      kind,
      score,
      threshold,
      description: cleanText(summary, config.factMaxChars ?? 480),
      category: isError ? 'negative' : kind === 'mutator' ? 'result' : 'fact',
      taskType: 'explore',
      leads: [],
      argsSummary: summarizeArguments(exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}),
      excerpt: text.slice(0, 1200),
      isError,
      signals,
      fingerprint: fingerprint(`${name}\n${cleanText(summary, config.factMaxChars ?? 480)}`),
    }
  }

  const signalBits = []
  if (signals.urls.length) signalBits.push(`URL ${signals.urls.slice(0, 2).join(', ')}`)
  if (signals.flags.length) signalBits.push(signals.flags.join(' '))
  if (signals.ips.filter(ip => ip.includes(':')).length) signalBits.push(`端口 ${signals.ips.filter(ip => ip.includes(':')).slice(0, 2).join(', ')}`)

  const targetLabel = argsSummary.slice(0, 140)
  const description = cleanText(summary, config.factMaxChars ?? 480)
  const stepDescription = cleanText(`${isError ? '异常验证' : '工具探索'} ${name}：${targetLabel || signalBits.join('；') || '外部结果观察'}`, 300)
  const category = isError ? 'negative' : kind === 'mutator' ? 'result' : signals.urls.length || signals.ips.length ? 'finding' : 'fact'

  const leads = []
  if (config.autoLeadIntents !== false) {
    for (const line of extractLeadLines(text, config.maxLeadsPerTool ?? 2)) {
      leads.push({ description: line, origin: 'explicit' })
    }
    if (isError && config.autoLeadOnError !== false && isErrorLeadWorthy(text)) {
      leads.push({ description: cleanText(`排查 ${name} 失败线索并尝试替代路径：${summary.slice(0, 170)}`, 260), origin: 'error' })
    }
  }

  const fingerprintText = `${name}\n${description}`
  return {
    action: 'fact',
    kind,
    category,
    // Low-value file-write receipts and plain reads default to Observation-only in selective mode.
    lowValueReceipt: (kind === 'mutator' && !isError) || kind === 'read',
    score,
    description,
    stepDescription,
    taskType: kind === 'delegation' ? 'reason' : 'explore',
    leads,
    fingerprint: fingerprint(fingerprintText),
    argsSummary,
    excerpt: text.slice(0, 1600),
    isError,
    signals,
  }
}

export function summarizeSubagentResult(blocks, fallbackText = '', maxLength = 850) {
  const text = contentBlocksText(blocks) || fallbackText || ''
  const cleaned = stripAnsi(text).trim()
  if (!cleaned) return ''
  // Prefer leading summary lines in their original order so numbered conclusions (1., 2. ...) stay coherent.
  const headLines = cleaned.split(/\r?\n/)
    .map(l => l.trim().replace(/^#{1,4}\s*/, ''))
    .filter(l => l.length >= 24 && !l.startsWith('```'))
    .slice(0, 3)
  const summary = selectSalientSummary(cleaned, Math.floor(maxLength * 0.45))
  const parts = [...headLines, summary].filter(Boolean)
  return cleanText(parts.join('\n'), maxLength)
}

export function isDelegationTool(name) {
  return DELEGATION_RE.test(name)
}
