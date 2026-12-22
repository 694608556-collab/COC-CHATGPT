import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '../shared/errors'
import { hasLogEdits } from '../shared/logbook-identity'
import {
  isDateOnlyRow,
  mergeImportedParticipants,
  validateTableImportRow,
  type ImportedParticipants,
  type TableImportRow,
  type TableImportOutcome
} from '../shared/table-import'
import type { ModuleRecord, ModulePlayStatus } from '../shared/types'
import type { AppDatabase } from './database'
import type { AppRepository } from './repository'

type Row = {
  id: string
  name: string
  link?: string
  source_type: string
  updated_at: string
  manual: number
}
type Action = { row: TableImportRow; previous?: Row }
type Group = {
  name: string
  existing?: ModuleRecord
  playStatus?: ModulePlayStatus
  people: ImportedParticipants
  actions: Action[]
  prior: Row[]
  byName: Map<string, Row[]>
  byLink: Map<string, Row[]>
  inputNames: Map<string, number>
  inputLinks: Set<string>
}
function error(message: string): never {
  throw new AppError('TABLE_IMPORT', 'IMPORT', message)
}
function index(map: Map<string, Row[]>, key: string, row: Row) {
  const entries = map.get(key) ?? []
  entries.push(row)
  map.set(key, entries)
}
function position(row: TableImportRow) {
  return row.sheet + (row.rowNumber ? ' 第 ' + row.rowNumber + ' 行' : '') + '（' + row.sessionName + '）'
}

/** A preview contains no provisional rows. Rebuild the plan inside the same transaction as its writes.
 * Only remember a single-use token and digest. The renderer cannot authorize different rows with it. */
export class TableImportService {
  private last?: { token: string; digest: string }
  constructor(
    private readonly database: AppDatabase,
    private readonly repo: AppRepository
  ) {}

  preview(rows: TableImportRow[]) {
    this.last = undefined
    const { result, digest } = this.plan(rows)
    const token = randomUUID()
    this.last = { token, digest }
    return { ...result, token }
  }

  commit(rows: TableImportRow[], token: string): TableImportOutcome {
    const pending = this.last
    if (!pending || pending.token !== token) error('导入预览已失效，请重新选择表格。')
    this.last = undefined
    return this.database.transaction(() => {
      const { result, digest, groups } = this.plan(rows)
      if (pending.digest !== digest) error('预览后表格或本机数据已变化，请重新预览。')
      for (const group of groups.values()) {
        if (!group.actions.length) continue
        const old = group.existing
        const module =
          old ??
          this.repo.createModule({
            name: group.name,
            playStatus: group.playStatus ?? 'not_started',
            ...group.people
          })
        if (
          old &&
          (JSON.stringify(old.kps) !== JSON.stringify(group.people.kps) ||
            JSON.stringify(old.pairs) !== JSON.stringify(group.people.pairs))
        )
          this.repo.updateModule(old.id, group.people)
        for (const { row, previous } of group.actions) {
          const patch = {
            name: row.sessionName,
            ...(row.manualContent?.trim() ? { manualContent: row.manualContent } : {}),
            ...(row.playDate ? { playDate: row.playDate, dateSource: 'manual' as const } : {})
          }
          if (previous) {
            this.repo.updateRecord(previous.id, { ...patch, expectedUpdatedAt: previous.updated_at })
            if (!previous.manual) this.repo.resetRecordProbeState(previous.id, true)
          } else {
            this.repo.createRecord({ ...patch, moduleId: module.id, link: row.link })
          }
        }
        this.repo.realignModuleSequences(module.id)
      }
      return result
    })
  }

