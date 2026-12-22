import fs from 'node:fs'
import path from 'node:path'
import unzipper from 'unzipper'
import { vi, afterEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { FileService, type RecordExportFormat } from '../../src/main/file-service'
import { DEFAULT_FILTER_PRESET, type SessionRecord, type NormalizedLog } from '../../src/shared/types'
import { applyLogFilters, plainMessages, filterManualText } from '../../src/shared/log-filter'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { readModulePreset, saveModulePreset } from '../../src/shared/reading-state'
import { exportPreset } from '../../src/shared/ExportPreferences'

afterEach(() => vi.unstubAllGlobals())

const lines = [
  '团员 2026-04-01 10:00:00',
  '.sc 0/1D6',
  '回声 2026-04-01 10:00:01',
  '海潮退去，暮色悄然降临。',
  '<调查员甲>的理智检定结果为 D100=4/70【成功】',
  '理智变化: 70 => 68 (扣除2点)',
  '团员 2026-04-01 10:00:03',
  '.rh',
  '回声 2026-04-01 10:00:04',
  '来自群 仅供测试的群（123456789） D100=99/60【失败】',
  '团员 2026-04-01 10:00:10',
  '[CQ:reply,id=5000000001]我们还在岸边。',
  '团员 2026-04-01 10:00:11',
  '[CQ:replay,id=5000000002]',
  '团员 2026-04-01 10:00:12',
  '收尾文字'
].join('\r\n')

function assertSimple(body: string) {
  expect(body).toContain('调查员甲 · 理智检定')
  expect(body).toContain('D100=4/70（大成功）')
  expect(body).toContain('理智 70 → 68')
  expect(body).toContain('.sc 0/1D6')
  expect(body).toContain('.rh')
  expect(body).toContain('D100=99')
  expect(body).not.toMatch(/99\/60|仅供测试的群|123456789|海潮退去|CQ:repl|500000000/)
  expect(body).toContain('我们还在岸边。')
  expect(body).toContain('收尾文字')
}

function assertOriginal(body: string) {
  expect(body).toContain('海潮退去')
  expect(body).toContain('D100=4/70【成功】')
  expect(body).toContain('仅供测试的群')
  expect(body).toContain('D100=99/60【失败】')
  expect(body).toContain('我们还在岸边。')
  expect(body).not.toContain('CQ:repl')
  expect(body).not.toContain('大成功')
}

function stubPreferences() {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k)
  })
  return store
}

describe('按字段继承阅读设置，导出不回写', () => {
  it('只有选择过的模组覆盖项才优先，其他项继续跟随全局，临时导出设置用完即止', () => {
    const storage = stubPreferences()
    const global = { ...DEFAULT_FILTER_PRESET, hideSystem: true, simplifyRolls: false }
    saveModulePreset('甲', { simplifyRolls: true })
    saveModulePreset('乙', { hideTime: true })
    const snapshot = Array.from(storage.entries())
    expect(exportPreset(global, '甲')).toMatchObject({
      simplifyRolls: true,
      hideSystem: true,
      hideTime: false
    })
    expect(exportPreset(global, '乙')).toMatchObject({
      simplifyRolls: false,
      hideSystem: true,
      hideTime: true
    })
    const changed = { ...global, hideSystem: false, simplifyRolls: true }
    expect(exportPreset(changed, '乙')).toMatchObject({
      simplifyRolls: true,
      hideSystem: false,
      hideTime: true
    })
    const patch = { simplifyRolls: false, hideImages: true }
    expect(exportPreset(changed, '甲', patch)).toMatchObject({
      ...patch,
      hideStickers: true,
      hideSystem: false
    })
    expect(exportPreset(changed, '甲')).toMatchObject({
      simplifyRolls: true,
      hideImages: false,
      hideSystem: false
    })
    expect(Array.from(storage.entries())).toEqual(snapshot)
    expect(readModulePreset('乙')).toEqual({ hideTime: true })
    expect(changed).toEqual({ ...DEFAULT_FILTER_PRESET, hideSystem: false, simplifyRolls: true })
    saveModulePreset('甲')
    expect(readModulePreset('甲')).toBeUndefined()
    expect(exportPreset(global, '甲')).toMatchObject(global)
  })
})

function workspace() {
  const temp = path.resolve(import.meta.dirname, '../../work')
  fs.mkdirSync(temp, { recursive: true })
  const root = fs.mkdtempSync(path.join(temp, 'reading-export-120-'))
  const db = new AppDatabase(path.join(root, 'data', 'qa.db'))
  db.initialize()
  const repo = new AppRepository(db, path.join(root, 'archive'))
  const printed: string[] = []
  const service = new FileService(repo, async (html) => {
    printed.push(html)
    return Buffer.from('%PDF-print-input-test')
  })
  const group = repo.createModule({ name: '公开测试模组', playStatus: 'running' })
  const record = repo.createRecord({ moduleId: group.id, manualContent: lines, manualFormat: 'qq' })
  const global = repo.updateSettings({
    filterPreset: { hideSystem: true, simplifyRolls: false }
  }).filterPreset
  const read = async (file: string, format: RecordExportFormat) => {
    expect(path.resolve(file).startsWith(root + path.sep)).toBe(true)
    const data = fs.readFileSync(file)
    if (format === 'pdf') {
      expect(data.toString()).toBe('%PDF-print-input-test')
      expect(printed.length).toBe(1)
      return printed.shift()!
    }
    if (format === 'docx') {
      const archive = await unzipper.Open.buffer(data)
      const doc = await archive.files.find((file) => file.path === 'word/document.xml')!.buffer()
      return doc.toString('utf8')
    }
    return data.toString('utf8')
  }
  return { db, repo, group, record, global, service, read }
}

