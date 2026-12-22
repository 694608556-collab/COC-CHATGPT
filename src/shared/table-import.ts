import { parseSeaLogUrl } from './sea-source'
import * as XLSX from 'xlsx'
import { parseModulePlayStatus, type ModulePlayStatus, type ParticipantPair } from './types'

// 空白模板默认提供 1 位 KP、3 对 PC/PL 的位置
export const TABLE_TEMPLATE_KP_COUNT = 1
export const TABLE_TEMPLATE_PAIR_COUNT = 3

export const TABLE_TEMPLATE_HEADERS = [
  '模组名',
  '跑团状态',
  '场次名',
  '海豹链接',
  '手动保存内容',
  'KP1',
  'PC1',
  'PL1',
  'PC2',
  'PL2',
  'PC3',
  'PL3'
] as const

// 仅出现在导出文件、空白模板不提供的三列；导入导出再导入时需要原样带回。
// “链接状态”是 0.6.3 起对旧“状态”列的新叫法，用来和“跑团状态”区分开。
export const TABLE_EXPORT_ONLY_HEADERS = ['链接状态', '跑团日期', '最近抓取时间'] as const

export interface TableImportRow {
  rowNumber?: number
  sheet: string
  moduleName: string
  sessionName: string
  link: string
  /** 手动保存的完整正文；旧表格没有此列时不覆盖已有正文。 */
  manualContent?: string
  kps: string[]
  pairs: ParticipantPair[]
  /** 表格里填写的跑团状态；留空或无法识别时为 undefined */
  playStatus?: ModulePlayStatus
  status?: string
  playDate?: string
  fetchedAt?: string
}

export interface TableImportOutcome {
  modules:number
  records:number
  updated:number
  skipped:number
  newModules:string[]
  bySheet:Array<{sheet:string;records:number;updated:number;skipped:number}>
  warnings:string[]
}
export interface ImportedParticipants {
  kps: string[]
  pairs: ParticipantPair[]
}

type RawCell = unknown

function text(value: RawCell): string {
  if (value == null) return ''
  if (value instanceof Date) return value.toISOString()
  return String(value).trim()
}

const moduleAliases = ['模组名', '模组名称', '模组', '团名', 'module']
const sessionAliases = ['场次名', '场次', '场次名称', '名称', 'session']
const linkAliases = ['海豹链接', '日志链接', '链接', '地址', '网址', 'url', 'link']
// 链接检测状态；0.6.3 起导出为“链接状态”，旧的“状态”继续兼容
const statusAliases = ['链接状态', '状态', 'status']
// 跑团进度，与上面的链接状态是两回事
const playStatusAliases = ['跑团状态', '模组状态', 'playstatus', 'play_status']
const dateAliases = ['跑团日期', '日期', 'date']
const fetchedAtAliases = ['最近抓取时间', '抓取时间', 'fetchedat']
const legacyParticipantAliases = ['参与者', '参与人', '玩家', 'participants']

function matchAlias(value: string, aliases: readonly string[]): boolean {
  const normalized = value.trim().toLowerCase()
  return aliases.some((alias) => alias.toLowerCase() === normalized)
}

interface SheetColumnMap {
  module: number
  session: number
  link: number
  /** 完整正文首列的零基索引。 */
  manualContent?: number
  /** 超长XLSX正文的续段编号到列索引。 */
  contentContinuations: Map<number, number>
  status?: number
  playStatus?: number
  playDate?: number
  fetchedAt?: number
  legacyParticipants?: number
  kpColumns: Map<number, number>
  pcColumns: Map<number, number>
  plColumns: Map<number, number>
}

function findHeaderRow(rows: RawCell[][]): number {
  return rows.findIndex((row) => {
    const cells = row.map((cell) => text(cell))
    const hasModule = cells.some((cell) => matchAlias(cell, moduleAliases))
    const hasSession = cells.some((cell) => matchAlias(cell, sessionAliases))
    return hasModule && hasSession
  })
}

