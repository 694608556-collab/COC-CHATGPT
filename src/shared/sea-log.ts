import { readSeaResponseMessages } from './sea-message'
import { createHash } from 'node:crypto'
import type { LogMessage, NormalizedLog, RecordStatus } from './types'
export { applyLogFilters } from './log-filter'

export * from './sea-source'
export const SEA_PARSER_VERSION = 2

export interface ProbeResult {
  status: RecordStatus
  log?: NormalizedLog
  playDate?: string
  error?: string
}

function firstValue(source: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) if (source[name] !== undefined && source[name] !== null) return source[name]
  return undefined
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

export function normalizeSeaResponse(payload: unknown, sourceUrl?: string): NormalizedLog {
  const messages = readSeaResponseMessages<LogMessage>(payload, (source, index, text, images, id) => {
    const displayName =
      ['displayName', 'nickname', 'name', 'senderName', 'userName']
        .map((key) => asText(source[key]).trim())
        .find(Boolean) || '未署名'
    // Uniform IDs include the platform. Preserve other namespaces to avoid false QQ matches.
    const account = ['platformAccount', 'uniformId', 'IMUserId', 'userId', 'uid', 'qq']
      .map((key) => asText(source[key]).trim())
      .find((id) => id && id !== '0' && !id.includes('coc:deleted:'))
    const type = asText(firstValue(source, ['type', 'messageType', 'msgType'])) || 'text'
    const commandFlag =
      Boolean(firstValue(source, ['isDiceCommand', 'dice', 'isCommand'])) || /^\s*[.!。]\S+/.test(text)
    const offTopicFlag =
      Boolean(firstValue(source, ['isOffTopic', 'offTopic', 'isOoc'])) ||
      /^\s*[（(【[]?ooc[）)】\]]?/i.test(text)
    return {
      id,
      order: index,
      timestamp: normalizeTimestamp(
        firstValue(source, ['timestamp', 'time', 'createdAt', 'datetime', 'date'])
      ),
      displayName,
      platformAccount: account?.replace(/^QQ:(?=\d+$)/i, ''),
      text,
      type,
      isDiceCommand: commandFlag,
      isOffTopic: offTopicFlag,
      images,
      raw: Object.prototype.hasOwnProperty.call(source, '__logbook110') ? { seaOriginal: source } : source
    }
  })
  const json = JSON.stringify(payload)
  return {
    title:
      payload && typeof payload === 'object'
        ? asText(firstValue(payload as Record<string, unknown>, ['title', 'name', 'logName'])) || undefined
        : undefined,
    messages,
    sourceUrl,
    responseHash: createHash('sha256').update(json).digest('hex'),
    parserVersion: SEA_PARSER_VERSION
  }
}

function normalizeTimestamp(value: unknown): string | undefined {
  if (typeof value === 'number') {
    const date = new Date(value < 10_000_000_000 ? value * 1000 : value)
    return Number.isNaN(date.valueOf()) ? undefined : date.toISOString()
  }
  const text = asText(value).trim()
  if (!text) return undefined
  const normalized = text.replace(/年|\//g, '-').replace(/月/g, '-').replace(/日/g, ' ')
  const date = new Date(normalized)
  return Number.isNaN(date.valueOf()) ? text : date.toISOString()
}

export function parsePlayDate(log: NormalizedLog): string | undefined {
  const first = log.messages.find(
    (message) => message.timestamp || /\d{4}[-年/]\d{1,2}[-月/]\d{1,2}/.test(message.text)
  )
  if (!first) return undefined
  const candidate = first.timestamp || first.text
  const match = candidate.match(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})/)
  if (!match) return undefined
  const [, year, month, day] = match
  return `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`
}

export function parseDateFromText(text: string): string | undefined {
  const match = text.match(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})/)
  if (!match) return undefined
  const [, year, month, day] = match
  return `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`
}

export function classifyProbe(input: {
  httpStatus?: number
  timedOut?: boolean
  networkError?: boolean
  parsed?: boolean
}): RecordStatus {
  if (input.timedOut || input.networkError) return 'fetch_failed'
  if (input.httpStatus === 404 || input.httpStatus === 410) return 'invalid'
  if (input.httpStatus && (input.httpStatus >= 500 || [408, 425, 429].includes(input.httpStatus)))
    return 'fetch_failed'
  if (input.httpStatus && input.httpStatus >= 400) return 'invalid'
  return input.parsed ? 'valid' : 'invalid'
}