describe('桌面归档的实际文件及 PDF 打印输入', () => {
  it.each(['txt', 'doc', 'dialogue-doc', 'docx', 'pdf'] as const)(
    '%s 模组设置、单次覆盖和批量保存隔离',
    async (format) => {
      stubPreferences()
      const { db, repo, group, record, global, service, read } = workspace()
      try {
        const before = JSON.stringify(repo.findRecord(record.id))
        expect(global).toMatchObject({ simplifyRolls: false, hideSystem: true })
        saveModulePreset(group.id, { simplifyRolls: true })
        const one = await service.exportRecord(record.id, format, exportPreset(global, group.id))
        assertSimple(await read(one.path, format))
        const override = exportPreset(global, group.id, { simplifyRolls: false })
        const original = await service.exportRecord(record.id, format, override)
        assertOriginal(await read(original.path, format))
        const batch = await service.batchExport([record.id], format, exportPreset(global, group.id))
        expect(batch.results[0]?.state).toBe('success')
        const path = repo
          .archiveEntriesFor('record', record.id)
          .find((f) => f.id !== one.id && f.id !== original.id)!.path
        assertSimple(await read(path, format))
        expect(repo.getSettings().filterPreset).toEqual(global)
        expect(readModulePreset(group.id)).toEqual({ simplifyRolls: true })
        expect(JSON.stringify(repo.findRecord(record.id))).toBe(before)
      } finally {
        db.close()
      }
    }
  )

  it.each(['txt', 'docx', 'pdf'] as const)('合成 %s 跨场不串掉暗骰状态', async (format) => {
    const { db, repo, group, record, service, read } = workspace()
    try {
      const endsHidden = repo.createRecord({
        moduleId: group.id,
        manualContent: '.rh',
        manualFormat: 'plain'
      })
      const more = repo.createRecord({
        moduleId: group.id,
        manualContent: 'D100=2/60 成功\n末场末条',
        manualFormat: 'plain'
      })
      const merged = await service.exportCombined([record.id, endsHidden.id, more.id], format, {
        simplifyRolls: true
      })
      expect(merged.failed).toHaveLength(0)
      expect(merged.included).toHaveLength(3)
      const body = await read(merged.entry.path, format)
      assertSimple(body)
      expect(body).toContain('D100=2/60（大成功）')
      expect(body).toContain('末场末条')
    } finally {
      db.close()
    }
  })

  it('原始 JSON 始终保持完整原始消息和内部标记，不随导出过滤变化', async () => {
    const { db, record, service, read } = workspace()
    try {
      const file = await service.exportRecord(record.id, 'raw', {
        simplifyRolls: true,
        hideDiceCommands: true,
        hideSystem: true
      })
      const source = await read(file.path, 'raw')
      expect(JSON.parse(source)).toEqual(record.rawContent)
      expect(source).toContain('[CQ:reply,id=5000000001]')
      expect(source).toContain('仅供测试的群')
      expect(source).toContain('.rh')
    } finally {
      db.close()
    }
  })
})

describe('拆开发送的暗骰提示与回复前缀', () => {
  it.each([
    ['.rh', '来自群 海港（123456789）', 'D100=99/80'],
    ['.rh', '<甲>进行了一次暗骰', '来自群 海港（123456789） D100=2/80'],
    ['[CQ:replay,id=44].rh', '来自群 海港（123456789） D100=1/80'],
    ['【cq：reply，id=44】.rh', '来自群 海港（123456789） D100=5/80'],
    ['&#91;CQ:reply&#44;id=44&#93;.rh', '来自群 海港（123456789） D100=100/80']
  ])('简化时隐藏群信息，报告跳过暗骰并保留下一个明骰 %s %s', (...parts) => {
    const secret = (parts.join('\n').match(/D100=\d+/) ?? [])[0]!
    const texts = [...parts, '.ra 侦查', 'D100=96/50 失败', '正常发言']
    const rawContent: NormalizedLog = {
      parserVersion: 2,
      messages: texts.map((text, index) => ({
        id: String(index),
        order: index,
        type: 'text',
        displayName: text.startsWith('.') ? '调查员' : '回声',
        text,
        images: [],
        isDiceCommand: text.startsWith('.'),
        isOffTopic: false
      }))
    }
    const preset = { ...DEFAULT_FILTER_PRESET, simplifyRolls: true, hideSystem: true }
    const manualContent = texts.join('\r\n')
    for (const rows of [applyLogFilters(rawContent, preset), plainMessages(manualContent, preset)]) {
      const values = rows.map((m) => m.text)
      expect(values).toContain('.rh')
      expect(values).toContain(secret)
      expect(values).toContain('正常发言')
      expect(values.join('\n')).toContain('D100=96/50（大失败）')
      expect(values.join('\n')).not.toMatch(/海港|123456789|CQ:|\/80|进行了一次暗骰/)
    }
    expect(filterManualText(manualContent, preset)).not.toMatch(/海港|123456789|CQ:|\/80|进行了一次暗骰/)
    for (const source of [{ rawContent }, { manualContent }]) {
      const stats = emptyStats()
      countRecord(stats, source as SessionRecord)
      expect(stats).toMatchObject({ total: 1, success: 0, failure: 1 })
    }
    expect(applyLogFilters(rawContent, DEFAULT_FILTER_PRESET).map((m) => m.text)).toEqual(texts)
  })
})
