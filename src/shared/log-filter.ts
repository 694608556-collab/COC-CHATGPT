import type { FilterPreset, NormalizedLog, LogMessage, SessionRecord } from './types'
import { accountOf, deletedAccount, isDeleted, memberKey, object, revisionOf } from './logbook-identity'
import { isInvisible } from './logbook-manual'

export interface RenderedLogMessage {
  id: string
  header: string
  text: string
  images: Array<{ url: string; alt?: string }>
}

/** Format exact local calendar fields while reusing a Date and identical displayed minutes.
 * @returns Timestamp formatter; invalid dates retain the complete original string.
 */
function createTimeFormatter() {
  const date = new Date(0)
  let oldHour = NaN,
    oldMinute = NaN,
    oldYear = NaN,
    oldMonth = NaN,
    oldDay = NaN,
    oldHidden: boolean | undefined,
    formatted = ''
  return (timestamp: string | undefined, hideYearMonthDay: boolean): string => {
    if (!timestamp) return ''
    // QQ copies may lack a year or date. Never invent a time zone or current year.
    const manual = /^(?:(?:(?:\d{4}[./-])?\d{1,2}[./-]\d{1,2})[ \t]+)?(\d{1,2}:\d\d(?::\d\d)?)$/.exec(
      timestamp
    )
    if (manual) return hideYearMonthDay ? manual[1]! : timestamp
    date.setTime(Date.parse(timestamp))
    if (Number.isNaN(date.valueOf())) return timestamp
    const hour = date.getHours(),
      minute = date.getMinutes()
    // Compare actual local calendar fields, rather than inferring them from
    // UTC minute buckets; historical time-zone offsets can include seconds.
    const year = hideYearMonthDay ? 0 : date.getFullYear(),
      month = hideYearMonthDay ? 0 : date.getMonth() + 1,
      day = hideYearMonthDay ? 0 : date.getDate()
    if (
      hour === oldHour &&
      minute === oldMinute &&
      year === oldYear &&
      month === oldMonth &&
      day === oldDay &&
      hideYearMonthDay === oldHidden
    )
      return formatted
    oldHour = hour
    oldMinute = minute
    oldYear = year
    oldMonth = month
    oldDay = day
    oldHidden = hideYearMonthDay
    const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    formatted = hideYearMonthDay
      ? time
      : `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${time}`
    return formatted
  }
}

const picture = /\[(?:图片|闪照|图片链接|图片已过期)\]|\[CQ:image(?:,[^\]\r\n]*)?\]/gi
const sticker =
  /\[(?:表情|动画表情|表情包|动态表情|贴纸)\]|\[CQ:(?:face|bface|sface|mface|sticker)(?:,[^\]\r\n]*)?\]/gi
