import { expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { exportRecordTables } from '../src/shared/record-table'
import { parseImportSheet, parseImportWorkbook } from '../src/shared/table-import'
import { readTableWorkbook } from '../src/shared/table-grid'
import { validateTableImportRow } from '../src/shared/table-import'

it('应用自产 CSV 和 XLSX 往返三模组五场，前导零、日期与说明后的场次完整', () => {
  const dates = ['2026-03-03', '2026-03-10', '2025-12-31', '2024-02-29', '2026-01-01']
  const modules = ['#铁桥', '说明：海港', '尾声'].map((name, id) => ({
    id: String(id),
    name,
    playStatus: 'running',
    kps: [],
    pairs: []
  }))
  const records = dates.map((playDate, i) => ({
    id: String(i),
    moduleId: String(Math.max(0, i - 2)),
    name: i === 0 ? '00123' : '第' + i + '场',
    manualContent: i === 0 ? '00123' : '正文' + i,
    status: 'manual',
    playDate
  }))
  const snapshot = { modules, records } as unknown as Parameters<typeof exportRecordTables>[0]
  for (const format of ['csv', 'xlsx'] as const) {
    const files = exportRecordTables(snapshot, format)
    const parsed = files.flatMap((file) => parseImportWorkbook(readTableWorkbook(file.bytes, file.name)))
    expect(parsed.map((row) => row.playDate)).toEqual(dates)
    expect(parsed.map((row) => row.sessionName)).toEqual(records.map((row) => row.name))
    expect(parsed.map((row) => row.manualContent)).toEqual(records.map((row) => row.manualContent))
    expect(parsed.map((row) => row.moduleName)).toEqual(
      records.map((row) => modules[Number(row.moduleId)]!.name)
    )
  }
})
const header = ['模组名', '场次名', '手动保存内容', '跑团日期']
const bytes = new TextEncoder().encode(
  '\uFEFF' +
    header.join(',') +
    '\r\n#序幕,00123,00123,2026-03-03\r\n' +
    '说明：尾声,甲,"=1+2,第一行\n下一行",2024-02-29\r\n# 填写说明：\r\n\r\n填写说明书,乙,=1+2,2025-12-31\r\n尾声,丙,末,2026-03-10\r\n'
)

it('CSV 初次解码保留字面日期、零、引号换行和公式，说明与 # 不截尾', () => {
  const rows = parseImportWorkbook(readTableWorkbook(bytes, '说明.csv'))
  expect(rows.map((r) => [r.moduleName, r.sessionName, r.manualContent, r.playDate])).toEqual([
    ['#序幕', '00123', '00123', '2026-03-03'],
    ['说明：尾声', '甲', '=1+2,第一行\n下一行', '2024-02-29'],
    ['填写说明书', '乙', '=1+2', '2025-12-31'],
    ['尾声', '丙', '末', '2026-03-10']
  ])
})
it('仅单列的内置说明可略过，非空未知行提示工作表及位置', () => {
  expect(
    parseImportSheet('灯塔', [
      header,
      ['序幕', '甲'],
      ['#雾铃', '乙'],
      ['填写说明：'],
      ['填写说明：', '丙'],
      ['#尾声', '丁']
    ]).map((r) => r.moduleName)
  ).toEqual(['序幕', '#雾铃', '填写说明：', '#尾声'])
  expect(() => parseImportSheet('灯塔', [header, [], ['', '', '没有归属的正文']])).toThrow(/灯塔.*3.*行/)
})
it('禁止猜测旧数字串日期，非法日期不能覆盖旧文，Excel 两种日期制逐日对应', () => {
  for (const bad of ['2025-02-29', '2026-04-31', '46000', '1900-02-29', '2026-00-10', '2026-11-00'])
    expect(() => parseImportSheet('铁桥', [header, [], ['甲', '001', '新正文', bad]])).toThrow(
      /铁桥.*3.*行.*日期/
    )
  for (const date1904 of [false, true]) {
    const wb = XLSX.utils.book_new()
    wb.Workbook = { WBProps: { date1904 } }
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([header, ['甲', '乙', '丙', date1904 ? 0 : 1462]]),
      '夜班'
    )
    expect(parseImportWorkbook(wb)[0]!.playDate).toBe('1904-01-01')
  }
})
it('预览保留原始行号，手动正文仍须验证明确提供的链接', () => {
  const [row] = parseImportSheet('记录', [
    ['模组名', '场次名', '海豹链接'],
    [],
    ['甲', '乙', 'https://example.com/path']
  ])
  expect(row!.rowNumber).toBe(3)
  expect(validateTableImportRow(row!)).toBeTruthy()
  expect(validateTableImportRow({ ...row!, manualContent: '原文' })).toContain('链接')
  expect(validateTableImportRow({ ...row!, link: '', manualContent: '原文' })).toBeUndefined()
})

it('手动内容可省略链接，填写的无效链接在预校验即拒绝',()=>{
 const row={moduleName:'海岸',sessionName:'灯塔',manualContent:'手动正文',link:''} as Parameters<typeof validateTableImportRow>[0]
 expect(validateTableImportRow(row)).toBeUndefined()
 expect(validateTableImportRow({...row,link:'https://log.weizaima.com/?key=test'})).toBeUndefined()
 for(const link of ['https://log.weizaima.com/','https://invalid.example/?key=test','无效链接'])
  expect(validateTableImportRow({...row,link})).toContain('链接')
})
