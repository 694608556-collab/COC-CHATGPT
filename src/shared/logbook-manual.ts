import type { LogMessage, NormalizedLog, SessionRecord } from './types'

export type ManualFormat = 'auto' | 'qq' | 'organized' | 'plain'
export interface ParsedManual {
  format: ManualFormat
  log?: NormalizedLog
  empty: number
  multiline: number
  warnings: string[]
}

/** Only use for visibility checks. Keep the original code points in every saved message. */
export function isInvisible(text: string): boolean {
  return !/[^\u034f\s\p{Cf}\p{Variation_Selector}]/u.test(text)
}

const clock = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?`
const monthDay = String.raw`(?:0?[1-9]|1[0-2])[./-](?:0?[1-9]|[12]\d|3[01])`
const stamp = '(?:(?:\\d{4}[./-])?' + monthDay + '[ \\t]+)?' + clock
const trailingStamp = new RegExp('[：: \\t](' + stamp + ')(?:[ \\t]*[：:][ \\t]?(.*))?$', 'u')
const leadingStamp = new RegExp('^(' + stamp + ')[ \\t]+(.+)$', 'u')
const namedAccount = /^(.*)[(（](\d{5,})[)）]$/u

interface Head {
  start: number
  body: number
  name: string
  account?: string
  timestamp?: string
  strong: boolean
}

function participant(label: string) {
  const name = label.trim()
  const match = namedAccount.exec(name)
  return match ? { name: match[1]!.trim(), account: match[2] } : { name }
}

/** Match a complete QQ header only. Colons, parentheses, and emoji can all be part of a nickname. */
function qqHead(line: string, start: number, next: number): Head | undefined {
  const value = line.trim()
  if (!/\d:\d/.test(value)) return
  const leading = leadingStamp.exec(value)
  if (leading) {
    const candidate = participant(leading[2]!)
    if (candidate.account) return { start, body: next, timestamp: leading[1], ...candidate, strong: true }
  }
  const end = trailingStamp.exec(value)
  if (!end) return
  const label = value.slice(0, end.index).trimEnd()
  const colon = /[：:]$/.test(label) || /[：:]/.test(value[end.index]!)
  const who = participant(/[：:]$/.test(label) ? label.slice(0, -1) : label)
  const time = end[1]!
  const dateIncluded = /\d\s+\d/.test(time)
  if (!who.name && !who.account) return
  // Don't split ordinary prose (e.g. 今晚见 18:45) into a new message.
  if (!dateIncluded && !who.account && !colon && end[2] === undefined) return
  const inline = end[2]
  const body = inline ? start + line.trimEnd().length - inline.length : next
  return { start, body, timestamp: time, ...who, strong: !!who.account || dateIncluded }
}

// Only explicit "已整理跑团日志" accepts standalone headers without timestamps.
// Name inference is an editable suggestion. Never silently reparse ordinary text as dialogue.
export function organizedNames(text: string, known: string[] = []) {
  const roster = new Set(known.map((n) => n.trim()).filter(Boolean))
  const lines = text.split(/\r\n?|\n/).map((s) => s.trim())
  const candidates = new Map<string, { count: number; likely: boolean }>()
  let first = true
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line) continue
    const atStart = first
    first = false
    const colon = /^([^:：\r\n]+)[：:](.*)$/u.exec(line)
    const name = colon ? colon[1]!.trim() : line
    const knownName = roster.has(name)
    if (
      !knownName &&
      (/^(?:https?|file|ftp|CQ|\d+)$/i.test(name) ||
        /[“”‘’"'。！？!?，,、；;：:【】[\]<>/\\]/u.test(name) ||
        !/[\p{L}]/u.test(name) ||
        name.length > (colon ? 32 : 12))
    )
      continue
    if (!name) continue
    const item = candidates.get(name) ?? { count: 0, likely: false }
    item.count++
    // Look through blank lines without removing any of them from the original record.
    let next = i + 1
    while (next < lines.length && !lines[next]) next++
    const before = !lines[i - 1] || /[。！？”…）]$/u.test(lines[i - 1]!)
    const plausible =
      next < lines.length &&
      !/^[^：:]+[：:]/u.test(lines[next]!) &&
      (atStart || (before && (next !== i + 1 || name.length <= 4)))
    item.likely ||= !!colon || knownName || plausible
    candidates.set(name, item)
  }
  return Array.from(candidates)
    .filter(([, item]) => item.likely || item.count > 1)
    .map(([name]) => name)
}

function heads(text: string, organized: boolean, names?: string[]) {
  const roster = new Set(
    organized ? (names ?? organizedNames(text)).map((n) => n.trim()).filter(Boolean) : []
  )
  const found: Head[] = []
  // The offsets refer to the untouched input, including CR, LF, CRLF, BOM, tabs and blank lines.
  const endings = /\r\n?|\n/g
  let start = 0
  while (start < text.length) {
    const delimiter = endings.exec(text)
    const line = text.slice(start, delimiter?.index ?? text.length)
    const next = delimiter ? endings.lastIndex : text.length
    if (organized) {
      const value = line.trim()
      const colon = /^([^：:\r\n]+)[：:][ \t]*(.*)$/u.exec(value)
      const name = roster.has(value) ? value : colon?.[1]?.trim()
      if (name && roster.has(name)) {
        const inline = value !== name && colon?.[2]
        const body = inline ? start + line.trimEnd().length - inline.length : next
        found.push({ start, body, ...participant(name), strong: false })
      }
    } else {
      const item = qqHead(line, start, next)
      if (item) found.push(item)
    }
    start = next
  }
  return found
}

/** Preview manual text, retaining every source byte in the caller's original manualContent.
 * Uncertain input stays plain until the user explicitly selects the format. */
export function parseManual(text: string, format: ManualFormat = 'auto', names?: string[]): ParsedManual {
  const plain: ParsedManual = { format: 'plain', empty: 0, multiline: 0, warnings: [] }
  if (format === 'plain') return plain
  const organized = format === 'organized'
  const marks = heads(text, organized, names)
  const first = marks[0]
  if (!first) {
    if (format !== 'auto')
      plain.warnings.push(
        organized
          ? '未识别到团员。请检查单独成行的团员名或「团员名：正文」，也可以手动补充名单。'
          : '没有识别到 QQ 发言时间和称呼，保留原文。'
      )
    return plain
  }
  const preface = text.slice(0, first.start)
  if (format === 'auto' && (preface.trim() || (!first.account && marks.length < 2))) {
    plain.warnings.push('发言格式不确定，暂按普通文本保留。可以选择 QQ 聊天记录后预览。')
    return plain
  }
  const warnings: string[] = []
  if (preface.trim()) {
    marks.unshift({ start: 0, body: 0, name: '', strong: false })
    warnings.push('首条发言之前的内容已单独保留。')
  } else first.start = 0
  if (!organized && marks.some((h) => h.timestamp && !h.strong))
    warnings.push('部分记录只有时间，原样保留，请核对发言分段。')
  const parsedFormat = organized ? 'organized' : 'qq'
  let empty = 0,
    multiline = 0
  const messages: LogMessage[] = marks.map((h, index) => {
    const end = marks[index + 1]?.start ?? text.length
    // Keep the blank gap after a standalone name in the lossless prefix, not in the visible bubble.
    const gap = organized ? (/^(?:[ \t]*(?:\r\n?|\n))+/u.exec(text.slice(h.body, end))?.[0].length ?? 0) : 0
    const before = text.slice(h.start, h.body + gap)
    const content = text.slice(h.body + gap, end)
    const separator = /(?:\r\n?|\n)(?:[ \t]*(?:\r\n?|\n))?$/u.exec(content)?.[0] ?? ''
    const body = content.slice(0, content.length - separator.length)
    if (isInvisible(body)) empty++
    else if (/[\r\n]/.test(body)) multiline++
    const displayName = isInvisible(h.name) ? '未署名' : h.name
    return {
      id: 'manual-' + index,
      order: index,
      displayName,
      ...(h.timestamp ? { timestamp: h.timestamp } : {}),
      ...(h.account ? { platformAccount: h.account } : {}),
      text: body,
      type: 'text',
      isDiceCommand: /^\s*[.!。]\S+/.test(body),
      isOffTopic: /^\s*[（(【[]?ooc[）)】\]]?/i.test(body),
      images: [],
      raw: { manualFormat: parsedFormat, before, separator }
    }
  })
  if (messages.some((m) => !m.platformAccount && m.displayName === '未署名'))
    warnings.push('有发言缺少称呼和账号，请逐条确认。')
  return { log: { parserVersion: 2, messages }, format: parsedFormat, empty, multiline, warnings }
}

/** Call with an explicitly accepted manual source. Never reinterpret a manually pasted online URL. */
export function prepareManual(
  record: SessionRecord,
  format: ManualFormat = 'auto',
  names?: string[]
): SessionRecord {
  if (record.sourceType !== 'manual' || record.manualContent === undefined) return record
  if (format === 'auto' && record.rawContent) return record
  const parsed = parseManual(record.manualContent, format, names)
  if (format !== 'auto' && format !== 'plain' && !parsed.log)
    throw new Error(parsed.warnings[0] ?? '无法识别正文，请检查格式。')
  return parsed.log || record.rawContent ? { ...record, rawContent: parsed.log } : record
}

/** Preserve plain-text reader line identifiers. Materialized only on an explicit local operation. */
export function structurePlain(record: SessionRecord): SessionRecord {
  if (record.rawContent || record.sourceType !== 'manual' || record.manualContent === undefined) return record
  const parts = record.manualContent.split(/(\r\n?|\n)/)
  const messages: LogMessage[] = []
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i]!
    messages.push({
      id: 'manual-' + i / 2,
      order: i / 2,
      displayName: '',
      text,
      type: 'text',
      isDiceCommand: false,
      isOffTopic: false,
      images: [],
      raw: { manualFormat: 'plain', separator: parts[i + 1] ?? '' }
    })
  }
  return { ...record, rawContent: { parserVersion: 2, messages } }
}
