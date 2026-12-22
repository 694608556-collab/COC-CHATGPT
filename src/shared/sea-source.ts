import { InvalidSeaRow } from './sea-message'
// The fragment is a read credential. Never exchange it between different providers.
export const SEA_LOG_HOST = 'log.weizaima.com'
export const SEA_API_HOST = 'dice-api.weizaima.com'
const DICE_LOG_HOST = 'log.dice.zone'
const DICE_API_HOST = 'log-api.dice.zone'

export interface ParsedSeaLogUrl {
  normalizedUrl: string
  key: string
  password?: string
}

export function parseSeaLogUrl(value: string): ParsedSeaLogUrl {
  if (!/^https?:\/\//i.test(value.trim()))
    throw new Error('请输入包含 http:// 或 https:// 的完整海豹日志网址')
  const url = new URL(value.trim())
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅支持 HTTP 或 HTTPS 链接')
  if (![SEA_LOG_HOST, DICE_LOG_HOST].includes(url.hostname))
    throw new Error('仅支持 log.weizaima.com 或 log.dice.zone 的日志链接')
  if (url.username || url.password || url.port) throw new Error('链接不能包含用户名、密码或自定义端口')
  const key = url.searchParams.get('key')?.trim()
  if (!key) throw new Error('链接缺少 key 参数')
  const password = decodeURIComponent(url.hash.slice(1)).trim() || undefined
  return { normalizedUrl: url.toString(), key, password }
}

export function buildSeaApiUrl(parsed: ParsedSeaLogUrl): string {
  const host = new URL(parsed.normalizedUrl).hostname
  if (host !== SEA_LOG_HOST && host !== DICE_LOG_HOST) throw new Error('不支持的日志来源')
  const url = new URL(
    host === DICE_LOG_HOST
      ? 'https://log-api.dice.zone/api/dice/load_data'
      : 'https://dice-api.weizaima.com/dice/api/load_data'
  )
  url.searchParams.set('key', parsed.key)
  if (parsed.password) url.searchParams.set('password', parsed.password)
  return url.toString()
}

/** Whenever a request exists, bind every redirect and final response to its original provider. */
export function isAllowedSeaRedirect(value: string, requested?: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
    const host = requested ? new URL(requested).hostname : url.hostname
    return [
      [SEA_LOG_HOST, SEA_API_HOST],
      [DICE_LOG_HOST, DICE_API_HOST]
    ].some((group) => group.includes(host) && group.includes(url.hostname))
  } catch {
    return false
  }
}

/** The hosted viewer also serves non-SealDice binary payloads. Do not treat those as corrupted links. */
export function checkSeaEncoding(payload: unknown): void {
  const source = payload as { client?: unknown; data?: unknown } | null
  if (typeof source?.data !== 'string') return
  if (source.client === 'Parquet' || source.client === 'DiceNext')
    throw new Error('UNSUPPORTED_LOG_' + source.client)
}

/** Never print the network error itself: it may include the log credentials. */
export function seaParseFailure(error: unknown): string {
  if (error instanceof InvalidSeaRow) return error.message
  if (error instanceof Error) {
    for (const client of ['Parquet', 'DiceNext'])
      if (error.message === 'UNSUPPORTED_LOG_' + client)
        return '暂不支持 ' + client + ' 格式。可手动补录，已有正文保留。'
  }
  return '无法识别日志内容，未替换已有正文。'
}

/** Compare log identity, independent of the viewer scheme, fragment or query order.
 * Every network request still uses only its own credential and its own provider. */
export function sameSeaLog(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false
  if (left === right) return true
  try {
    const a = parseSeaLogUrl(left),
      b = parseSeaLogUrl(right)
    return a.key === b.key && new URL(a.normalizedUrl).hostname === new URL(b.normalizedUrl).hostname
  } catch {
    return false
  }
}

/** Cache ownership follows the provider and exact decoded key. A credential
 * change affects the next request, never ownership of the last good body. */
export function sameRecordSource(
  a: { sourceType: string; link?: string },
  b: { sourceType: string; link?: string }
): boolean {
  return (
    a.sourceType === b.sourceType &&
    (a.link === b.link || (a.sourceType === 'online' && sameSeaLog(a.link, b.link)))
  )
}

/** Keep a harmless spelling-only edit stable even on older native stores.
 * Never restore a revoked or newly supplied credential from a cached URL. */
export function editedSeaLink(old: string, next: string): string {
  if (!sameSeaLog(old, next) || old === next) return next
  return parseSeaLogUrl(old).password === parseSeaLogUrl(next).password ? old : next
}
