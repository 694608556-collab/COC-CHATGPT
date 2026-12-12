import type { LogMessage, SessionRecord } from './types'
import { isInvisible } from './logbook-manual'

export interface Member {
  key: string
  name: string
  original: string
  account: string
  role: string
  count: number
  sessions: number
  examples: string[]
}
export interface Alias {
  name: string
  role: string
}
export const deletedAccount = '\u001fcoc:deleted:1'

/** Namespace only local changes. Unknown source fields survive round trips and are never
 * copied onto the message object (including on restore from an untrusted backup). */
export interface Revision {
  version: 1
  id: string
  baseName: string
  baseType: string
  baseAccount?: string
  baseText?: string
  baseDice?: boolean
  baseOoc?: boolean
  single?: string
  manualRole?: { moduleId: string; role: string }
  session?: Alias
  module?: Alias
  deleted?: boolean
  previous?: unknown
  enveloped?: boolean
}

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function alias(value: unknown): value is Alias {
  return object(value) && typeof value.name === 'string' && typeof value.role === 'string'
}

export function revisionOf(m: LogMessage): Revision | undefined {
  const x = object(m.raw) ? m.raw.__logbook110 : undefined
  if (
    !object(x) ||
    x.version !== 1 ||
    x.id !== m.id ||
    typeof x.baseName !== 'string' ||
    typeof x.baseType !== 'string' ||
    x.baseAccount === deletedAccount ||
    (x.deleted === true) !== (m.type === 'logbook-deleted' && m.platformAccount === deletedAccount)
  )
    return
  if ((x.module !== undefined && !alias(x.module)) || (x.session !== undefined && !alias(x.session))) return
  if ([x.single, x.baseAccount, x.baseText].some((v) => v !== undefined && typeof v !== 'string')) return
  if ([x.deleted, x.baseDice, x.baseOoc, x.enveloped].some((v) => v !== undefined && typeof v !== 'boolean'))
    return
  return x as unknown as Revision
}

export function sourceOf(m: LogMessage, rev = revisionOf(m)): unknown {
  if (!rev || !object(m.raw)) return m.raw
  if (rev.enveloped) return rev.previous
  const source = { ...m.raw }
  delete source.__logbook110
  return source
}

export function isDeleted(m: LogMessage): boolean {
  return (
    m.platformAccount === deletedAccount && m.type === 'logbook-deleted' && revisionOf(m)?.deleted === true
  )
}

export function deletedMessages(r: SessionRecord): LogMessage[] {
  return r.rawContent?.messages.filter(isDeleted) ?? []
}

function scalar(value: unknown): string {
  if (typeof value === 'string') return value
  return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
}
function qqId(value: unknown): string {
  return /^(?:QQ:)?([1-9]\d{4,})$/i.exec(scalar(value).trim())?.[1] ?? ''
}

/** Match only an unambiguous QQ account. A named non-QQ platform or contradictory
 * identity fields are never folded into a QQ alias. */
export function accountOf(m: LogMessage): string {
  const rev = revisionOf(m)
  const raw = rev?.enveloped ? rev.previous : m.raw
  const fields = object(raw) ? raw : {}
  // A number already rounded by JSON.parse is never reliable identity evidence.
  for (const field of ['uniformId', 'IMUserId', 'platformAccount', 'userId', 'uid', 'qq']) {
    const value = fields[field]
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return ''
  }
  const uniform = scalar(fields.uniformId).trim()
  const normalized = rev ? rev.baseAccount : m.platformAccount
  if (normalized?.includes(':') && !qqId(normalized)) return ''
  if (uniform && !qqId(uniform)) return ''
  const accounts = new Set([uniform, fields.IMUserId, fields.qq, normalized].map(qqId).filter(Boolean))
  return accounts.size === 1 ? [...accounts][0]! : ''
}

function fromSource(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) if (source[key] != null) return scalar(source[key])
  return undefined
}

/** Recover what was originally delivered for existing 1.0.x online edits. */
export function originalName(m: LogMessage): string {
  const rev = revisionOf(m)
  if (rev) return rev.baseName
  if (object(m.raw)) {
    const source = m.raw
    const keys = ['displayName', 'nickname', 'name', 'senderName', 'userName']
    for (const key of keys) {
      const label = scalar(source[key]).trim()
      if (!isInvisible(label)) return label
    }
    if (keys.some((key) => source[key] != null)) return '未署名'
  }
  return m.displayName === '未知发言者' ? '未署名' : m.displayName
}
export function baseText(m: LogMessage): string {
  const rev = revisionOf(m)
  if (rev) return rev.baseText ?? m.text
  return object(m.raw)
    ? (fromSource(m.raw, ['text', 'content', 'message', 'msg', 'rawMessage']) ?? m.text)
    : m.text
}
export function shown(name: string): string {
  return name === '未知发言者' || isInvisible(name) ? '未署名' : name
}

