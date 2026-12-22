import type { LogImage } from './types'

type Row = Record<string, unknown>
function object(item: unknown): item is Row {
  return !!item && typeof item === 'object' && !Array.isArray(item)
}
function scalar(value: unknown) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? String(value)
    : ''
}

const fields = ['text', 'content', 'message', 'msg', 'rawMessage']
const evidence = [
  'id',
  'messageId',
  'rawMsgId',
  'uuid',
  'uid',
  'IMUserId',
  'uniformId',
  'qq',
  'platformAccount',
  'userId',
  'timestamp',
  'time',
  'datetime',
  'createdAt',
  'date',
  'nickname',
  'senderName',
  'displayName'
]
export const hasSeaText = (text: string) => /[^\s\u200b-\u200f\u2060\ufeff]/u.test(text)

/** Select exactly one message container. A directory is also an array, never a log by itself. */
function messageRows(payload: unknown) {
  const queue = [payload]
  let rows: unknown[] | undefined
  while (queue.length) {
    const value = queue.pop()
    if (Array.isArray(value)) {
      if (value.length) {
        if (rows) throw new Error('日志正文来源不唯一')
        rows = value
      }
    } else if (object(value)) {
      for (const key of ['logs', 'messages', 'items', 'records', 'logList', 'data']) {
        if (typeof value[key] === 'object' && value[key]) queue.push(value[key])
      }
    }
  }
  if (!rows) throw new Error('响应中没有可识别的日志正文')
  return rows
}

function imageValue(item: unknown): LogImage | undefined {
  const row = object(item) ? item : undefined
  for (const ref of row ? [row.url, row.src, row.originUrl] : [item]) {
    if (typeof ref !== 'string') continue
    try {
      const url = new URL(ref)
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
        return { url: /\s/.test(ref) ? url.href : ref, alt: scalar(row?.alt) || undefined }
    } catch {
      // Another alias may carry the actual asset.
    }
  }
}
function readImages(row: Row) {
  const images: LogImage[] = []
  for (const field of ['images', 'imageList', 'attachments']) {
    const items = row[field]
    if (!Array.isArray(items)) continue
    for (const item of items) {
      const image = imageValue(item)
      if (image) images.push(image)
    }
  }
  if (!images.length && /^(image|attachment|file|photo)$/i.test(scalar(row.type))) {
    const image = imageValue(row)
    if (image) images.push(image)
  }
  return images
}

function systemText(row: Row) {
  if (
    !/^(?:system|event|notice|system_event|group_notice)$/i.test(
      scalar(row.type || row.messageType || row.msgType)
    )
  )
    return ''
  const event = object(row.event) ? row.event : undefined
  for (const detail of [
    row.detail,
    row.description,
    row.event,
    row.eventType,
    event?.text,
    event?.name,
    event?.type
  ]) {
    if (typeof detail === 'string' && hasSeaText(detail)) return detail
  }
  return ''
}

export class InvalidSeaRow extends Error {
  constructor(
    readonly line: number,
    firstLine?: number
  ) {
    super(
      firstLine
        ? '日志第 ' + line + ' 条与第 ' + firstLine + ' 条的消息 ID 重复，未替换已有正文。'
        : '日志第 ' + line + ' 条消息无法识别，未替换已有正文。'
    )
  }
}

/** A source ID identifies at most one row in this online response. rawMsgId can
 * be a constant transport placeholder. Neither an author nor a text hash is an ID. */
export function seaMessageIds(rows: readonly unknown[]): string[] {
  const seen = new Map<string, number>()
  const ids = rows.map((row, index) => {
    if (!object(row)) throw new InvalidSeaRow(index + 1)
    for (const key of ['id', 'messageId', 'uuid']) {
      const value = row[key]
      if (typeof value !== 'string' && !Number.isSafeInteger(value)) continue
      const id = String(value).trim()
      if (!id) continue
      const first = seen.get(id)
      if (first !== undefined) throw new InvalidSeaRow(index + 1, first)
      seen.set(id, index + 1)
      return id
    }
    return ''
  })
  // Reserve explicit IDs first, including a real source ID named "message-N".
  // Anonymous occurrences keep their usual ordinal unless that ID was taken.
  let spare = rows.length
  for (let i = 0; i < ids.length; i++) {
    if (ids[i]) continue
    let id = `message-${i + 1}`
    while (seen.has(id)) id = `message-${++spare}`
    ids[i] = id
  }
  return ids
}

/** Apply the admission contract only at the online boundary. Reading a legacy
 * normalized disk cache must not invalidate a previously saved body. */
export function readSeaResponseMessages<T>(
  payload: unknown,
  normalize: (source: Row, index: number, text: string, images: LogImage[], id: string) => T
): T[] {
  const rows = messageRows(payload)
  const ids = seaMessageIds(rows)
  return readSeaMessages(rows, (row, i, text, images) => normalize(row, i, text, images, ids[i]!))
}

function readSegments(row: Row, line: number) {
  const list = [row.segments, row.message, row.content, row.msg].find((v) => Array.isArray(v) && v.length)
  if (!Array.isArray(list)) return
  const content: string[] = []
  const images: LogImage[] = []
  for (const part of list) {
    if (!object(part)) throw new InvalidSeaRow(line)
    const type = scalar(part.type).toLowerCase()
    const data = object(part.data) ? part.data : part
    if ((type === 'text' || type === 'plain') && typeof data.text === 'string') content.push(data.text)
    else if (['image', 'photo', 'attachment', 'file'].includes(type)) {
      const image = imageValue(data)
      if (!image) throw new InvalidSeaRow(line)
      images.push(image)
    } else throw new InvalidSeaRow(line)
  }
  return { text: content.join(''), images }
}

/** Validate before synthesizing message ids, names and display fields. No filtering of malformed rows. */
export function readSeaMessages<T>(
  payload: unknown,
  normalize: (source: Row, index: number, text: string, images: LogImage[]) => T
): T[] {
  const rows = messageRows(payload)
  let valid = false
  const result = rows.map((value, index) => {
    if (!object(value)) throw new InvalidSeaRow(index + 1)
    let text: string | undefined
    for (const key of fields) {
      const part = value[key]
      if (typeof part !== 'string' && !(typeof part === 'number' && Number.isFinite(part))) continue
      text = String(part)
      if (hasSeaText(text)) break
    }
    const images = readImages(value)
    // A full text fallback can coexist with a platform-specific list of message components.
    if (!hasSeaText(text ?? '') && images.length === 0) {
      const segments = readSegments(value, index + 1)
      if (segments) {
        text = segments.text
        for (const image of segments.images) images.push(image)
      }
    }
    if (!hasSeaText(text ?? '')) text = systemText(value) || text
    if (hasSeaText(text ?? '') || images.length) valid = true
    else if (text === undefined || !evidence.some((k) => scalar(value[k]).trim()))
      throw new InvalidSeaRow(index + 1)
    return normalize(value, index, text ?? '', images)
  })
  if (!valid) throw new Error('响应中没有可识别的日志正文')
  return result
}
