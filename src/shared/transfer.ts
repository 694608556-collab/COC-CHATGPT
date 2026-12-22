import { sameSeaLog } from './sea-source'
import { z } from 'zod'
import {
  addExtras, categories, discardExtras, stageExtras, type Extras, type PendingExtras
} from './journal'
import { locateMarks } from './mark-location'
import type { AppSnapshot, CharacterData, SessionRecord } from './types'
const string = z.string()
const number = z.number().finite()
const optionalString = string.optional()
const moduleSchema = z.object({
  id: string.min(1),
  name: string,
  playStatus: z.enum(['finished', 'running', 'not_started']).default('not_started'),
  kps: z.array(string),
  pairs: z.array(z.object({ pc: string, pl: string, characterId: optionalString })),
  order: number,
  collapsed: z.boolean(),
  createdAt: string,
  updatedAt: string
})
const logSchema = z.object({
  title: optionalString,
  sourceUrl: optionalString,
  responseHash: optionalString,
  parserVersion: number,
  messages: z.array(
    z.object({
      id: string,
      order: number,
      timestamp: optionalString,
      displayName: string,
      platformAccount: optionalString,
      text: string,
      type: string,
      isDiceCommand: z.boolean(),
      isOffTopic: z.boolean(),
      images: z.array(z.object({ url: string, alt: optionalString })),
      raw: z.unknown().optional()
    })
  )
})
const recordSchema = z.object({
  id: string.min(1),
  moduleId: string.min(1),
  name: string,
  sequenceNo: number.default(0),
  link: optionalString,
  sourceType: z.enum(['online', 'manual']),
  status: z.enum(['pending', 'valid', 'invalid', 'fetch_failed', 'manual']),
  previousStatus: z.enum(['pending', 'valid', 'invalid', 'fetch_failed', 'manual']).optional(),
  playDate: optionalString,
  dateSource: z.enum(['parsed', 'manual', 'none']),
  fetchedAt: optionalString,
  rawContent: logSchema.optional(),
  manualContent: optionalString,
  cacheSourceUrl: optionalString,
  lastError: optionalString,
  order: number,
  createdAt: string,
  updatedAt: string
})

const characterSchema = z.object({
  id: string.min(1),
  moduleId: optionalString,
  moduleIds: z.array(string).default([]),
  edition: z.union([z.literal(6), z.literal(7)]),
  basic: z.object({
    name: string,
    occupation: string,
    age: string,
    gender: string,
    birthplace: string,
    residence: string
  }),
  attrs: z.object({
    STR: number,
    CON: number,
    SIZ: number,
    DEX: number,
    APP: number,
    INT: number,
    POW: number,
    EDU: number
  }),
  editionSnapshots: z.record(string, z.record(string, number)).default({}),
  derived: z.object({
    hpCurrent: number,
    mpCurrent: number,
    sanCurrent: number,
    luck6: number.optional(),
    luck7: number.optional(),
    db: string
  }),
  occupationFormula: string,
  occupationPointOverride: number.optional(),
  skills: z.array(
    z.object({
      id: string,
      name: string,
      base: number,
      occupation: number,
      interest: number,
      growth: number,
      hidden: z.boolean().optional(),
      builtIn: z.boolean().optional(),
      mappingState: z.enum(['ok', 'review', 'unmapped']).optional()
    })
  ),
  weapons: z.array(z.record(string, z.union([string, number]))),
  items: z.array(string),
  background: z.record(string, string),
  story: string,
  createdAt: string,
  updatedAt: string
})
export type Library = Pick<AppSnapshot, 'modules' | 'records' | 'characters'>
export type Travel = Library & Extras & { format: 'coc-journal-1'; exportedAt: string }
const portable = z.object({
  format: z.literal('coc-journal-1'),
  exportedAt: string,
  modules: z.array(moduleSchema),
  records: z.array(recordSchema),
  characters: z.array(characterSchema),
  marks: z.array(
    z.object({
      id: string.min(1),
      recordId: string,
      moduleId: string,
      messageId: string.default(''), // Older private excerpts may have no recorded row identifier.
      kind: z.enum(categories),
      text: string,
      quote: string,
      pending: z.boolean().optional(),
      anchor: z.object({
        sourceId: string, stableId: optionalString, text: string, baseText: optionalString,
        speaker: string, before: optionalString, after: optionalString, repeated: z.boolean().optional(),
        revision: optionalString, contextCount: number.optional(), rowCount: number.optional()
      }).optional(),
      createdAt: string,
      updatedAt: string,
      done: z.boolean().optional(),
      aliases: optionalString
    })
  ),
  life: z.array(
    z.object({
      id: string.min(1),
      characterId: string,
      date: string,
      title: string,
      detail: string,
      updatedAt: string,
      recordId: optionalString
    })
  )
})
export const tables = ['modules', 'characters', 'records'] as const
/** 读旧卡时补回单独保存的主关联。只在读取边界使用，编辑时空列表代表主动解除。 */
export function storedModuleIds(card: Pick<CharacterData, 'moduleId' | 'moduleIds'>): string[] {
  const ids = Array.isArray(card.moduleIds) ? card.moduleIds : []
  return card.moduleId && !ids.includes(card.moduleId) ? [card.moduleId, ...ids] : ids
}