export function memberKey(m: LogMessage): string {
  const id = accountOf(m)
  if (id) return 'qq:' + id
  const name = shown(originalName(m)).trim()
  return name === '未署名' ? '' : 'name:' + name
}

export function hasChanges(m: LogMessage): boolean {
  if (revisionOf(m)) return true
  if (!object(m.raw)) return false
  return m.text !== baseText(m) || shown(m.displayName.trim()) !== shown(originalName(m))
}
export function hasLogEdits(r: SessionRecord): boolean {
  return !!r.rawContent?.messages.some(hasChanges)
}

export function isOrganized(r: SessionRecord): boolean {
  return r.sourceType === 'manual' && !!r.rawContent
}

/** Keep one stable alias per QQ account within its own module. Conflicting imported
 * aliases are not automatic candidates until the user supplies an explicit name. */
export function moduleAliasSources(records: SessionRecord[]): SessionRecord[] {
  const map = new Map<string, { r: SessionRecord; account: string; a: Alias } | null>()
  for (const r of records)
    for (const m of r.rawContent?.messages ?? []) {
      const a = revisionOf(m)?.module
      if (!a) continue
      const id = accountOf(m)
      if (!id) continue
      const key = JSON.stringify([r.moduleId, id])
      const old = map.get(key)
      if (old === undefined) map.set(key, { r, account: id, a })
      else if (old && (old.a.name !== a.name || old.a.role !== a.role)) map.set(key, null)
    }
  const grouped = new Map<SessionRecord, LogMessage[]>()
  for (const pair of map.values())
    if (pair) {
      const { r, account, a } = pair
      let list = grouped.get(r)
      if (!list) grouped.set(r, (list = []))
      // A worker needs only an account and its mapping, never a copy of a local speech.
      const id = 'alias-' + account
      list.push({
        id,
        order: list.length,
        displayName: a.name,
        platformAccount: account,
        type: 'text',
        text: '',
        isDiceCommand: false,
        isOffTopic: false,
        images: [],
        raw: {
          __logbook110: {
            version: 1,
            id,
            baseName: '',
            baseAccount: account,
            baseType: 'text',
            module: { name: a.name, role: a.role }
          }
        }
      })
    }
  return Array.from(grouped, ([r, messages]) => ({
    id: r.id,
    moduleId: r.moduleId,
    name: '',
    sequenceNo: 0,
    sourceType: 'manual',
    status: 'manual',
    dateSource: 'none',
    order: 0,
    createdAt: '',
    updatedAt: '',
    rawContent: { parserVersion: 2, messages }
  }))
}

/** Names and activity data are grouped separately from illustrative excerpts.
 * Excerpts are display-only and never used to match or edit source messages. */
export function roster(records: SessionRecord[]): Member[] {
  const members = new Map<string, Member>()
  for (const record of records) {
    const seen = new Set<string>()
    for (const m of record.rawContent?.messages ?? []) {
      if (isDeleted(m)) continue
      const key = memberKey(m)
      if (!key) continue
      const rev = revisionOf(m)
      const active = (records.length === 1 ? rev?.session : undefined) ?? rev?.module
      let entry = members.get(key)
      if (!entry) {
        const original = shown(originalName(m))
        const dice = object(m.raw) && m.raw.isDice === true
        entry = {
          key,
          original,
          name: active?.name || rev?.module?.name || original,
          account: accountOf(m),
          role: active?.role || (dice ? '骰子' : ''),
          count: 0,
          sessions: 0,
          examples: []
        }
        members.set(key, entry)
      }
      if (active) {
        entry.name = active.name || rev?.module?.name || entry.original
        entry.role = active.role
      }
      if (!seen.has(key)) {
        seen.add(key)
        entry.sessions++
      }
      entry.count++
      if (entry.examples.length < 3 && !isInvisible(m.text))
        entry.examples.push(m.text.length > 128 ? m.text.slice(0, 128) + '…' : m.text)
    }
  }
  return [...members.values()]
}