  private plan(rows: TableImportRow[]) {
    if (!rows.length) error('表格中没有可导入的场次。')
    const sql = this.database.connection
    const modules = new Map(
      sql
        .prepare('SELECT id,name FROM modules ORDER BY sort_order,id')
        .all()
        .map((m) => [String(m.name).toLowerCase(), String(m.id)])
    )
    const existingRows = sql.prepare(
      'SELECT id,name,link,source_type,updated_at,sequence_no,sort_order,play_date,date_source,manual_content IS NOT NULL AS manual FROM records WHERE module_id=? ORDER BY sort_order,id'
    )
    const hash = createHash('sha256')
    const groups = new Map<string, Group>()
    const sheets = new Map<string, { sheet: string; records: number; updated: number; skipped: number }>()
    const result: TableImportOutcome = {
      modules: 0,
      records: 0,
      updated: 0,
      skipped: 0,
      newModules: [],
      bySheet: [],
      warnings: []
    }
    for (const row of rows) {
      const reason = validateTableImportRow(row, true)
      if (reason) error(position(row) + '，' + reason)
      hash.update(JSON.stringify(row)).update('\n')
      const name = row.moduleName.trim()
      const key = name.toLowerCase()
      let group = groups.get(key)
      if (!group) {
        const id = modules.get(key)
        const existing = id ? this.repo.findModule(id) : undefined
        const prior = id ? (existingRows.all(id) as unknown as Row[]) : []
        group = {
          name,
          existing,
          prior,
          byName: new Map(),
          byLink: new Map(),
          inputNames: new Map(),
          inputLinks: new Set(),
          people: { kps: existing?.kps ?? [], pairs: existing?.pairs ?? [] },
          actions: []
        }
        for (const item of prior) {
          index(group.byName, item.name, item)
          if (item.link) index(group.byLink, item.link, item)
        }
        hash.update(JSON.stringify([existing, prior])).update('\n')
        groups.set(key, group)
      }
      if (row.manualContent?.trim() || isDateOnlyRow(row))
        group.inputNames.set(row.sessionName, (group.inputNames.get(row.sessionName) ?? 0) + 1)
    }
    for (const row of rows) {
      const group = groups.get(row.moduleName.trim().toLowerCase())!
      const sheet = sheets.get(row.sheet) ?? { sheet: row.sheet, records: 0, updated: 0, skipped: 0 }
      sheets.set(row.sheet, sheet)
      const dateOnly = isDateOnlyRow(row)
      const manual = dateOnly || !!row.manualContent?.trim()
      const prior = manual
        ? (group.byName.get(row.sessionName) ?? []).filter((m) => !row.link || m.link === row.link)
        : (group.byLink.get(row.link) ?? [])
      const skip = (reason: string) => {
        result.skipped++
        sheet.skipped++
        result.warnings.push(position(row) + '，' + reason + '，已跳过。')
      }
      if (
        prior.some((m) =>
          manual ? !m.manual || m.source_type !== 'manual' : m.manual || m.source_type !== 'online'
        )
      ) {
        skip('与原场次的正文来源不同')
        continue
      }
      if (!manual && (prior.length > 1 || group.inputLinks.has(row.link))) {
        skip('链接重复，无法唯一确认场次')
        continue
      }
      const ambiguous = manual && (prior.length > 1 || (group.inputNames.get(row.sessionName) ?? 0) > 1)
      if (dateOnly && (ambiguous || prior.length !== 1)) {
        skip('仅更新日期时，需要能唯一确定本机的同名手动场次')
        continue
      }
      const previous = ambiguous ? undefined : prior[0]
      if (ambiguous) result.warnings.push(position(row) + '，同名场次有多个，保留原文并另存为新场次。')
      if (previous && manual && !dateOnly) {
        const saved = this.repo.findRecord(previous.id)
        if (saved.manualContent !== row.manualContent && hasLogEdits(saved)) {
          skip('原记录已有本地整理或编辑')
          continue
        }
      }
      if (!manual) group.inputLinks.add(row.link)
      if (!group.existing && !group.actions.length) {
        result.modules++
        result.newModules.push(group.name)
      }
      group.playStatus ??= row.playStatus
      if (!dateOnly) group.people = mergeImportedParticipants(group.people, row)
      if (group.people.kps.length > 100 || group.people.pairs.length > 500)
        error(position(row) + '，合并后的参与者数量超出可保存范围。')
      group.actions.push({ row, previous })
      if (previous) {
        result.updated++
        sheet.updated++
      } else {
        result.records++
        sheet.records++
      }
    }
    result.bySheet = [...sheets.values()]
    hash.update(JSON.stringify(result))
    return { result, digest: hash.digest('hex'), groups }
  }
}