function mapColumns(header: RawCell[]): SheetColumnMap {
  const map: SheetColumnMap = {
    module: -1,
    session: -1,
    link: -1,
    contentContinuations: new Map(),
    kpColumns: new Map(),
    pcColumns: new Map(),
    plColumns: new Map()
  }
  header.forEach((cell, index) => {
    const label = text(cell)
    if (!label) return
    if (map.module < 0 && matchAlias(label, moduleAliases)) map.module = index
    else if (map.session < 0 && matchAlias(label, sessionAliases)) map.session = index
    else if (map.link < 0 && matchAlias(label, linkAliases)) map.link = index
    else if (label === '手动保存内容') map.manualContent = index
    // “跑团状态”必须排在“状态”前面判断，否则会被链接状态那一支先吃掉
    else if (map.playStatus === undefined && matchAlias(label, playStatusAliases)) map.playStatus = index
    else if (map.status === undefined && matchAlias(label, statusAliases)) map.status = index
    else if (map.playDate === undefined && matchAlias(label, dateAliases)) map.playDate = index
    else if (map.fetchedAt === undefined && matchAlias(label, fetchedAtAliases)) map.fetchedAt = index
    else if (map.legacyParticipants === undefined && matchAlias(label, legacyParticipantAliases))
      map.legacyParticipants = index
    const continuation = label.match(/^手动保存内容（续(\d+)）$/)
    if (continuation) map.contentContinuations.set(Number(continuation[1]), index)
    const kp = label.match(/^KP\s*(\d+)$/i)
    if (kp) map.kpColumns.set(Number(kp[1]), index)
    const pc = label.match(/^PC\s*(\d+)$/i)
    if (pc) map.pcColumns.set(Number(pc[1]), index)
    const pl = label.match(/^PL\s*(\d+)$/i)
    if (pl) map.plColumns.set(Number(pl[1]), index)
  })
  return map
}

function participantsFromRow(values: RawCell[], columnMap: SheetColumnMap): ImportedParticipants {
  const kps: string[] = []
  const pairs = new Map<number, ParticipantPair>()
  for (const column of columnMap.kpColumns.values()) {
    const name = text(values[column])
    if (name) kps.push(name)
  }
  for (const [index, column] of columnMap.pcColumns) {
    pairs.set(index, { ...(pairs.get(index) ?? { pc: '', pl: '' }), pc: text(values[column]) })
  }
  for (const [index, column] of columnMap.plColumns) {
    pairs.set(index, { ...(pairs.get(index) ?? { pc: '', pl: '' }), pl: text(values[column]) })
  }
  const orderedPairs = [...pairs.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, pair]) => pair)
    .filter((pair) => pair.pc || pair.pl)
  let result: ImportedParticipants = { kps, pairs: orderedPairs }
  if (columnMap.legacyParticipants !== undefined) {
    result = mergeImportedParticipants(
      result,
      parseImportedParticipants(text(values[columnMap.legacyParticipants]))
    )
  }
  return {
    kps: uniq(result.kps),
    pairs: uniqPairs(result.pairs)
  }
}

const validStatuses = new Set(['pending', 'valid', 'fetch_failed', 'manual'])

export interface TableSheetStats {
  sheet: string
  candidates: number
  blanks: number
  notes: number
  beforeHeader: number
  hasHeader: boolean
}

interface ImportSheetOptions {
  date1904?: boolean
  /** Zero-based physical offset of the first supplied row. */
  firstRow?: number
  stats?: TableSheetStats
}

// CSV strings never become serials. A numeric cell is a serial only in a real
// workbook, and the two Excel calendars differ by 1462 days after 1900-02-28.
function importDate(value: RawCell, date1904: boolean): string | undefined {
  if (value == null || value === '') return ''
  if (typeof value === 'number') {
    const day = Math.floor(value)
    if (!Number.isFinite(day) || day < 0 || day > 2958465 || (!date1904 && (day === 0 || day === 60)))
      return undefined
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day < 60 ? 31 : 30)
    const date = new Date(epoch + day * 86400000)
    return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : undefined
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : undefined
  const source = text(value)
  if (!source) return ''
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(source) ??
    /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(source) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(source)
  if (!m) return undefined
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (year < 1000 || check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day)
    return undefined
  return check.toISOString().slice(0, 10)
}

