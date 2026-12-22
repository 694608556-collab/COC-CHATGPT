import { annualReport, reportScope } from './annual-report'
import { actorKey, addRoll, countRecord, emptyCounts, emptyStats, playDay, type RollCounts } from './insights'
import { revisionOf } from './logbook-identity'
import { preferenceDigest } from './report-digest'
import type { CharacterData, LogMessage, ModuleRecord, SessionRecord } from './types'

export type ReportPicks = Map<string, string[]>
export type ReportChoices = Map<string, { key: string; name: string }[]>
export type PickChanges = Map<string, Map<string, boolean>>

// A module's roster can change with the year. An explicit edit overrides exactly one
// module/PC pair; unseen or untouched PCs still inherit their own saved preferences.
export function resolvePicks(choices: ReportChoices, saved: ReportPicks, changes: PickChanges) {
  const result: ReportPicks = new Map()
  for (const [id, pcs] of choices) {
    const prior = new Set(saved.get(id))
    const edits = changes.get(id)
    const keys = pcs.filter((pc) => edits?.get(pc.key) ?? prior.has(pc.key)).map((pc) => pc.key)
    if (keys.length) result.set(id, keys)
  }
  return result
}

interface Activity {
  name: string
  sessions: Set<string>
  counts: RollCounts
  words: number
}
function activity(name: string): Activity {
  return { name: name.trim(), sessions: new Set(), counts: emptyCounts(), words: 0 }
}
function addCounts(to: RollCounts, from: RollCounts) {
  to.total += from.total
  to.d100 += from.d100
  to.normalSuccess += from.normalSuccess
  to.normalFailure += from.normalFailure
  to.success += from.success
  to.failure += from.failure
}

// Resolve names in a single module only. A PL may have replaced a character mid-campaign.
// Count an ambiguous roll at the table but never assign it to both PCs or guess by substring.
function moduleActors(module: ModuleRecord, cards: CharacterData[]) {
  const roster = new Map<string, Activity>()
  const seen = new Map<string, Activity>()
  const aliases = new Map<string, string | null>()
  const exclude = new Set(['', '未署名', '未知发言者', '骰子', 'kp', ...(module.kps ?? []).map(actorKey)])
  const track = (name: string, collection: Map<string, Activity>) => {
    const key = actorKey(name)
    if (!collection.has(key)) collection.set(key, activity(name))
    return collection.get(key)!
  }
  function alias(source: string, target: string, dictionary = aliases) {
    const key = actorKey(source)
    const pc = actorKey(target)
    if (!key || !pc || key === pc) return
    const previous = dictionary.get(key)
    dictionary.set(key, previous === undefined || previous === pc ? pc : null)
  }
  for (const card of cards) {
    if (card.moduleId === module.id || card.moduleIds.includes(module.id)) track(card.basic.name, roster)
  }
  for (const pair of module.pairs ?? []) {
    const card = pair.characterId && cards.find((c) => c.id === pair.characterId)
    const name = (card && card.basic.name.trim()) || pair.pc
    if (!name.trim()) continue
    track(name, roster)
    alias(pair.pl, name)
    alias(pair.pc, name)
  }
  function session(id: string) {
    // Previewed identities can be different each session. Resolve them before
    // aggregating a receipt, while the owning session is still known.
    const local = new Map<string, string | null>()
    function member(m: LogMessage, role: string) {
      const name = m.displayName.trim()
      const key = actorKey(name)
      const rev = revisionOf(m)
      if (role === '骰子' || role === 'KP' || role === 'NPC' || role === '观众') {
        const rejected = rev?.session ? local : undefined
        for (const item of [key, actorKey(rev?.baseName || name)]) {
          if (rejected) rejected.set(item, null)
          else exclude.add(item)
        }
        return
      }
      if (exclude.has(key)) return
      if (role === 'PC' || role === 'KPC') track(name, roster)
      if (rev && !rev.single) {
        if (rev.module?.name) alias(rev.baseName, rev.module.name)
        if (rev.session?.name) {
          alias(rev.baseName, name, local)
          if (rev.module?.name) alias(rev.module.name, name, local)
        }
      }
      track(name, seen).sessions.add(id)
    }
    function actor(name: string) {
      const key = local.get(actorKey(name))
      if (key === null) return
      if (key) return seen.get(key)
      return track(name, seen)
    }
    // Only attribute speech to the effective display name registered by member().
    // An ambiguous PL remains in the table count and is never assigned to multiple PCs.
    function speech(name: string, words: number) {
      const speaker = seen.get(actorKey(name))
      if (speaker?.sessions.has(id)) speaker.words += words
    }
    return { member, actor, speech }
  }
  let resolved = false
  function finish() {
    if (resolved) return roster
    for (const [key, source] of seen) {
      if (exclude.has(key)) continue
      const target = roster.has(key) ? key : aliases.get(key)
      if (target === null || (target && exclude.has(target))) continue
      const canonical = target ?? key
      if (!roster.has(canonical)) {
        if (!source.counts.total) continue
        roster.set(canonical, activity(seen.get(canonical)?.name ?? source.name))
      }
      const pc = roster.get(canonical)!
      addCounts(pc.counts, source.counts)
      pc.words += source.words
      for (const id of source.sessions) pc.sessions.add(id)
    }
    for (const key of exclude) roster.delete(key)
    resolved = true
    return roster
  }
  return { session, finish }
}