/** 单模组文件只携带仍归属该模组的角色。已解除关联的 PC/PL 姓名仍属于原团。 */
export function exportRoster(library: Library, moduleId: string): Pick<Library, 'modules' | 'characters'> {
  if (!moduleId) return { modules: library.modules, characters: library.characters }
  const omitted = new Set<string>()
  const characters = library.characters.flatMap((card) => {
    if (storedModuleIds(card).includes(moduleId)) return [{ ...card, moduleId, moduleIds: [moduleId] }]
    omitted.add(card.id)
    return []
  })
  const modules = library.modules
    .filter((m) => m.id === moduleId)
    .map((m) => ({
      ...m,
      pairs: m.pairs.map((pair) => {
        // 只去掉指向本次未导出角色的引用。来源中原本损坏的引用仍交由完整性检查拒绝。
        if (!pair.characterId || !omitted.has(pair.characterId)) return pair
        const names = { ...pair }
        delete names.characterId
        return names
      })
    }))
  return { modules, characters }
}

export function readTravel(value: unknown): Travel {
  const data = portable.safeParse(value)
  if (!data.success) throw new Error('请选择 1.2.0 跑团档案生成的合并文件，完整备份请使用备份恢复。')
  const pack = data.data
  for (const key of [...tables, 'marks', 'life'] as const) {
    const ids = pack[key].map((v) => v.id)
    if (new Set(ids).size !== ids.length) throw new Error('文件内有重复编号，请重新导出。')
  }
  for (const card of pack.characters) {
    card.moduleIds = storedModuleIds(card)
    card.moduleId = card.moduleIds[0]
  }
  for (const r of pack.records) {
    if (
      r.sourceType === 'online' &&
      r.rawContent &&
      ((r.cacheSourceUrl && !sameSeaLog(r.cacheSourceUrl,r.link)) ||
        (r.rawContent.sourceUrl && !sameSeaLog(r.rawContent.sourceUrl,r.link)))
    )
      throw new Error('正文来源与链接不一致。')
  }
  return pack
}
export function checkLinks(data: Library) {
  const modules = new Set(data.modules.map((m) => m.id))
  const cards = new Set(data.characters.map((c) => c.id))
  if (
    data.records.some((r) => !modules.has(r.moduleId)) ||
    data.characters.some(
      (c) => (c.moduleId && !modules.has(c.moduleId)) || c.moduleIds.some((id) => !modules.has(id))
    ) ||
    data.modules.some((m) => m.pairs.some((p) => p.characterId && !cards.has(p.characterId)))
  )
    throw new Error('文件缺少关联的模组或角色卡，请使用完整合并文件。')
}
export function canonical(item: unknown) {
  return JSON.stringify(item, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  )
}
export function revisions(data: Library) {
  return JSON.stringify(
    tables.map((k) => data[k].map((v) => [v.id, v.updatedAt]).sort((a, b) => a[0]!.localeCompare(b[0]!)))
  )
}
export type Change = {
  key: string
  title: string
  conflict: boolean
  left: string
  right: string
  blocked?: string
}
function body(r: SessionRecord) {
  return !!(r.rawContent?.messages.length || r.manualContent?.trim())
}
function withLocalLinks(card: CharacterData, local?: CharacterData): CharacterData {
  const moduleIds = [...new Set([...(local ? storedModuleIds(local) : []), ...storedModuleIds(card)])]
  return { ...card, moduleIds, moduleId: moduleIds[0] }
}

