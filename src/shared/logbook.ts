import type { LogMessage, SessionRecord } from './types'
import { applicableManualRoles, manualRolePlan, savedManualRoles, type SyncRoles } from './manual-roles'
import { prepareManual, structurePlain, type ManualFormat } from './logbook-manual'
import {
  accountOf,
  baseText,
  deletedAccount,
  hasChanges,
  hasLogEdits,
  isDeleted,
  memberKey,
  moduleAliasSources,
  object,
  originalName,
  revisionOf,
  shown,
  sourceOf,
  type Alias,
  type Revision
} from './logbook-identity'

export { parseManual, prepareManual, type ManualFormat, type ParsedManual } from './logbook-manual'
export {
  accountOf,
  deletedMessages,
  hasLogEdits,
  isDeleted,
  isOrganized,
  memberKey,
  moduleAliasSources,
  roster,
  type Member
} from './logbook-identity'

type Scope = 'module' | 'session'
export type LogAction =
  | SyncRoles
  | { kind: 'rename'; key: string; name: string; role: string; scope: Scope }
  | { kind: 'edit'; id: string; text: string; name: string; scope: 'one' | Scope }
  | { kind: 'delete' | 'undelete'; id: string }
  | { kind: 'restore' }
  | { kind: 'parse'; format: ManualFormat; ids: string[]; names?: string[] }

function revision(m: LogMessage): Revision {
  const previous = revisionOf(m)
  if (previous) return { ...previous }
  const baseName = originalName(m)
  const prior = baseText(m)
  const rev: Revision = { version: 1, id: m.id, baseName, baseType: m.type, baseAccount: m.platformAccount }
  if (prior !== m.text) rev.baseText = prior
  if (shown(baseName) !== shown(m.displayName)) rev.single = m.displayName
  if (!object(m.raw) || Object.prototype.hasOwnProperty.call(m.raw, '__logbook110')) {
    rev.previous = m.raw
    rev.enveloped = true
  }
  return rev
}

function original(m: LogMessage): LogMessage {
  const rev = revisionOf(m)
  if (!rev) return { ...m, displayName: originalName(m), text: baseText(m) }
  return {
    ...m,
    displayName: rev.baseName,
    text: rev.baseText ?? m.text,
    isOffTopic: rev.baseOoc ?? m.isOffTopic,
    isDiceCommand: rev.baseDice ?? m.isDiceCommand,
    platformAccount: rev.baseAccount,
    type: rev.baseType,
    raw: sourceOf(m, rev)
  }
}

/** Materialize changes into the regular message fields used by old readers and native projections.
 * The original fields are stored just once, even after repeated edits. */
function write(m: LogMessage, rev: Revision, text = m.text): LogMessage {
  const before = baseText(m)
  const updateFlags = text !== before
  const baseDice = rev.baseDice ?? m.isDiceCommand,
    baseOoc = rev.baseOoc ?? m.isOffTopic
  if (updateFlags) {
    rev.baseText = before
    rev.baseDice = baseDice
    rev.baseOoc = baseOoc
  } else {
    delete rev.baseText
    delete rev.baseDice
    delete rev.baseOoc
  }
  if (
    !rev.deleted &&
    !updateFlags &&
    rev.single === undefined &&
    !rev.session &&
    !rev.module &&
    !rev.manualRole
  )
    return original(m)
  const displayName = rev.single ?? (rev.session?.name || rev.module?.name || rev.baseName)
  const source = rev.enveloped ? {} : m.raw
  return {
    ...m,
    displayName,
    text,
    isDiceCommand: updateFlags ? /^\s*[.!。]\S+/.test(text) : baseDice,
    isOffTopic: updateFlags ? /^\s*[（(【[]?ooc[）)】\]]?/i.test(text) : baseOoc,
    raw: { ...(object(source) ? source : {}), __logbook110: rev },
    platformAccount: rev.deleted ? deletedAccount : (rev.baseAccount ?? (accountOf(m) || undefined)),
    type: rev.deleted ? 'logbook-deleted' : rev.baseType
  }
}

function plainText(messages: LogMessage[]): string | undefined {
  let result = ''
  for (const m of messages) {
    if (!object(m.raw)) return
    const sep = m.raw.manualFormat === 'plain' ? m.raw.separator : m.raw.manualSeparator
    if (typeof sep !== 'string') return
    if (!isDeleted(m)) result += (m.displayName ? m.displayName + '：' : '') + m.text + sep
  }
  return result
}