/**
 * One pass over lazy-loaded session bodies. Only per-actor counters and session IDs
 * are retained when the next batch is loaded. Picking another PC never rereads a log.
 */
export function createAnnualIndex(
  modules: ModuleRecord[],
  cards: CharacterData[],
  records: SessionRecord[],
  year: string
) {
  const { started, entries: all } = reportScope(modules, records)
  const entries = year ? all.filter((r) => playDay(r).startsWith(year)) : all
  const remaining = new Map(entries.map((r) => [r.id, r]))
  // Count the same year and module scope as the table report, before filtering by PC.
  const tableSessions = new Map<string, number>()
  for (const { moduleId } of entries) tableSessions.set(moduleId, (tableSessions.get(moduleId) ?? 0) + 1)
  const scopes = new Map(
    started.filter((m) => tableSessions.has(m.id)).map((m) => [m.id, moduleActors(m, cards)])
  )
  const table = emptyStats()
  const tableWords = new Map<string, number>()
  function add(row: SessionRecord) {
    const source = remaining.get(row.id)
    const scope = scopes.get(row.moduleId)
    if (!scope || !source || source.moduleId !== row.moduleId || source.updatedAt !== row.updatedAt) {
      throw new Error('场次已变化，请重新生成报告。')
    }
    remaining.delete(row.id)
    const local = scope.session(row.id)
    countRecord(table, row, {
      member: local.member,
      speech: (name, words) => {
        tableWords.set(row.moduleId, (tableWords.get(row.moduleId) ?? 0) + words)
        local.speech(name, words)
      },
      roll: (roll) => {
        const pc = local.actor(roll.actor)
        if (!pc) return
        addRoll(pc.counts, roll)
        pc.sessions.add(row.id)
      }
    })
  }
  function finish() {
    if (remaining.size) throw new Error('部分场次尚未读取，请重新生成报告。')
    const choices: ReportChoices = new Map()
    const parts = new Map<string, Map<string, Activity>>()
    for (const [id, group] of scopes) {
      const map = group.finish()
      parts.set(id, map)
      choices.set(
        id,
        Array.from(map, ([key, pc]) => ({ key, name: pc.name }))
      )
    }
    function report(picks?: ReportPicks) {
      if (!picks) return annualReport(started, entries, year, table, undefined, undefined, tableWords)
      const personal = emptyStats()
      const words = new Map<string, number>()
      const sessions = new Set<string>()
      const names = new Map<string, string[]>()
      for (const [mid, actors] of parts) {
        const wanted = new Set(picks.get(mid))
        const used: string[] = []
        for (const [key, pc] of actors) {
          if (!wanted.has(key)) continue
          addCounts(personal, pc.counts)
          words.set(mid, (words.get(mid) ?? 0) + pc.words)
          for (const id of pc.sessions) sessions.add(id)
          used.push(pc.name)
        }
        if (used.length) names.set(mid, used)
      }
      return annualReport(
        started,
        entries.filter((r) => sessions.has(r.id)),
        year,
        personal,
        names,
        tableSessions,
        words
      )
    }
    return { choices, report }
  }
  return { entries, add, finish }
}
export type AnnualIndex = ReturnType<ReturnType<typeof createAnnualIndex>['finish']>

// Like the reading preferences, picks stay on this device, outside backup/export data.
// Do not put raw nicknames, account numbers or excerpts in localStorage.
type Preferences = Pick<Storage, 'getItem' | 'setItem'>
const preferenceKey = (mid: string) => 'coc-report-pcs-v1/' + mid
async function token(moduleId: string, name: string) {
  return preferenceDigest(JSON.stringify([moduleId, name]))
}
export async function readPicks(choices: ReportChoices, storage?: Preferences): Promise<ReportPicks> {
  const picked: ReportPicks = new Map()
  for (const [id, pcs] of choices) {
    try {
      const saved: unknown = JSON.parse((storage ?? localStorage).getItem(preferenceKey(id)) || 'null')
      if (!Array.isArray(saved) || !saved.length) continue
      const keep = new Set(saved.filter((v) => typeof v === 'string'))
      const keys = await Promise.all(pcs.map((pc) => token(id, pc.key)))
      const active = pcs.filter((_, i) => keep.has(keys[i]!)).map((pc) => pc.key)
      if (active.length) picked.set(id, active)
    } catch {
      /* A damaged or unavailable per-module preference never selects another actor. */
    }
  }
  return picked
}
export async function savePicks(choices: ReportChoices, picked: ReportPicks, storage?: Preferences) {
  try {
    for (const [id, pcs] of choices) {
      const store = storage ?? localStorage
      const key = preferenceKey(id)
      let previous: unknown
      try {
        previous = JSON.parse(store.getItem(key) || '[]')
      } catch {
        previous = []
      }
      const active = new Set(picked.get(id))
      // Keep earlier years' saved picks if those PCs are absent in this year's roster.
      const ids = await Promise.all(pcs.map((pc) => token(id, pc.key)))
      const next = new Set<string>(
        Array.isArray(previous)
          ? previous.filter((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
          : []
      )
      pcs.forEach((pc, i) => (active.has(pc.key) ? next.add(ids[i]!) : next.delete(ids[i]!)))
      store.setItem(key, JSON.stringify([...next]))
    }
    return true
  } catch {
    return false
  }
}