// QQ pastes local image references as literal text. Only inspect the src attribute.
// Never interpret the tag as HTML, open the file or request a remote resource.
function localImageKind(tag: string): 'sticker' | 'picture' | undefined {
  // Skip quoted values of unrelated attributes (including alt text that mentions src).
  const attributes = /"[^"]*"|'[^']*'|\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi
  let match
  while ((match = attributes.exec(tag))) {
    const src = match[1] ?? match[2] ?? match[3]?.replace(/\/$/, '')
    if (src === undefined) continue
    const path = src
      .trim()
      .split(/[?#]/, 1)[0]!
      .replace(/\\|%5c|%2f/gi, '/')
      .replace(/\/{2,}/g, '/')
    if (!/^(?:file:\/|[a-z]:\/|\/)/i.test(path) || /\/\.\.?(?:\/|$)/.test(path)) return
    // QQNT uses separate directories for received, saved and store stickers.
    // A cache key can have no extension at all. A photo may share the same suffix.
    if (/\/(?:nt_data\/emoji|emoji\/(?:emoji-recv|personal[-_]emoji|marketface))\/.*[^/]$/i.test(path))
      return 'sticker'
    if (/\/nt_data\/pic\/.*[^/]$/i.test(path) || /\.(?:jpe?g|a?png|gif|webp|bmp|avif|heic)$/i.test(path))
      return 'picture'
  }
}

/** Filter a copy only. In particular, plain records keep their original line numbers for edits. */
export function filterMediaText(text: string, preset: FilterPreset): string {
  if (!preset.hideImages && !preset.hideStickers) return text
  const tags = /<img\s/i.test(text)
  if (!tags && !text.includes('[')) return text
  function filterLine(line: string) {
    if (tags)
      line = line.replace(/<img\s[^<>\r\n]*>/gi, (tag) => {
        const kind = localImageKind(tag)
        return (kind === 'sticker' && preset.hideStickers) || (kind === 'picture' && preset.hideImages)
          ? ''
          : tag
      })
    if (preset.hideImages) line = line.replace(picture, '')
    if (preset.hideStickers) line = line.replace(sticker, '')
    return line
  }
  if (!/[\r\n]/.test(text)) return filterLine(text)
  // Drop only lines vacated by hidden markers and their redundant separators.
  // Retain untouched paragraphs and the original CRLF/LF convention.
  const lines = text.split(/(\r\n?|\n)/)
  const kept: string[] = []
  let gap = false
  for (let i = 0; i < lines.length; i += 2) {
    const original = lines[i]!
    const filtered = filterLine(original)
    if (isInvisible(filtered)) {
      if (filtered !== original) {
        gap = true
        while (kept.length && isInvisible(kept[kept.length - 1]!)) kept.splice(-2)
      }
      if (gap) continue
    }
    gap = false
    kept.push(kept.length ? lines[i - 1]! : '', filtered)
  }
  return kept.join('')
}

// Resolve against the source, never the filtered preview. A plain row can contain
// both visible words and hidden tags; saving a new name must not erase those tags.
export function sourceMessageForEdit(record: SessionRecord, id: string) {
  if (record.rawContent) return record.rawContent.messages.find((message) => message.id === id)
  const match = /^manual-(\d+)$/.exec(id)
  if (!match || record.manualContent === undefined) return
  const text = record.manualContent.split(/\r\n?|\n/)[Number(match[1])]
  if (text !== undefined) return { text, displayName: '' }
}

export function plainMessages(text: string, preset: FilterPreset): RenderedLogMessage[] {
  return text.split(/\r\n?|\n/).flatMap((line, index) => {
    const filtered = filterMediaText(line, preset)
    return filtered.trim() && (filtered === line || !isInvisible(filtered))
      ? [{ id: 'manual-' + index, header: '', text: filtered, images: [] }]
      : []
  })
}

const system =
  /^(?:\[系统消息\]|\[群通知\]|(?:你|[“"][^\n”"]+[”"])撤回了?一条消息\s*$|[^\r\n]+(?:加入了本群|退出了本群)\s*$)/u

function isDiceRole(m: LogMessage): boolean {
  const rev = revisionOf(m)
  return (rev?.session?.role ?? rev?.module?.role) === '骰子'
}

interface GroupTag {
  key: string
  name: string
  index: number
  time: number
}
const grouping = new WeakMap<RenderedLogMessage, GroupTag>()

function millis(time: string): number {
  const clock = /^(?:(\d{1,2})[./-](\d{1,2})\s+)?(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(time)
  if (clock)
    return (
      (((Number(clock[1] ?? 0) * 32 + Number(clock[2] ?? 0)) * 24 + Number(clock[3])) * 3600 +
        Number(clock[4]) * 60 +
        Number(clock[5] ?? 0)) *
      1000
    )
  return Date.parse(time.replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s/, '$1-$2-$3T'))
}

/** Group only currently visible adjacent articles on this page.
 * Editing, highlights and search anchors still use the original independent messages. */
export function groupMessages<T extends RenderedLogMessage>(messages: T[], preset: FilterPreset): T[][] {
  const groups: T[][] = []
  let previous: GroupTag | undefined
  for (const m of messages) {
    const item = preset.mergeConsecutive ? grouping.get(m) : undefined
    if (
      item &&
      previous &&
      item.index === previous.index + 1 &&
      item.key === previous.key &&
      item.name === previous.name &&
      item.time >= previous.time &&
      item.time - previous.time <= 60000
    ) {
      groups[groups.length - 1]!.push(m)
    } else groups.push([m])
    previous = item
  }
  return groups
}

/** All projections share the same text, header, and immutable source ordering. */
export function applyLogFilters(log: NormalizedLog, preset: FilterPreset): RenderedLogMessage[] {
  const project = createLogTextProjector(preset, log.parserVersion),
    result: RenderedLogMessage[] = []
  for (let i = 0; i < log.messages.length; i++) {
    const message = log.messages[i]!
    if (isDeleted(message)) continue
    const account =
      message.platformAccount ?? (!preset.hidePlatformAccount ? accountOf(message) || undefined : undefined)
    const projected = project(
      message.timestamp,
      message.displayName,
      account,
      message.text,
      message.isDiceCommand,
      message.isOffTopic,
      message.images.length > 0
    )
    if (!projected) continue
    const visible = {
      id: message.id,
      ...projected,
      images: preset.hideImages && message.images.length ? [] : message.images
    }
    if (
      preset.mergeConsecutive &&
      message.timestamp &&
      !message.isDiceCommand &&
      !message.images.length &&
      !isInvisible(message.text) &&
      !(object(message.raw) && message.raw.isDice === true) &&
      !system.test(message.text.trimStart()) &&
      !isDiceRole(message) &&
      !/\b[Dd]\d+\s*=/.test(message.text)
    ) {
      const key = memberKey(message)
      if (key)
        grouping.set(visible, { key, name: message.displayName, index: i, time: millis(message.timestamp) })
    }
    result.push(visible)
  }
  return result
}

/** Match native seven-field tuples. A v1 document with the original eight-option
 * preset requests the old all-or-nothing CQ rule. Version 1.1 presets also support
 * filtering media markers independently from the surrounding text in old documents. */
export function createLogTextProjector(preset: FilterPreset, parserVersion = 1) {
  const displayTime = createTimeFormatter()
  let previousTimestamp: string | undefined,
    previousTime = '',
    previousHideDate = preset.hideYearMonthDay
  return (
    timestamp: string | undefined,
    displayName: string,
    platformAccount: string | undefined,
    text: string,
    isDiceCommand: boolean,
    isOffTopic: boolean,
    hasImages: boolean
  ): Pick<RenderedLogMessage, 'header' | 'text'> | undefined => {
    if (
      platformAccount === deletedAccount ||
      (preset.hideDiceCommands && isDiceCommand) ||
      (preset.hideOffTopic && (isOffTopic || /^[\s\u3000]*[\uff08(]/.test(text))) ||
      (preset.hideSystem && system.test(text.trimStart())) ||
      (parserVersion < 2 &&
        preset.hideStickers === undefined &&
        preset.hideImages &&
        (hasImages || /\[CQ:[^\]]+\]/i.test(text)))
    )
      return
    const original = text
    text = filterMediaText(text, preset)
    const hideEmpty = preset.hideEmpty ?? parserVersion >= 2
    if (
      (hideEmpty || text !== original || (hasImages && preset.hideImages)) &&
      (!hasImages || preset.hideImages) &&
      isInvisible(text)
    )
      return
    if (!preset.hideTime) {
      if (timestamp !== previousTimestamp || preset.hideYearMonthDay !== previousHideDate) {
        previousTimestamp = timestamp
        previousHideDate = preset.hideYearMonthDay
        previousTime = displayTime(timestamp, previousHideDate)
      }
    }
    if (displayName === '未知发言者') displayName = '未署名'
    let header = !preset.hideTime && previousTime ? previousTime + ' ' + displayName : displayName
    if (!preset.hidePlatformAccount && platformAccount) header += ' (' + platformAccount + ')'
    return { header, text: preset.indentFirstLine ? `\u3000\u3000${text}` : text }
  }
}