/** Online and parsed QQ records retain their untouched input. Legacy plain text keeps
 * its editable human-readable form synchronized, including exact original separators. */
function replace(r: SessionRecord, messages: LogMessage[]): SessionRecord {
  const source = r.rawContent
  if (!source || source.messages.every((m, i) => m === messages[i])) return r
  return {
    ...r,
    rawContent: { ...source, messages },
    ...(r.sourceType === 'manual' ? { manualContent: plainText(messages) ?? r.manualContent } : {})
  }
}

function restore(r: SessionRecord): SessionRecord {
  if (!r.rawContent) return r
  const messages = r.rawContent.messages.map(original)
  if (r.sourceType === 'manual') {
    if (r.manualContent === undefined) throw new Error('找不到原始手动正文，已保留当前内容。')
    const plain = plainText(messages)
    // A 1.0.x structured manual document may already contain embedded speaker changes.
    if (
      plain !== undefined &&
      messages.some((m) => object(m.raw) && typeof m.raw.manualSeparator === 'string')
    )
      return replace(r, messages)
    return { ...r, manualContent: plain ?? r.manualContent, rawContent: undefined }
  }
  return replace(r, messages)
}

function rename(m: LogMessage, scope: Scope, name: string, role?: string): LogMessage {
  const rev = revision(m)
  rev[scope] = { name, role: role ?? rev[scope]?.role ?? rev.module?.role ?? '' }
  return write(m, rev)
}

function stale(): never {
  throw new Error('正文已变化或消息标识重复，请重新打开后操作。')
}

/** Save only role metadata. In particular, do not reconstruct manualContent, names,
 * attachments, deleted messages or locally edited text from the projected reader. */
function syncManualRoles(records: SessionRecord[], source: SessionRecord, action: SyncRoles) {
  const { choices } = manualRolePlan(records, source)
  const keys = new Set(action.keys)
  if (!keys.size || keys.size !== action.keys.length || [...keys].some((key) => !choices.has(key))) stale()
  const changes = new Map<string, Map<string, string>>()
  for (const key of keys) {
    const { member, empty, conflicts, unparsed } = choices.get(key)!
    const ids = [...empty]
    if (action.overwrite) ids.push(...conflicts.map((item) => item.id))
    if (action.includeUnparsed) ids.push(...unparsed)
    for (const id of ids) {
      let roles = changes.get(id)
      if (!roles) changes.set(id, (roles = new Map()))
      roles.set(key, member.role)
    }
  }
  const remembered = new Set<string>()
  return records.map((r) => {
    const roles = changes.get(r.id)
    if (r.sourceType !== 'manual' || (!roles && action.remember === undefined)) return r
    const content =
      r.rawContent ?? (roles && action.includeUnparsed ? prepareManual(r).rawContent : undefined)
    if (!content) return r
    let changed = false
    const messages = content.messages.map((m) => {
      const prior = revisionOf(m)
      if (r !== source && !roles && !prior?.manualRole) return m
      const key = memberKey(m)
      if (!keys.has(key)) return m
      const role = roles?.get(key)
      const attach = action.remember && r === source && !remembered.has(key) && !isDeleted(m)
      if (attach) remembered.add(key)
      const rule = attach ? { moduleId: source.moduleId, role: choices.get(key)!.member.role } : undefined
      const updateRule =
        action.remember !== undefined &&
        (rule?.role !== prior?.manualRole?.role || rule?.moduleId !== prior?.manualRole?.moduleId)
      if ((!role || isDeleted(m)) && !updateRule) return m
      const rev = revision(m)
      if (updateRule) {
        if (rule) rev.manualRole = rule
        else delete rev.manualRole
      }
      if (role && !isDeleted(m)) rev.session = { name: rev.session?.name ?? '', role }
      changed = true
      return { ...m, raw: write(m, rev).raw }
    })
    return changed ? { ...r, rawContent: { ...content, messages } } : r
  })
}

