import { expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { exportRecordTables } from '../../../src/shared/record-table'
import { parseImportSheet, parseImportWorkbook, validateTableImportRow } from '../../../src/shared/table-import'
import { readTableWorkbook } from '../../../src/shared/table-grid'
import { createHash } from 'node:crypto'
import { strFromU8, unzipSync } from 'fflate'
import { prepareManual, applyLogAction } from '../../../src/shared/logbook'
import { searchSample } from '../dev/sample'
import { importTable } from './tables'
import { readTableGridStream } from './table-grid-stream'
import { tablePreviewBaseline, restoreTableBodies, mergeTableImport } from './table-preview'
import { applyTableDelta, createTableDelta } from './table-delta'
import { asLog, createExport } from './export'
import { mergeRecordContent } from './deferred-records'
import { recordMessages } from './search'
import { performTableStreamJob } from './table-stream-job'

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

it('逐表预览对账，按原始表头和场次定位仅受影响的旧缓存，跨行 CRLF 原样保留', async () => {
  const input = new TextEncoder().encode(
    'sep=;\r\n' +
      header.join(';') +
      '\r\n#雾铃;00123;"首句；""引号""\r\n第二句";2025-12-31\r\n# 填写说明：\r\n\r\n尾声;丙;末;2026-03-10'
  )
  vi.stubGlobal('location', new URL('https://localhost/'))
  vi.stubGlobal('fetch', async () => new Response(input.buffer))
  const parts: Uint8Array[] = []
  try {
    const proof = await performTableStreamJob(
      {
        source: {
          bytes: input.length,
          sha256: createHash('sha256').update(input).digest('hex'),
          url: 'https://localhost/_capacitor_file_/public.csv'
        },
        name: 'public.csv',
        format: 'csv',
        kind: 'records',
        maximumStageBytes: 8 * 1024 * 1024,
        cachedNames: [
          ['#雾铃', '00123', 'hit'],
          ['序幕', '甲', 'miss']
        ]
      },
      async (key, data) => {
        if (key === 'candidate') parts.push(data)
      },
      async () => {
        throw new Error('unexpected')
      }
    )
    expect(proof.sheets).toMatchObject([{ candidates: 2, blanks: 1, notes: 1, hasHeader: true }])
    expect(proof.invalidated).toEqual(['hit'])
    const values = Buffer.concat(parts)
      .toString('utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line.slice(1)).value)
    expect(values[0]).toMatchObject({
      moduleName: '#雾铃',
      sessionName: '00123',
      manualContent: '首句；"引号"\r\n第二句',
      playDate: '2025-12-31'
    })
    expect(values[1]).toMatchObject({ moduleName: '尾声', sessionName: '丙' })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('一字节分块流式 CSV 同样保留前导零、公式和跨块正文', async () => {
  const rows: unknown[][] = []
  await readTableGridStream({
    literalCsv: true,
    name: '分块.csv',
    format: 'csv',
    async *source() {
      for (const value of bytes) yield new Uint8Array([value])
    },
    expectedSource: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
    maximumExpandedBytes: 16 * 1024 * 1024,
    writeString() {},
    readString() {
      throw new Error('unexpected')
    },
    onSheetStart() {},
    onSheetEnd() {},
    onRow(row) {
      rows.push(row.values)
    }
  })
  expect(rows[1]).toEqual(['#序幕', '00123', '00123', '2026-03-03'])
  const parsed = parseImportSheet('流式', rows)
  expect(parsed.map((r) => r.manualContent)).toEqual(['00123', '=1+2,第一行\n下一行', '=1+2', '末'])
})

const old = '钥匙压在三号车票下面。'
it('原生预读与分块 XLSX 在 1904 日历中相同，真正的日期按单元格表示处理', async () => {
  const wb = XLSX.utils.book_new()
  wb.Workbook = { WBProps: { date1904: true } }
  const data: Array<Array<string | number>> = [
    header,
    ['#雾铃', '00123', '00123', 0],
    ['尾声', '乙', '结尾', 1]
  ]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), '夜班')
  const input = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }))
  const source = {
    bytes: input.length,
    sha256: createHash('sha256').update(input).digest('hex'),
    url: 'https://localhost/_capacitor_file_/public.xlsx'
  }
  const rows = data.map((values, index) => ({
    index,
    cells: values.map((value, c) => [
      XLSX.utils.encode_cell({ r: index, c }),
      typeof value === 'number' ? 'n' : 'str',
      String(value),
      '',
      '',
      false
    ])
  }))
  const payload = {
    version: 1,
    supported: true,
    projection: 'records',
    compact: true,
    stringCount: 0,
    strings: {},
    validatedCells: 12,
    date1904: true,
    sheets: [{ name: '夜班', order: 0, mergedRanges: [], rows }]
  }
  vi.stubGlobal('location', new URL('https://localhost/'))
  vi.stubGlobal('fetch', async () => new Response(input.buffer))
  try {
    for (const kernel of [undefined, { source, payloadJson: JSON.stringify(payload) }]) {
      const parts: Uint8Array[] = []
      await performTableStreamJob(
        {
          source,
          name: 'public.xlsx',
          format: 'xlsx',
          kind: 'records',
          maximumStageBytes: 8 * 1024 * 1024,
          recordsKernel: kernel
        },
        async (key, chunk) => {
          if (key === 'candidate') parts.push(chunk)
        },
        async () => {
          throw new Error('unexpected')
        }
      )
      const values = Buffer.concat(parts)
        .toString('utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line.slice(1)).value)
      expect(values.map((row) => row.playDate)).toEqual(['1904-01-01', '1904-01-02'])
      expect(values.map((row) => row.moduleName)).toEqual(['#雾铃', '尾声'])
    }
  } finally {
    vi.unstubAllGlobals()
  }
})
const fresh = '只此一段：全新正文。'
const qq =
  '海风: 01-01 18:02:05\r\n' +
  old +
  '\r\n海风: 01-01 18:02:09\r\n好\r\n塔(88992): 01-01 18:02:30\r\nD100=1/70'
function sample() {
  const data = searchSample()
  data.modules[0]!.name = '铁桥'
  data.records[1] = prepareManual(
    {
      ...data.records[1]!,
      moduleId: data.modules[0]!.id,
      name: '箱子',
      rawContent: undefined,
      manualContent: qq,
      playDate: '2026-03-01',
      dateSource: 'manual'
    },
    'qq'
  )
  return data
}
function replace(data: ReturnType<typeof sample>, text: string, date = '') {
  const bytes = new TextEncoder().encode(
    header.join(',') + '\n铁桥,箱子,"' + text.replace(/"/g, '""') + '",' + date
  )
  return importTable(data, bytes, '覆盖.csv', 'records')
}
it('合成原文、简版 TXT 与 DOCX 的两场标题对应两份日期', async () => {
  const data = sample()
  const records = ['2026-05-05', '2026-03-10'].map((playDate, i) => ({
    ...data.records[1]!,
    id: 'd' + i,
    name: '夜班' + i,
    playDate
  }))
  for (const simplifyRolls of [false, true])
    for (const format of ['txt', 'docx'] as const) {
      const file = await createExport(
        data.modules[0]!,
        records,
        { ...data.settings.filterPreset, simplifyRolls },
        format,
        true
      )
      const text = strFromU8(format === 'txt' ? file.bytes : unzipSync(file.bytes)['word/document.xml']!)
      expect(text).toContain('夜班0 · 2026-05-05')
      expect(text).toContain('夜班1 · 2026-03-10')
      expect(text).not.toContain('夜班0 · 2026-03-10')
    }
})
it('同名手动替换在兼容、延迟恢复及差量确认中清除旧解析，旧草稿及其余记录保持完整', async () => {
  const data = sample(),
    original = JSON.stringify(data)
  const full = await replace(data, fresh)
  const baseline = tablePreviewBaseline(data)
  const preview = await replace(baseline, fresh)
  const delta = createTableDelta(baseline, preview.next)
  for (const result of [
    full.next,
    restoreTableBodies(preview.next, data),
    mergeTableImport(preview.next, data),
    applyTableDelta(delta, data, preview.next.exportedAt)
  ]) {
    const record = result.records[1]!
    expect(result.records).toHaveLength(data.records.length)
    expect(record.manualContent).toBe(fresh)
    expect(record.playDate).toBe('2026-03-01')
    expect(JSON.stringify(asLog(record))).not.toContain(old)
    expect(asLog(record).messages[0]!.text).toBe(fresh)
    expect(result.records[0]).toEqual(data.records[0])
    for (const format of ['txt', 'docx'] as const) {
      const file = await createExport(data.modules[0]!, [record], data.settings.filterPreset, format, true)
      const body = strFromU8(format === 'txt' ? file.bytes : unzipSync(file.bytes)['word/document.xml']!)
      expect(body).not.toContain(old)
      expect(body).toContain(fresh)
      expect(body).toContain('2026-03-01')
    }
  }
  expect(JSON.stringify(data)).toBe(original)
})
it('同文、只改日期不遗失原解析，替换为 QQ 时重建昵称', async () => {
  const data = sample()
  for (const body of [qq, '']) {
    const baseline = tablePreviewBaseline(data)
    const preview = await replace(baseline, body, '2024-02-29')
    const out = applyTableDelta(createTableDelta(baseline, preview.next), data, preview.next.exportedAt)
    expect(out.records).toHaveLength(data.records.length)
    expect(out.records[1]!.playDate).toBe('2024-02-29')
    expect(out.records[1]!.rawContent).toEqual(data.records[1]!.rawContent)
    expect(out.records[1]!.manualContent).toBe(qq)
  }
  const changed = await replace(data, qq.replace(old, fresh).replaceAll('海风', '微风'))
  expect(asLog(changed.next.records[1]!).messages[0]).toMatchObject({ displayName: '微风', text: fresh })
  const stored = changed.next.records[1]!
  const loaded = mergeRecordContent(
    tablePreviewBaseline(changed.next),
    { ...changed.next, records: [stored] },
    [stored.id]
  )
  expect(loaded.records[1]!.rawContent?.messages[0]).toMatchObject({ displayName: '微风', text: fresh })
  expect(recordMessages(stored, data.settings.filterPreset)[0]!.text).toBe(fresh)
  expect(stored.rawContent).toBeUndefined()
})
it('重名、有编辑痕迹和在线记录禁止自动替换，延迟加载确认再验旧稿', async () => {
  const edited = sample()
  edited.records[1] = applyLogAction([edited.records[1]!], edited.records[1]!.id, {
    kind: 'rename',
    key: 'name:海风',
    name: '本地化名',
    scope: 'session',
    role: 'PC'
  })[0]!
  await expect(replace(tablePreviewBaseline(edited), fresh)).rejects.toThrow('本地编辑')
  // An older/deferred preview can lack the edit marker. The final merge must still reject it.
  const preview = await replace(tablePreviewBaseline(edited, false), fresh)
  expect(() => mergeTableImport(preview.next, edited)).toThrow()
  const ambiguous = sample()
  ambiguous.records.push({ ...ambiguous.records[1]!, id: 'duplicate', order: 2, sequenceNo: 3 })
  const online = sample()
  online.records[1] = { ...online.records[0]!, id: 'another', name: '箱子', order: 1, sequenceNo: 2 }
  const standalone = await replace(ambiguous, fresh)
  expect(standalone.updated).toBe(0)
  expect(standalone.warnings.join(' ')).toContain('同名')
  expect(standalone.next.records.slice(0, -1)).toEqual(ambiguous.records)
  expect(standalone.next.records.at(-1)!.manualContent).toBe(fresh)
  await expect(replace(ambiguous, '', '2026-03-10')).rejects.toThrow('同名')
  for (const data of [online, edited]) {
    const original = JSON.stringify(data)
    await expect(replace(data, fresh)).rejects.toThrow(/重名|同名|修改|编辑|在线|整理/)
    expect(JSON.stringify(data)).toBe(original)
  }
})

it('单场 DOCX 也有日期，合并无日期 TXT 不悬挂分隔符', async () => {
 const data=sample()
 const one=data.records[1]!
 for (const simplifyRolls of [true,false]) {
  const filter={...data.settings.filterPreset,simplifyRolls}
  for (const record of [one, {...one,playDate:undefined}]) {
   const doc=await createExport(data.modules[0]!, [record], filter, 'docx',false)
   const text=strFromU8(unzipSync(doc.bytes)['word/document.xml']!)
   const expected=record.playDate ? '箱子 · 2026-03-01' : '箱子'
   expect(text).toContain('>'+expected+'</w:t>')
   const merged=await createExport(data.modules[0]!, [record], filter, 'txt',true)
   expect(strFromU8(merged.bytes).split('\r\n')).toContain(expected)
  }
 }
})
it('精简预览不携带旧正文，编辑与删句在预览时即受保护，同文或仅改日期仍允许',async()=>{
 for(const kind of ['rename','delete'] as const){
  const data=sample()
  const rec=data.records[1]!
  data.records[1]=applyLogAction([rec],rec.id,kind==='rename'?
    {kind:'rename',key:'name:海风',name:'化名',scope:'session',role:'PC'}:
    {kind:'delete', id:'manual-1'})[0]!
  const before=JSON.stringify(data)
  const stripped=JSON.parse(JSON.stringify(tablePreviewBaseline(data)))
  expect(JSON.stringify(stripped)).not.toContain(old)
  await expect(replace(stripped,qq.replace('号','号外'))).rejects.toThrow('本地编辑')
  await expect(replace(stripped,qq.replace('号','张'))).rejects.toThrow('本地编辑')
  for(const input of [qq,'']){
   const p=await replace(stripped,input,'2024-02-29')
   const merged=applyTableDelta(createTableDelta(stripped,p.next),data,p.next.exportedAt)
   expect(merged.records[1]!.rawContent).toEqual(data.records[1]!.rawContent)
   expect(merged.records[1]!.playDate).toBe('2024-02-29')
   expect(Object.keys(merged).sort()).toEqual(Object.keys(data).sort())
  }
  expect(JSON.stringify(data)).toEqual(before)
 }
})

it('手动内容可省略链接，填写的无效链接在预校验即拒绝',()=>{
 const row={moduleName:'海岸',sessionName:'灯塔',manualContent:'手动正文',link:''} as Parameters<typeof validateTableImportRow>[0]
 expect(validateTableImportRow(row)).toBeUndefined()
 expect(validateTableImportRow({...row,link:'https://log.weizaima.com/?key=test'})).toBeUndefined()
 for(const link of ['https://log.weizaima.com/','https://invalid.example/?key=test','无效链接'])
  expect(validateTableImportRow({...row,link})).toContain('链接')
})
