import { applyLogFilters, plainMessages } from './log-filter'
import { isDeleted, object, revisionOf } from './logbook-identity'
import { DEFAULT_FILTER_PRESET, type FilterPreset, type LogMessage, type SessionRecord } from './types'

import { critical, rollsIn, createRollContext, parsedRolls, type ParsedRoll } from './dice-results'
import { speechLength } from './speech-length'
import { parseManual } from './logbook-manual'
export { critical, rollsIn } from './dice-results'

function activeRole(m: LogMessage, rev: ReturnType<typeof revisionOf>) {
  return rev?.session?.role || rev?.module?.role || (object(m.raw) && m.raw.isDice === true ? '骰子' : '')
}
export function roleOf(m: LogMessage) {
  return activeRole(m, revisionOf(m))
}
export function playDay(r: SessionRecord) {
  const day = r.playDate?.trim().match(/^(\d{4})[./年-]?(\d{1,2})[./月-]?(\d{1,2})(?:日|\b|T)/)
  if (!day) return ''
  const iso = day[1] + '-' + day[2]!.padStart(2, '0') + '-' + day[3]!.padStart(2, '0')
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? iso : ''
}
export type RollCounts = {
  total: number
  d100: number
  normalSuccess: number
  normalFailure: number
  // These two fields are the original critical counts.
  success: number
  failure: number
}
export type Stats = RollCounts & {
  messages: number
  unread: number
  unrecognized: number
  people: Map<string, number>
}
export function emptyCounts(): RollCounts {
  return { total: 0, d100: 0, normalSuccess: 0, normalFailure: 0, success: 0, failure: 0 }
}
export function emptyStats(): Stats {
  return { ...emptyCounts(), messages: 0, unread: 0, unrecognized: 0, people: new Map() }
}
export function addRoll(tally: RollCounts, roll: ParsedRoll) {
  tally.total++
  if (!roll.d100) return
  tally.d100++
  if (roll.grade === '大成功') tally.success++
  else if (roll.grade === '大失败') tally.failure++
  else if (roll.grade === '失败') tally.normalFailure++
  else if (roll.grade?.endsWith('成功')) tally.normalSuccess++
}

export const actorKey = (name: string) => name.normalize('NFKC').trim().toLowerCase()

interface RollObserver {
  member: (m: LogMessage, role: string) => void
  roll: (result: ParsedRoll) => void
  speech?: (name: string, words: number) => void
}

export function countRecord(report: Stats, r: SessionRecord, observer?: RollObserver) {
  if (!r.rawContent?.messages.length && !r.manualContent?.trim()) {
    report.unread++
    return
  }
  const manual = r.manualContent ?? ''
  const raw = r.rawContent?.messages.length
    ? r.rawContent.messages
    : r.sourceType === 'manual' && /\d:\d\d/.test(manual)
      ? parseManual(manual).log?.messages
      : undefined
  const rows = raw ?? plainMessages(manual, DEFAULT_FILTER_PRESET)
  const bots = new Set<string>()
  // A 1,000-line session normally has only a few different speakers. Resolve
  // unchanged names once per session. Never reuse a previous alias or role edit.
  const known = new Map<string, string>()
  const botSpeakers = new Set<string>()
  // A dice account can be the messenger for a human's roll. Skip only its own rolls.
  if (raw)
    for (const m of raw) {
      if (isDeleted(m)) continue
      const rev = revisionOf(m)
      const role = activeRole(m, rev)
      if (!rev) {
        if (known.get(m.displayName) === role) continue
        known.set(m.displayName, role)
      }
      if (role === '骰子' && m.displayName) {
        bots.add(actorKey(m.displayName))
        const original = rev?.baseName
        if (original) bots.add(actorKey(original))
      }
      if (m.displayName) observer?.member(m, role)
    }
  if (bots.size) for (const name of known.keys()) if (bots.has(actorKey(name))) botSpeakers.add(name)
  const inspect = createRollContext()
  for (const m of rows) {
    if ('type' in m && isDeleted(m)) continue
    const info = 'type' in m ? inspect(m.text, m.isDiceCommand, m.displayName, m) : inspect(m.text)
    if (info.hidden || info.command) continue
    if (!m.text.trim()) continue
    report.messages++
    const values = parsedRolls(m.text, info)
    if (
      'type' in m &&
      m.displayName &&
      !values.length &&
      !(
        bots.size &&
        (known.has(m.displayName) ? botSpeakers.has(m.displayName) : bots.has(actorKey(m.displayName)))
      )
    )
      report.people.set(m.displayName, (report.people.get(m.displayName) ?? 0) + 1)
    if (observer?.speech && !values.length && !info.privateRoll && !info.metadata) {
      const msg = 'type' in m ? m : undefined
      const name = msg?.displayName || ''
      const role = msg ? roleOf(msg) : ''
      if (
        !msg?.isDiceCommand &&
        (!msg?.isOffTopic || /[（(]/.test(msg.text)) &&
        role !== '骰子' &&
        role !== '观众' &&
        name !== '骰子' &&
        !(bots.size && bots.has(actorKey(name))) &&
        !/^(?:system|notice|group_notice)$/i.test(msg?.type ?? '')
      ) {
        const words = speechLength(m.text)
        if (words) observer.speech(name, words)
      }
    }
    if (!values.length && /[dＤ]100/i.test(m.text)) report.unrecognized++
    for (const roll of values) {
      if (roll.actor && bots.has(actorKey(roll.actor))) continue
      addRoll(report, roll)
      if (roll.actor) observer?.roll(roll)
    }
  }
}
export interface SearchOptions {
  keyword: string
  name: string
  role: string
  start: string
  end: string
  only: string
  manual: boolean
  excludeDice: boolean
  visible: boolean
}
export interface Match {
  recordId: string
  messageId: string
  quote: string
  speaker: string
}
export function searchRecord(r: SessionRecord, q: SearchOptions, filters: FilterPreset): Match[] {
  const key = q.keyword.trim().toLocaleLowerCase(),
    member = q.name.trim().toLocaleLowerCase()
  const day = playDay(r)
  if (
    (q.manual && r.sourceType !== 'manual') ||
    (q.start && day < q.start) ||
    (q.end && (!day || day > q.end))
  )
    return []
  const preset = q.visible ? filters : { ...DEFAULT_FILTER_PRESET, hideTime: true, hidePlatformAccount: true }
  const rows = r.rawContent
    ? applyLogFilters(r.rawContent, preset)
    : plainMessages(r.manualContent ?? '', preset)
  const byId = new Map(r.rawContent?.messages.map((m) => [m.id, m]))
  const hits: Match[] = []
  for (const row of rows) {
    const raw = byId.get(row.id)
    const role = raw ? roleOf(raw) : ''
    const speaker = raw?.displayName ?? ''
    if (
      (q.role && role !== q.role) ||
      (q.excludeDice && role === '骰子') ||
      (member && !speaker.toLocaleLowerCase().includes(member))
    )
      continue
    if (q.only) {
      const values = rollsIn(row.text)
      if (!values.length || (q.only !== '检定' && !values.some((n) => critical(n) === q.only))) continue
    }
    const pos = row.text.toLocaleLowerCase().indexOf(key)
    if (pos < 0 && !speaker.toLocaleLowerCase().includes(key)) continue
    hits.push({
      recordId: r.id,
      messageId: row.id,
      speaker,
      quote: (pos > 32 ? '…' : '') + row.text.slice(Math.max(0, pos - 32), Math.max(0, pos) + key.length + 80)
    })
  }
  return hits
}