/** One logical row at a time. A built-in template note skips only its own row. */
export function createImportSheetParser(sheetName: string, options: ImportSheetOptions = {}) {
  let columnMap: SheetColumnMap | undefined
  let nextIndex = 0
  const stats = options.stats
  return (values: RawCell[], index = nextIndex): TableImportRow | undefined => {
    nextIndex = index + 1
    const rowNumber = (options.firstRow ?? 0) + nextIndex
    const first = values.findIndex((cell) => !!text(cell))
    if (first < 0) {
      if (stats) stats.blanks++
      return undefined
    }
    if (first === 0 && templateNotes.includes(text(values[0]).replace(/^#\s*/, '')) &&
        !values.some((cell, i) => i > 0 && !!text(cell))) {
      if (stats) stats.notes++
      return undefined
    }
    if (!columnMap) {
      if (findHeaderRow([values]) === 0) {
        columnMap = mapColumns(values)
        if (stats) stats.hasHeader = true
      } else if (stats) stats.beforeHeader++
      return undefined
    }
    const moduleName = columnMap.module >= 0 ? text(values[columnMap.module]) : ''
    const sessionName = columnMap.session >= 0 ? text(values[columnMap.session]) : ''
    const link = columnMap.link >= 0 ? text(values[columnMap.link]) : ''
    if (!moduleName && !sessionName && !link)
      throw new Error(sheetName + ' 第 ' + rowNumber + ' 行：无法识别模组、场次或链接，请核对列名。')
    if (stats) stats.candidates++
    const participants = participantsFromRow(values, columnMap)
    const status = columnMap.status !== undefined ? text(values[columnMap.status]) : ''
    const playStatus =
      columnMap.playStatus !== undefined
        ? parseModulePlayStatus(text(values[columnMap.playStatus]))
        : undefined
    const playDate = columnMap.playDate !== undefined
      ? importDate(values[columnMap.playDate], !!options.date1904)
      : ''
    if (playDate === undefined) throw new Error(sheetName + ' 第 ' + rowNumber + ' 行：跑团日期无效，请填写真实日期，例如 2024-02-29。')
    const fetchedAt = columnMap.fetchedAt !== undefined ? text(values[columnMap.fetchedAt]) : ''
    const manualContent =
      columnMap.manualContent !== undefined
        ? String(values[columnMap.manualContent] ?? '') +
          [...columnMap.contentContinuations]
            .sort(([a], [b]) => a - b)
            .map(([, column]) => String(values[column] ?? ''))
            .join('')
        : ''
    return {
      sheet: sheetName,
      rowNumber,
      moduleName,
      sessionName,
      link,
      ...(manualContent.trim() ? { manualContent } : {}),
      kps: participants.kps,
      pairs: participants.pairs,
      ...(playStatus ? { playStatus } : {}),
      ...(status && validStatuses.has(status) ? { status } : {}),
      ...(playDate ? { playDate } : {}),
      ...(fetchedAt && /^\d{4}-\d{2}-\d{2}T/.test(fetchedAt) ? { fetchedAt } : {})
    }
  }
}

export function parseImportSheet(sheetName: string, rows: RawCell[][], options: ImportSheetOptions = {}): TableImportRow[] {
  const parse = createImportSheetParser(sheetName, options)
  const result: TableImportRow[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = parse(rows[i] ?? [], i)
    if (row) result.push(row)
  }
  return result
}

export function parseImportWorkbook(workbook: XLSX.WorkBook, reports?: TableSheetStats[]): TableImportRow[] {
  return workbook.SheetNames.flatMap((name) => {
    const sheet = workbook.Sheets[name]
    const stats = {sheet: name, candidates: 0, blanks: 0, notes: 0, beforeHeader: 0, hasHeader: false}
    reports?.push(stats)
    if (!sheet) return []
    const rows = XLSX.utils.sheet_to_json<RawCell[]>(sheet, { header: 1, defval: '', raw: true, blankrows: true })
    return parseImportSheet(name, rows, {
      date1904: !!workbook.Workbook?.WBProps?.date1904,
      firstRow: XLSX.utils.decode_range(sheet['!ref'] ?? 'A1:A1').s.r,
      stats
    })
  })
}

export function isDateOnlyRow(row: TableImportRow): boolean {
  return !row.link && !row.manualContent?.trim() && !!row.playDate
}

export function validateTableImportRow(row: TableImportRow, allowDatePatch = false): string | undefined {
  if (!row.moduleName.trim()) return '缺少模组名称'
  if (!row.sessionName.trim()) return '缺少场次名'
  if (row.playDate && importDate(row.playDate, false) !== row.playDate) return '跑团日期无效'
  if (allowDatePatch && isDateOnlyRow(row)) return undefined
  if (row.link || !row.manualContent?.trim()) {
    if (!/^https?:\/\//i.test(row.link)) return '缺少完整海豹链接'
    try {
      parseSeaLogUrl(row.link)
    } catch {
      return '不支持的海豹链接或链接不完整'
    }
  }
  return undefined
}

// 兼容旧版“参与者”一列的自由文本写法
export function parseImportedParticipants(value: string): ImportedParticipants {
  const kps: string[] = []
  const pairs: ParticipantPair[] = []
  for (const raw of value.split(/[;；\n]+/)) {
    const segment = raw.trim()
    if (!segment) continue
    const kp = segment.match(/^KP\s*[:：]?\s*(.+)$/i)
    if (kp?.[1]) {
      kps.push(kp[1].trim())
      continue
    }
    const pl = segment.match(/^PL\s*[:：]?\s*(.+)$/i)
    if (pl?.[1]) {
      pairs.push({ pc: '', pl: pl[1].trim() })
      continue
    }
    const pair = segment.match(/^(?:PC\s*[:：]?\s*)?(.+?)\s*[/／|｜]\s*(?:PL\s*[:：]?\s*)?(.+)$/i)
    if (pair?.[1] && pair?.[2]) {
      pairs.push({ pc: pair[1].trim(), pl: pair[2].trim() })
      continue
    }
    const names = segment
      .replace(/^PC\s*[:：]?\s*/i, '')
      .split(/[、,，]+/)
      .map((name) => name.trim())
      .filter(Boolean)
    for (const name of names) pairs.push({ pc: name, pl: '' })
  }
  return {
    kps: uniq(kps),
    pairs: uniqPairs(pairs)
  }
}

export function mergeImportedParticipants(
  current: ImportedParticipants,
  incoming: ImportedParticipants
): ImportedParticipants {
  return {
    kps: uniq([...current.kps, ...incoming.kps]),
    pairs: uniqPairs([...current.pairs, ...incoming.pairs])
  }
}

const templateNotes = [
  '填写说明：',
  '1. 每行一场；PC/PL 必须按列成对填写：PC1/PL1、PC2/PL2、PC3/PL3，没有对应人员的格子留空。',
  '2. KP 填在 KP1 列；人员更多时按 KP2、PC4/PL4 的规律自行加列。',
  '3. 跑团状态可填：未开始、进行中、已完成（留空按“未开始”处理）。同一个模组的多行填一次即可。',
  '4. 链接状态、跑团日期、最近抓取时间由软件导出时自动记录，空白模板无需填写。',
  '5. 在线链接状态一律重置为“待检测”；手动场次可不填链接，在“手动保存内容”列填写正文，导入后无需检测。',
  '6. 跑团状态只对本次新建的模组生效，不会改动软件里已有的模组。',
  '7. 每个模组可使用一个独立工作表，工作表名称建议与模组名一致。',
  '8. 导入前请删除示例行。'
]

export function buildTableImportTemplateCsv(): string {
  const example = [
    '暗影循迹',
    '进行中',
    '第一场',
    'https://log.weizaima.com/?key=...',
    '',
    '阿默',
    '艾伦',
    '李四',
    '夏恩',
    '王五',
    '',
    ''
  ]
  const lines = [
    TABLE_TEMPLATE_HEADERS.join(','),
    example.join(','),
    '',
    ...templateNotes.map((line) => `# ${line}`)
  ]
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

export function buildTableImportTemplateXlsx(): Uint8Array {
  const workbook = XLSX.utils.book_new()
  const example = [
    '暗影循迹',
    '进行中',
    '第一场',
    'https://log.weizaima.com/?key=...',
    '',
    '阿默',
    '艾伦',
    '李四',
    '夏恩',
    '王五',
    '',
    ''
  ]
  const aoa: RawCell[][] = [
    [...TABLE_TEMPLATE_HEADERS],
    example,
    [''],
    ...templateNotes.map((line) => [line])
  ]
  const sheet = XLSX.utils.aoa_to_sheet(aoa)
  sheet['!cols'] = TABLE_TEMPLATE_HEADERS.map((header) => ({
    wch: Math.max(12, header.length * 2 + 8)
  }))
  XLSX.utils.book_append_sheet(workbook, sheet, '导入模板')
  const output = XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer
  return new Uint8Array(output)
}

function uniq(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

function uniqPairs(values: ParticipantPair[]): ParticipantPair[] {
  const seen = new Set<string>()
  return values.filter((pair) => {
    const key = `${pair.pc}\u0000${pair.pl}`
    if (seen.has(key)) return false
    seen.add(key)
    return Boolean(pair.pc || pair.pl)
  })
}