/** Pure transaction candidate. The host saves only changed records under its revision check. */
export function applyLogAction(
  records: SessionRecord[],
  recordId: string,
  action: LogAction
): SessionRecord[] {
  if (
    !records.length ||
    new Set(records.map((r) => r.moduleId)).size !== 1 ||
    new Set(records.map((r) => r.id)).size !== records.length
  )
    stale()
  if (action.kind === 'parse') {
    const ids = new Set(action.ids)
    if (
      !ids.size ||
      ids.size !== action.ids.length ||
      records.filter((r) => ids.has(r.id)).length !== ids.size
    )
      stale()
    const sources = moduleAliasSources(records)
    const rules = savedManualRoles(records, records[0]!.moduleId)
    return records.map((r) => {
      if (!ids.has(r.id)) return r
      if (r.sourceType !== 'manual' || r.manualContent === undefined) stale()
      if (hasLogEdits(r)) throw new Error('本场已整理或编辑过，请先备份并恢复原始正文再重新解析。')
      const prepared = prepareManual({ ...r, rawContent: undefined }, action.format, action.names)
      if (!prepared.rawContent && action.format === 'auto')
        throw new Error('无法可靠识别此场次，请先预览并选择正文格式。')
      return reconcileLog(prepared, undefined, sources, rules)
    })
  }
  const found = records.find((r) => r.id === recordId)
  if (!found && !(action.kind === 'rename' && action.scope === 'module' && !recordId)) stale()
  if (action.kind === 'syncManualRoles') return syncManualRoles(records, found!, action)
  if (action.kind === 'restore') return records.map((r) => (r === found ? restore(r) : r))
  if (action.kind === 'rename') {
    if (!action.key || (!action.name.trim() && !action.role)) throw new Error('请填写团内称呼或身份。')
    if (action.scope === 'module' && !action.key.startsWith('qq:'))
      throw new Error('仅有昵称，无法跨场次自动关联，请在本场核对。')
    let matched = false
    const result = records.map((r) => {
      if (!r.rawContent || (action.scope === 'session' && r !== found)) return r
      return replace(
        r,
        r.rawContent.messages.map((m) => {
          if (memberKey(m) !== action.key) return m
          matched = true
          return rename(m, action.scope, action.name.trim(), action.role)
        })
      )
    })
    if (!matched) stale()
    return result
  }
  const session = structurePlain(found!)
  const selected = session.rawContent?.messages.filter((m) => m.id === action.id)
  const target = selected?.[0]
  if (!target || selected?.length !== 1 || isDeleted(target) !== (action.kind === 'undelete')) stale()
  const key = memberKey(target)
  const multiple = action.kind === 'edit' && action.scope !== 'one'
  if (action.kind === 'edit' && action.scope === 'module' && !key.startsWith('qq:'))
    throw new Error('仅有昵称，无法跨场次自动关联，请在本场核对。')
  if (multiple && (!key || !action.name.trim()))
    throw new Error('未能识别发言账号或原始昵称，或新称呼为空，无法批量修改。')
  return records.map((row) => {
    const r = row === found ? session : row
    if (!r.rawContent || (r !== session && !(action.kind === 'edit' && action.scope === 'module'))) return row
    return replace(
      r,
      r.rawContent.messages.map((m) => {
        const chosen = m === target && r === session
        if (!chosen && (!multiple || memberKey(m) !== key)) return m
        const rev = revision(m)
        if (action.kind !== 'edit') {
          rev.deleted = action.kind === 'delete'
          return write(m, rev)
        }
        if (action.scope === 'one') {
          if (action.name !== m.displayName) rev.single = action.name
        } else {
          rev[action.scope] = {
            name: action.name.trim(),
            role: rev[action.scope]?.role ?? rev.module?.role ?? ''
          }
          // An explicit edit always updates the selected card. Other single-card overrides survive.
          if (chosen) rev.single = action.scope === 'module' && rev.session ? action.name.trim() : undefined
        }
        return write(m, rev, chosen ? action.text : m.text)
      })
    )
  })
}

function remoteKey(m: LogMessage): string {
  const raw = object(m.raw) ? m.raw : {}
  if (
    (typeof raw.rawMsgId === 'string' && raw.rawMsgId) ||
    (typeof raw.rawMsgId === 'number' && Number.isSafeInteger(raw.rawMsgId))
  )
    return 'raw:' + raw.rawMsgId
  if (m.id && !/^message-\d+$/.test(m.id)) return 'id:' + m.id
  if (m.timestamp && accountOf(m)) return JSON.stringify(['time', m.timestamp, accountOf(m)])
  return ''
}

function conflictingRefresh(): never {
  throw new Error('来源消息已变化或无法唯一对应，已保留本地整理结果。请先备份并检查本场正文。')
}

/** Reapply account-level aliases to new data, with a strict one-to-one match for edits.
 * Only explicit manual role rules can match a nickname, never an online alias. */