type Entity = Library[(typeof tables)[number]][number]
function comparable(row: Entity, local?: Entity) {
  // 各设备的模组列表顺序独立。只因排序号不同不能反复产生冲突。
  if ('pairs' in row) return canonical({ ...row, updatedAt: undefined, order: undefined })
  if ('basic' in row) {
    // 单模组导出不携带该角色的其他归属，比较时与写入时都保留本机关联。
    const merged = withLocalLinks(row, local && 'basic' in local ? local : undefined)
    return canonical({ ...merged, updatedAt: undefined })
  }
  return canonical({ ...row, updatedAt: undefined })
}
export function compare(current: Library, pack: Travel) {
  const changes: Change[] = []
  for (const table of tables) {
    const map = new Map<string, Library[typeof table][number]>()
    for (const v of current[table]) map.set(v.id, v)
    for (const next of pack[table]) {
      const old = map.get(next.id)
      if (old && comparable(old) === comparable(next, old)) continue
      const label =
        'basic' in next
          ? '角色卡 · ' + next.basic.name
          : 'sequenceNo' in next
            ? '场次 · ' + next.name
            : '模组 · ' + next.name
      let blocked = ''
      if ('sequenceNo' in next) {
        if (old && 'sequenceNo' in old) {
          if (old.moduleId !== next.moduleId) blocked = '所属模组不同'
          else if (body(old) && !body(next)) blocked = '本机已有正文，禁止用空记录替换'
        } else if (
          current.records.some(
            (r) =>
              r.moduleId === next.moduleId &&
              ((next.link && r.link === next.link) ||
                (next.sequenceNo > 0 && next.sequenceNo === r.sequenceNo))
          )
        )
          blocked = '同一模组已存在相同场号或链接，请核对'
      }
      changes.push({
        key: table + ':' + next.id,
        title: label,
        conflict: !!old,
        left: old?.updatedAt ?? '',
        right: next.updatedAt,
        blocked
      })
    }
  }
  return changes
}
export function mergeLibrary(
  current: Library,
  pack: Travel,
  selected: string[],
  stamp = new Date().toISOString()
): Library {
  const wanted = new Set(selected)
  if (wanted.size !== selected.length) throw new Error('重复选择，请重新核对。')
  const allowed = compare(current, pack).filter((c) => !c.blocked && wanted.has(c.key))
  if (allowed.length !== wanted.size) throw new Error('差异已变化，请重新选择文件。')
  function merge<T extends { id: string; updatedAt: string }>(table: string, rows: T[], sources: T[]) {
    const out = new Map(rows.map((r) => [r.id, r]))
    for (const row of sources)
      if (wanted.has(table + ':' + row.id)) {
        const old = out.get(row.id)
        const last = Date.parse(old?.updatedAt ?? '')
        const updatedAt =
          Number.isFinite(last) && Date.parse(stamp) <= last ? new Date(last + 1).toISOString() : stamp
        out.set(row.id, old ? { ...row, updatedAt } : row)
      }
    return [...out.values()]
  }
  const nextCards = merge('characters', current.characters, pack.characters)
  const originalCards = new Map(current.characters.map((c) => [c.id, c]))
  const characters = nextCards.map((c) => {
    const original = originalCards.get(c.id)
    return original === c ? c : withLocalLinks(c, original)
  })
  // 保留本机已有模组的位置，新模组按文件内顺序追加。两台设备的首个模组通常都从 0 开始。
  const orderById = new Map(current.modules.map((m) => [m.id, m.order]))
  let lastOrder = current.modules.reduce((max, m) => Math.max(max, m.order), -1)
  const modules = merge('modules', current.modules, pack.modules).map((m) => {
    const order = orderById.get(m.id) ?? ++lastOrder
    return m.order === order ? m : { ...m, order }
  })
  const result = {
    modules,
    characters,
    records: merge('records', current.records, pack.records)
  }
  checkLinks(result)
  return result
}
export function pickExtras(pack: Travel, next: Library, existing: Extras): Extras {
  const records = new Map(next.records.map((r) => [r.id, r.moduleId])),
    cards = new Set(next.characters.map((c) => c.id))
  const marks = new Set(existing.marks.map((m) => m.id)),
    life = new Set(existing.life.map((m) => m.id))
  const sources = new Map(pack.records.map(r => [r.id, r.moduleId]))
  const incoming = pack.marks.filter((m) =>
    !marks.has(m.id) && records.get(m.recordId) === m.moduleId &&
    (!sources.has(m.recordId) || sources.get(m.recordId) === m.moduleId)
  )
  // Upgrade old excerpts against their source, then check the content actually kept on this device.
  const located = locateMarks(incoming, pack.records)
  return {
    marks: locateMarks(located, next.records),
    life: pack.life.filter((m) => !life.has(m.id) && cards.has(m.characterId))
  }
}
/** Compare selected data and the local sessions/characters that will receive private
 * notes. Cross-device order and generated update timestamps are not content changes. */
