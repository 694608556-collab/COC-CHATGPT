import type { Mark } from './journal'
import { isDeleted, object, originalName, revisionOf, sourceOf } from './logbook-identity'
import type { LogMessage, SessionRecord } from './types'

// Only the private mark key travels through the existing in-app navigation state.
// Resolve it again once the reader has the final (possibly deferred) source.
export const markFocus = '\u001fcoc:mark:1:'

/** Private archive metadata only. The visible excerpt is never replaced on a move or a relink. */
export type MarkAnchor = {
  sourceId: string
  stableId?: string
  text: string
  baseText?: string
  speaker: string
  before?: string
  after?: string
  repeated?: boolean
  revision?: string
  contextCount?: number
  rowCount?: number
}

type Row = {
  id: string
  text: string
  speaker: string
  stableId?: string
  baseText?: string
  deleted?: boolean
  before?: string
  after?: string
}
const normalized = (s: string) => s.replace(/\r\n?/g, '\n').trim()
const generated = /^(?:manual|message)-\d+$/

function stableId(message: LogMessage) {
  const raw = sourceOf(message)
  const rawId = object(raw) ? raw.rawMsgId : undefined
  if ((typeof rawId === 'string' && rawId) || Number.isSafeInteger(rawId)) return 'raw:' + rawId
  if (message.id && !generated.test(message.id)) return 'id:' + message.id
}

function sourceRows(record: SessionRecord): Row[] {
  if (!record.rawContent)
    return (record.manualContent ?? '').split(/\r\n?|\n/).map((text, index) => ({
      id: 'manual-' + index,
      text,
      speaker: ''
    }))
  return record.rawContent.messages.map((message) => ({
    id: message.id,
    text: message.text,
    speaker: originalName(message),
    stableId: record.sourceType === 'online' ? stableId(message) : undefined,
    baseText: revisionOf(message)?.baseText,
    deleted: isDeleted(message)
  }))
}

/** One index per final source, never per mark or filtered page. Include tombstones when
 * detecting collisions so a deleted sentence cannot silently jump to an identical survivor. */
export function markLocator(record: SessionRecord) {
  const rows = sourceRows(record)
  const texts = new Map<string, Row[]>()
  const ids = new Map<string, Row | null>()
  const stable = new Map<string, Row | null>()
  let previous: Row | undefined
  for (const row of rows) {
    ids.set(row.id, ids.has(row.id) ? null : row)
    if (row.stableId) stable.set(row.stableId, stable.has(row.stableId) ? null : row)
    const key = normalized(row.text)
    for (const text of new Set([key, normalized(row.baseText ?? '')])) {
      if (!text) continue
      const bucket = texts.get(text)
      if (bucket) bucket.push(row)
      else texts.set(text, [row])
    }
    if (!key || row.deleted) continue
    if (previous) {
      previous.after = key
      row.before = normalized(previous.text)
    }
    previous = row
  }
  function bind(mark: Mark, id: string): Mark {
    const row = ids.get(id)
    if (!row || row.deleted || mark.recordId !== record.id || mark.moduleId !== record.moduleId)
      return { ...mark, messageId: '', pending: true }
    const matches = (texts.get(normalized(row.text)) ?? []).filter(
      (other) => !row.speaker || !other.speaker || row.speaker === other.speaker
    )
    const repeated = matches.length > 1
    const contextCount = repeated
      ? matches.filter(
          (other) => other.before === row.before && other.after === row.after && other.speaker === row.speaker
        ).length
      : 0
    const anchor: MarkAnchor = {
      sourceId: row.id,
      stableId: row.stableId && stable.get(row.stableId) === row ? row.stableId : undefined,
      text: row.text,
      baseText: row.baseText,
      speaker: row.speaker,
      before: row.before,
      after: row.after,
      repeated: repeated || undefined,
      revision: contextCount > 1 ? record.updatedAt : undefined,
      contextCount: contextCount > 1 ? contextCount : undefined,
      rowCount: contextCount > 1 ? rows.length : undefined
    }
    return { ...mark, messageId: row.id, pending: undefined, anchor }
  }
  function match(mark: Mark): Row | undefined {
    const a = mark.anchor
    const text = normalized(a?.text ?? mark.quote)
    const id = a?.sourceId || mark.messageId
    const origin = ids.get(id)
    // Only older online exports may have an abbreviated quote and no source metadata.
    const reliable = a?.stableId
      ? stable.get(a.stableId)
      : !a && !generated.test(id) && origin?.stableId
        ? origin
        : undefined
    const candidates = texts.get(text) ?? []
    const sameSpeaker = (row: Row) => !a?.speaker || !row.speaker || a.speaker === row.speaker
    const edited = (row: Row) =>
      row.baseText !== undefined && normalized(row.baseText) === normalized(a?.baseText ?? text)
    if (reliable !== undefined) {
      if (!reliable || !sameSpeaker(reliable)) return
      const value = normalized(reliable.text)
      const restored = a?.baseText !== undefined && value === normalized(a.baseText)
      return value === text || restored || edited(reliable) || (!a && text && value.includes(text))
        ? reliable
        : undefined
    }
    if (a?.stableId && record.sourceType === 'online' && stable.size) return
    if (!text) return
    let possible = candidates.filter(sameSpeaker)
    if (a?.baseText !== undefined) {
      const versions = texts.get(normalized(a.baseText)) ?? []
      possible = [...new Set([...possible, ...versions.filter(sameSpeaker)])]
    }
    if (possible.length === 1 && !a?.repeated) return possible[0]
    if (!a) return
    // A position is evidence only within the exact revision explicitly chosen by the
    // user. A new revision requires a unique pair of neighbours, never a nearest line.
    const context = possible.filter((row) => row.before === a.before && row.after === a.after)
    if (a.contextCount) {
      if (
        origin &&
        a.revision &&
        record.updatedAt === a.revision &&
        context.includes(origin) &&
        a.rowCount === rows.length &&
        a.contextCount === context.length
      )
        return origin
      return
    }
    if (context.length === 1 && (a.before !== undefined || a.after !== undefined)) return context[0]
  }
  function resolve(mark: Mark): Mark {
    if (!mark.anchor && !mark.messageId && !mark.pending && !mark.quote) return mark
    const row = record.id === mark.recordId && record.moduleId === mark.moduleId ? match(mark) : undefined
    if (!row || !row.id || row.deleted || ids.get(row.id) !== row)
      return { ...mark, messageId: '', pending: true }
    if (!mark.anchor) return bind(mark, row.id)
    return { ...mark, messageId: row.id, pending: undefined }
  }
  return { bind, resolve }
}

export function locateMarks(marks: Mark[], records: SessionRecord[]): Mark[] {
  const positions = new Map<string, number[]>()
  marks.forEach((mark, index) => {
    if (!mark.messageId && !mark.anchor && !mark.pending && !mark.quote) return
    const group = positions.get(mark.recordId)
    if (group) group.push(index)
    else positions.set(mark.recordId, [index])
  })
  const result = marks.slice()
  for (const row of records) {
    const indices = positions.get(row.id)
    if (!indices) continue
    // Do not keep every session's source index alive for a large transfer.
    const lookup = markLocator(row)
    for (const index of indices) result[index] = lookup.resolve(marks[index]!)
  }
  return result
}
