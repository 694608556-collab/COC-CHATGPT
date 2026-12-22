import { vi, afterEach, describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import { DEFAULT_FILTER_PRESET, type SessionRecord, type NormalizedLog } from '../../../src/shared/types'
import { applyLogFilters, plainMessages, filterManualText } from '../../../src/shared/log-filter'
import { countRecord, emptyStats } from '../../../src/shared/insights'
import { readModulePreset, saveModulePreset } from '../../../src/shared/reading-state'
import { exportPreset } from '../../../src/shared/ExportPreferences'
import { parseManual } from '../../../src/shared/logbook'
import { searchSample } from '../dev/sample'
import { createExport } from './export'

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

describe('移动端实际导出文件中的判定描述与隐私', () => {
  it.each(['txt', 'doc', 'dialogue-doc', 'docx'] as const)(
    '%s 保存完整正文，单次切换不回写',
    async (format) => {
      stubPreferences()
      const sample = searchSample()
      const group = sample.modules[0]!
      const rawContent = parseManual(lines, 'qq').log!
      const record = { ...sample.records[1]!, manualContent: lines, rawContent }
      const previous = JSON.stringify(record)
      const base = { ...DEFAULT_FILTER_PRESET, hideSystem: true }
      saveModulePreset(group.id, { simplifyRolls: true })
      const bytes = async (simplify?: boolean, combined = false) => {
        const patch = simplify === undefined ? {} : { simplifyRolls: simplify }
        const filters = exportPreset(base, group.id, patch)
        const file = await createExport(group, [record], filters, format, combined)
        return new TextDecoder().decode(
          format === 'docx' ? unzipSync(file.bytes)['word/document.xml']! : file.bytes
        )
      }
      assertSimple(await bytes())
      assertOriginal(await bytes(false))
      assertSimple(await bytes(undefined, true))
      expect(readModulePreset(group.id)).toEqual({ simplifyRolls: true })
      expect(JSON.stringify(record)).toBe(previous)
    }
  )

  it('原始 JSON 永远保留全文和标记，包括导出前指定的过滤项', async () => {
    const sample = searchSample()
    const group = sample.modules[0]!,
      rawContent = parseManual(lines, 'qq').log!
    const record = { ...sample.records[1]!, manualContent: lines, rawContent }
    const filters = {
      ...DEFAULT_FILTER_PRESET,
      hideSystem: true,
      simplifyRolls: true,
      hideDiceCommands: true
    }
    const file = await createExport(group, [record], filters, 'raw')
    const source = new TextDecoder().decode(file.bytes)
    expect(JSON.parse(source)).toEqual(rawContent)
    expect(source).toContain('[CQ:reply,id=5000000001]')
    expect(source).toContain('仅供测试的群')
    expect(source).toContain('.rh')
    const joined = await createExport(group, [record], filters, 'raw', true)
    expect(JSON.parse(new TextDecoder().decode(joined.bytes))).toEqual([{ record, log: rawContent }])
  })

  it.each(['txt', 'doc', 'dialogue-doc', 'docx'] as const)(
    '未解析的普通文本 %s 也过滤回复标记、保留正文',
    async (format) => {
      const sample = searchSample()
      const record = {
        ...sample.records[1]!,
        manualContent: '[CQ:reply,id=90000]文字A\r\n.rh\r\n来自群 测试群（987654321） D100=100/45\r\n结尾B'
      }
      const filters = { ...DEFAULT_FILTER_PRESET, hideSystem: true, simplifyRolls: true }
      const file = await createExport(sample.modules[0]!, [record], filters, format)
      const text = new TextDecoder().decode(
        format === 'docx' ? unzipSync(file.bytes)['word/document.xml']! : file.bytes
      )
      expect(text).toContain('文字A')
      expect(text).toContain('D100=100')
      expect(text).toContain('结尾B')
      expect(text).not.toMatch(/CQ:reply|测试群|987654321|100\/45/)
      expect(record.manualContent).toContain('987654321')
    }
  )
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