async function expectedRows(data: Library, keys: Set<string>): Promise<PendingExtras['expected']> {
  const expected: PendingExtras['expected'] = []
  for (const table of tables) {
    for (const row of data[table]) {
      const key = table + ':' + row.id
      if (!keys.has(key)) continue
      const value = comparable(row)
      // Local non-secure WebViews can lack SubtleCrypto. Keep the exact representation
      // in that case rather than weakening verification to a position or a timestamp.
      let signature = value
      if (crypto.subtle) {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
        signature = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
      }
      expected.push([key, signature])
    }
  }
  if (expected.length !== keys.size) throw new Error('合并涉及的数据已变化，请重新选择文件。')
  return expected
}

export async function mergeWithExtras(
  next: Library, selected: string[], extras: Extras, commit: () => Promise<void>
) {
  if (!extras.marks.length && !extras.life.length) return commit()
  const keys = new Set(selected)
  for (const m of extras.marks) keys.add('records:' + m.recordId)
  for (const entry of extras.life) keys.add('characters:' + entry.characterId)
  const receipt = await stageExtras(extras, await expectedRows(next, keys))
  try {
    await commit()
  } catch (error) {
    await discardExtras(receipt.id)
    throw error
  }
  try {
    await addExtras(extras, receipt.id)
  } catch {
    throw new Error('主记录已确认，但标记或经历未写入。请检查空间后重试，主记录无需再次合并。')
  }
}

export async function resumeExtras(receipt: PendingExtras, current: Library) {
  const expected = new Map(receipt.expected)
  const actual = await expectedRows(current, new Set(expected.keys()))
  if (actual.some(([key, fingerprint]) => expected.get(key) !== fingerprint))
    throw new Error('主记录未合并或已变化，已保留原有内容。请重新选择文件核对。')
  await addExtras(receipt.values, receipt.id)
}

export function undoPack(data: Library, before: SessionRecord[], after: SessionRecord[]): Travel {
  const byId = new Map(data.records.map((r) => [r.id, r]))
  if (
    !before.length ||
    before.length !== after.length ||
    after.some((row, i) => row.id !== before[i]?.id || canonical(row) !== canonical(byId.get(row.id)))
  )
    throw new Error('涉及的场次后来有改动，已保留新内容。')
  return {
    format: 'coc-journal-1',
    exportedAt: new Date().toISOString(),
    modules: [],
    characters: [],
    records: before,
    marks: [],
    life: []
  }
}
