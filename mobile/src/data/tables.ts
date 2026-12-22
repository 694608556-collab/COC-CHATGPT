import { manualDigest, manualConflict, type TableBaseline, verifyTableReplacement } from './table-manual'
import { readWorkbookGrid } from '../../../src/shared/table-grid'
import { detectCharacterSheets, importCharacterFromSheet } from '../../../src/shared/character-template'
import { parseImportSheet, mergeImportedParticipants, type TableSheetStats } from '../../../src/shared/table-import'
import type { MobileSnapshot } from './types'
import type { SessionRecord, ModuleRecord } from '../../../src/shared/types'
import { previewBackup } from './backup'
import { parseSeaLogUrl } from './sea-parser'

export interface TablePreview {
  sheets?: TableSheetStats[]
  lease?: string
  next: MobileSnapshot
  names: string[]
  warnings: string[]
  /** 预览中将覆盖更新的唯一同名手动场次数；确认前不写入。 */
  updated: number
}
export async function importTable(
  current: TableBaseline,
  bytes: Uint8Array,
  name: string,
  kind: 'records' | 'characters'
): Promise<TablePreview> {
  const workbook = readWorkbookGrid(bytes, name, kind)
  const { protectedManual, ...snapshot } = current
  const protectedById = new Map(protectedManual)
  const next: MobileSnapshot = JSON.parse(JSON.stringify(snapshot))
  let updated = 0
  const names: string[] = []
  const sheets: TableSheetStats[] = []
  const warnings: string[] = workbook.sheets.flatMap((s) => (s.skippedReason ? [s.skippedReason] : []))
  if (kind === 'characters') {
    for (const found of detectCharacterSheets(workbook)) {
      if (!Object.keys(found.mapping).length) {
        warnings.push(found.sheetName + '：没有识别到角色字段，已跳过。')
        continue
      }
      const sheet = workbook.sheets.find((s) => s.name === found.sheetName)!
      const card = importCharacterFromSheet(
        sheet,
        found.edition,
        found.mapping,
        undefined,
        found.skillHeaderRow
      )
      if (!card.basic.name) card.basic.name = found.sheetName
      next.characters.push(card)
      names.push(card.basic.name)
      warnings.push(...found.warnings.map((w) => found.sheetName + '：' + w))
    }
  } else {
    // 索引仅引用独立预览副本；新增行立即登记，保持同一文件内去重与计数语义。
    const modulesByName = new Map<string, ModuleRecord>()
    const counts = new Map<string, number>()
    const links = new Map<string, Set<string>>()
    const manualNames = new Map<string, SessionRecord[]>()
    const duplicatedModules = new Set<string>()
    for (const module of next.modules)
      if (!modulesByName.has(module.name)) modulesByName.set(module.name, module)
      else duplicatedModules.add(module.name)
    /** 将预览场次加入索引；同名手动场次保留全部候选，禁止歧义覆盖。
     * @param record 预览副本中的场次。
     * @returns 无返回值。
     */
    function indexRecord(record: SessionRecord): void {
      counts.set(record.moduleId, (counts.get(record.moduleId) ?? 0) + 1)
      if (record.link) {
        let existing = links.get(record.moduleId)
        if (!existing) links.set(record.moduleId, (existing = new Set()))
        existing.add(record.link)
      }
      const key = JSON.stringify([record.moduleId, record.name])
      const rows = manualNames.get(key)
      if (rows) rows.push(record)
      else manualNames.set(key, [record])
    }
    for (const record of next.records) indexRecord(record)
    for (const row of workbook.sheets.flatMap((sheet) => {
      const stats = {sheet: sheet.name, blanks: 0, notes: 0, candidates: 0, beforeHeader: 0, hasHeader: false}
      sheets.push(stats)
      return parseImportSheet(sheet.name, sheet.rows, {...sheet, stats})
    })) {
      if (!row.moduleName) throw new Error(row.sheet + ' 缺少模组名，请补齐后重新导入。')
      if (row.link) parseSeaLogUrl(row.link)
      if (duplicatedModules.delete(row.moduleName))
        warnings.push(row.moduleName + '：存在同名模组，将按列表中第一个模组导入。')
      let module = modulesByName.get(row.moduleName)
      const date = new Date().toISOString()
      if (!module) {
        module = {
          id: crypto.randomUUID(),
          name: row.moduleName,
          playStatus: row.playStatus ?? 'not_started',
          kps: row.kps,
          pairs: row.pairs,
          order: next.modules.length,
          collapsed: false,
          createdAt: date,
          updatedAt: date
        }
        next.modules.push(module)
        modulesByName.set(module.name, module)
      } else Object.assign(module, mergeImportedParticipants(module, { kps: row.kps, pairs: row.pairs }))
      const manual = Boolean(row.manualContent?.trim())
      const dateOnly = !manual && !row.link && !!row.playDate
      const candidates = (manual || dateOnly) && row.sessionName
        ? manualNames.get(JSON.stringify([module.id, row.sessionName])) ?? [] : []
      if (candidates.length > 1) {
        if (dateOnly) throw new Error(row.sessionName + '：存在多个同名场次，无法单独更新日期。')
        warnings.push(row.sessionName + '：存在多个同名场次，保留原文并另存为新场次。')
      }
      if (candidates.length === 1) {
        const existing = candidates[0]!
        if (existing.sourceType !== 'manual' || (row.link && row.link !== existing.link))
          throw new Error(row.sessionName + '：同名场次为在线来源或来源不同，请先核对。')
        if (manual && existing.manualContent !== row.manualContent) {
          const protectedDigest = protectedById.get(existing.id)
          if (protectedDigest !== undefined && (protectedDigest === null || protectedDigest !== manualDigest(row.manualContent!)))
            manualConflict(existing.name)
          verifyTableReplacement(existing, row.manualContent!)
          existing.manualContent = row.manualContent
          delete existing.rawContent
        }
        if (manual || existing.playDate !== row.playDate || existing.dateSource !== 'manual')
          existing.updatedAt = date
        if (row.playDate) {
          existing.playDate = row.playDate
          existing.dateSource = 'manual'
        }
        updated++
        names.push(module.name + ' / ' + existing.name)
        warnings.push(existing.name + '：将更新已有同名手动场次' + (manual ? '正文' : '日期') + '，确认后生效。')
        continue
      }
      if (row.link && links.get(module.id)?.has(row.link)) {
        warnings.push(row.sessionName + '：来源已存在，已跳过。')
        continue
      }
      const count = counts.get(module.id) ?? 0
      const record = {
        id: crypto.randomUUID(),
        moduleId: module.id,
        name: row.sessionName || '第' + (count + 1) + '场',
        sequenceNo: count + 1,
        link: row.link || undefined,
        sourceType: row.link && !manual ? ('online' as const) : ('manual' as const),
        status: row.link && !manual ? ('pending' as const) : ('manual' as const),
        dateSource: row.playDate ? ('manual' as const) : ('none' as const),
        playDate: row.playDate || undefined,
        manualContent: manual ? row.manualContent : row.link ? undefined : '',
        order: count,
        createdAt: date,
        updatedAt: date
      }
      next.records.push(record)
      indexRecord(record)
      names.push(module.name + ' / ' + record.name)
    }
  }
  if (!names.length) throw new Error('没有可新增的有效数据。')
  next.exportedAt = new Date().toISOString()
  return {
    next: (await previewBackup(new TextEncoder().encode(JSON.stringify(next)))).snapshot,
    names,
    ...(sheets.length ? {sheets} : {}),
    updated,
    warnings
  }
}
