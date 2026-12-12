import { parseManual } from './logbook-manual'
import type { SessionRecord } from './types'
import { isDeleted, memberKey, originalName, revisionOf, roster, type Member } from './logbook-identity'

export const roleNames = ['KP', 'PL', 'PC', 'KPC', 'NPC', '骰子', '观众', '其他']
export type SyncRoles = {
  kind: 'syncManualRoles'
  keys: string[]
  overwrite: boolean
  remember?: boolean
  includeUnparsed?: boolean
}

interface Match {
  member: Member
  empty: string[]
  conflicts: { id: string; name: string; role: string }[]
  unparsed: string[]
  same: number
  ambiguous: number
  saved?: string
}

// A nickname is usable only when it has no competing account in this session.
// Never use display aliases, single-message changes or partial text as keys.
function rosterIndex(record: SessionRecord) {
  const members = new Map(roster([record]).map((m) => [m.key, m]))
  const ambiguous = new Set<string>()
  for (const m of record.rawContent?.messages ?? []) {
    if (isDeleted(m)) continue
    const key = memberKey(m)
    if (key.startsWith('qq:')) ambiguous.add('name:' + originalName(m).trim())
    else if (key && (m.platformAccount || revisionOf(m)?.baseAccount)) ambiguous.add(key)
  }
  return { members, ambiguous }
}

/** Rules live with explicitly chosen source messages. Cross-module moves, online
 * imports, missing accounts and conflicting imported rules cannot broaden them. */
export function savedManualRoles(records: SessionRecord[], moduleId: string) {
  const saved = new Map<string, string>()
  for (const record of records) {
    if (record.moduleId !== moduleId || record.sourceType !== 'manual') continue
    for (const m of record.rawContent?.messages ?? []) {
      const rule = revisionOf(m)?.manualRole
      if (!rule || rule.moduleId !== moduleId || !roleNames.includes(rule.role)) continue
      const key = memberKey(m)
      if (!key) continue
      const previous = saved.get(key)
      saved.set(key, previous === undefined || previous === rule.role ? rule.role : '')
    }
  }
  return saved
}

export function applicableManualRoles(next: SessionRecord, saved: Map<string, string>) {
  if (next.sourceType !== 'manual' || !saved.size || !next.rawContent) return new Map<string, string>()
  const { members, ambiguous } = rosterIndex(next)
  return new Map(
    [...saved].filter(
      ([key, role]) => role && members.has(key) && !ambiguous.has(key) && !members.get(key)?.role
    )
  )
}

/** Recomputed from the same protected module snapshot at preview and commit. */
export function manualRolePlan(records: SessionRecord[], source: SessionRecord) {
  if (source.sourceType !== 'manual' || !source.rawContent) throw new Error('请先整理本场手动正文。')
  const saved = savedManualRoles(records, source.moduleId)
  const { members, ambiguous } = rosterIndex(source)
  const choices = new Map<string, Match>()
  let skipped = 0
  let uncertain = 0
  for (const member of members.values()) {
    if (!roleNames.includes(member.role)) continue
    if (ambiguous.has(member.key)) {
      uncertain++
      continue
    }
    choices.set(member.key, {
      member,
      empty: [],
      conflicts: [],
      unparsed: [],
      same: 0,
      ambiguous: 0,
      saved: saved.get(member.key)
    })
  }
  for (const row of records) {
    if (row.moduleId !== source.moduleId || row.sourceType !== 'manual' || row.id === source.id) continue
    let candidate = row
    if (!row.rawContent && row.manualContent) {
      const parsed = parseManual(row.manualContent)
      if (parsed.log && !parsed.warnings.length) candidate = { ...row, rawContent: parsed.log }
    }
    const target = rosterIndex(candidate)
    if (!target.members.size) {
      skipped++
      continue
    }
    for (const [key, other] of target.members) {
      const match = choices.get(key)
      if (!match) continue
      if (target.ambiguous.has(key)) match.ambiguous++
      else if (!row.rawContent) match.unparsed.push(row.id)
      else if (!other.role) match.empty.push(row.id)
      else if (other.role !== match.member.role)
        match.conflicts.push({ id: row.id, name: row.name, role: other.role })
      else match.same++
    }
  }
  return { choices, skipped, uncertain }
}
