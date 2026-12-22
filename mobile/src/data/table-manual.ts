import { StreamSha256 } from './stream-sha256'
import type { SessionRecord } from '../../../src/shared/types'
import { hasLogEdits } from '../../../src/shared/logbook-identity'
import type { MobileSnapshot } from './types'
import { prepareManual } from '../../../src/shared/logbook-manual'

export type TableBaseline = MobileSnapshot & { protectedManual?: Array<[string, string | null]> }

/** The marker is only sent to the preview worker. The real write still
 * compares the actual old text and validates the revision in storage. */
export function manualDigest(text: string): string {
  const hash = new StreamSha256()
  const encoder = new TextEncoder()
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + 32768, text.length)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    hash.update(encoder.encode(text.slice(start, end)))
    start = end
  }
  return hash.digest()
}

export function manualConflict(name: string): never {
  throw new Error(
    '同名场次「' + name + '」有本地编辑或无法核对的整理稿。已保留原文，请先备份并在正文整理中核对。'
  )
}
export function verifyTableReplacement(previous: SessionRecord, text: string): void {
  if (previous.manualContent !== text && !replaceableManual(previous)) manualConflict(previous.name)
}

/** Only an unchanged parse that reconstructs the entire previous source may be replaced. */
export function replaceableManual(previous: SessionRecord): boolean {
  const parsed = previous.rawContent
  if (!parsed) return true
  if (
    !Array.isArray(parsed.messages) ||
    !parsed.messages.length ||
    parsed.parserVersion !== 2 ||
    hasLogEdits(previous) ||
    previous.manualContent === undefined
  )
    return false
  const source = previous.manualContent!
  let offset = 0
  for (const message of parsed.messages) {
    const raw = message.raw as Record<string, unknown> | undefined
    if (
      !raw ||
      !['qq', 'organized', 'plain'].includes(String(raw.manualFormat)) ||
      raw.__logbook110 !== undefined ||
      message.type === 'logbook-deleted'
    )
      return false
    if (
      message.displayName &&
      !['未署名', '未知发言者'].includes(message.displayName) &&
      !String(raw!.before ?? '').includes(message.displayName)
    )
      return false
    for (const part of [raw!.before ?? '', message.text, raw!.separator]) {
      if (typeof part !== 'string' || !source.startsWith(part, offset)) return false
      offset += (part as string).length
    }
  }
  return offset === source.length
}

/** The current source is authoritative only after storage has removed the
 * superseded parse. Never replace explicit local edits with a fresh guess. */
export function tableManualView(record: SessionRecord): SessionRecord {
  if (record.sourceType !== 'manual' || record.rawContent || !record.manualContent) return record
  return /\d:\d/.test(record.manualContent) ? prepareManual(record) : record
}

export function tableDateChanged(before: SessionRecord, after: SessionRecord): boolean {
  return (
    after.sourceType === 'manual' &&
    after.dateSource === 'manual' &&
    !!after.playDate &&
    (after.playDate !== before.playDate || before.dateSource !== 'manual')
  )
}