export function reconcileLog(
  next: SessionRecord,
  previous: SessionRecord | undefined,
  moduleRecords: SessionRecord[],
  manualRules?: Map<string, string>
): SessionRecord {
  const old = previous?.rawContent?.messages
  const memory = moduleAliasSources(moduleRecords.filter((r) => r.moduleId === next.moduleId))
  const aliases = new Map<string, Alias>()
  for (const r of memory)
    for (const m of r.rawContent?.messages ?? []) {
      const alias = revisionOf(m)?.module
      if (alias) aliases.set(memberKey(m), alias)
    }
  const sessions = new Map<string, Alias>()
  const restoredAccounts = new Set<string>()
  const changed = new Map<string, LogMessage>()
  const known = new Set<string>()
  const duplicate = new Set<string>()
  if (old && previous?.sourceType === 'online') {
    if (
      (previous.id !== next.id || previous.link !== next.link || previous.moduleId !== next.moduleId) &&
      hasLogEdits(previous)
    )
      conflictingRefresh()
    for (const m of old) {
      if (!hasChanges(m)) continue
      const rev = revision(m),
        key = memberKey(m)
      if ((rev.module || rev.session) && key.startsWith('qq:')) restoredAccounts.add(key)
      if (rev.module && key) aliases.set(key, rev.module)
      if (rev.session && key) sessions.set(key, rev.session)
      if (rev.baseText === undefined && rev.single === undefined && !rev.deleted && accountOf(m)) continue
      const id = remoteKey(m)
      if (!id || changed.has(id)) conflictingRefresh()
      changed.set(id, m)
    }
  }
  if (next.sourceType === 'manual' && next.rawContent) {
    const saved = manualRules ?? savedManualRoles(moduleRecords, next.moduleId)
    for (const [key, role] of applicableManualRoles(next, saved)) {
      if (!aliases.get(key)?.role) sessions.set(key, { name: '', role })
    }
  }
  if (!aliases.size && !sessions.size && !changed.size) return next
  if (!next.rawContent) conflictingRefresh()
  if (changed.size) {
    for (const m of old ?? []) {
      const id = remoteKey(m)
      if (known.has(id) && changed.has(id)) conflictingRefresh()
      known.add(id)
    }
    known.clear()
    for (const m of next.rawContent.messages) {
      const id = remoteKey(m)
      if (known.has(id)) duplicate.add(id)
      known.add(id)
    }
    for (const id of changed.keys()) if (duplicate.has(id) || !known.has(id)) conflictingRefresh()
  }
  const messages = next.rawContent.messages.map((m) => {
    const was = changed.size ? changed.get(remoteKey(m)) : undefined
    const key = memberKey(m)
    restoredAccounts.delete(key)
    const module = key.startsWith('qq:') ? aliases.get(key) : undefined
    const session = next.sourceType === 'manual' || key.startsWith('qq:') ? sessions.get(key) : undefined
    if (!was && !module && !session) return m
    const rev = revision(m)
    if (module) rev.module = module
    if (session) rev.session = session
    if (!was) return write(m, rev)
    if (
      memberKey(was) !== key ||
      baseText(was) !== m.text ||
      was.timestamp !== m.timestamp ||
      JSON.stringify(was.images) !== JSON.stringify(m.images)
    )
      conflictingRefresh()
    const local = revision(was)
    rev.single = local.single
    rev.deleted = local.deleted
    rev.module = local.module ?? module
    rev.session = local.session ?? session
    return write(m, rev, was.text)
  })
  if (restoredAccounts.size) conflictingRefresh()
  return replace(next, messages)
}

/** Move a fully loaded record without carrying the previous module's name mapping.
 * A host may have already inserted next into its target array. Exclude that stale
 * copy so the moving record can never supply its own destination aliases. */
export function moveLog(
  next: SessionRecord,
  previous: SessionRecord,
  targetModule: SessionRecord[]
): SessionRecord {
  if (next.id !== previous.id) stale()
  if (next.moduleId === previous.moduleId) return next
  const unchanged =
    next.sourceType === previous.sourceType &&
    next.link === previous.link &&
    next.manualContent === previous.manualContent
  if (!unchanged && hasLogEdits(previous)) conflictingRefresh()
  const current = unchanged && previous.rawContent ? { ...next, rawContent: previous.rawContent } : next
  if (!current.rawContent) return current
  const entries = current.rawContent.messages.map((m) => {
    const rev = revisionOf(m)
    if (!rev?.module && !rev?.manualRole) return m
    const detached = { ...rev }
    delete detached.manualRole
    delete detached.module
    return write(m, detached)
  })
  const destination = targetModule.filter((r) => r.moduleId === next.moduleId && r.id !== next.id)
  return reconcileLog(replace(current, entries), undefined, destination)
}
