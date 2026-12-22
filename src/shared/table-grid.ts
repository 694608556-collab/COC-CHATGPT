import * as XLSX from 'xlsx'

export interface GridSheet {
  date1904?: boolean
  firstRow?: number
  name: string
  rows: Array<Array<string | number | boolean | null>>
  mergedRanges: string[]
  skippedReason?: string
}

export interface WorkbookGrid {
  sheets: GridSheet[]
}

const MAX_WORKBOOK_BYTES = 20 * 1024 * 1024
const MAX_SHEET_CELLS = 200_000

function cellValue(cell: XLSX.CellObject | undefined): string | number | boolean | null {
  if (!cell) return null
  if (cell.v === undefined || cell.v === null) return null
  if (['string', 'number', 'boolean'].includes(typeof cell.v)) return cell.v as string | number | boolean
  return String(cell.w ?? cell.v)
}

export function csvSeparator(sample: string) {
  const directive = /^sep=(.)\r?\n|^sep=(.)\r/.exec(sample)
  if (directive) return { separator: directive[1] ?? directive[2]!, prefix: directive[0].length }
  const weights: Record<string, number> = { ',': 3, '\t': 2, ';': 1, '|': 0 },
    counts: Record<string, number> = {}
  let quoted = false
  for (const char of sample.slice(0, 1024)) {
    if (char === '"') quoted = !quoted
    else if (!quoted && Object.prototype.hasOwnProperty.call(weights, char))
      counts[char] = (counts[char] ?? 0) + 1
  }
  const choices = Object.keys(counts).length ? counts : weights
  const ordered = Object.keys(choices).sort((a, b) => choices[a]! - choices[b]! || weights[a]! - weights[b]!)
  return {
    separator: ordered[ordered.length - 1] ?? ',',
    prefix: 0
  }
}

/** Parse complete CSV records as text. SheetJS normalises CRLF inside quoted
 * fields even in raw mode, changing the original manual body on round trips. */
export function literalCsvRows(input: string, separator: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let start = 0
  let quoted = false
  let inQuotes = false
  for (let i = 0; i <= input.length; i++) {
    const c = input[i]
    if (c === '"' && i === start) {
      quoted = inQuotes = true
      continue
    }
    if (inQuotes) {
      if (c === undefined) throw new Error('CSV 第 ' + (rows.length + 1) + ' 行：引号内的字段未结束。')
      if (c === '"') {
        if (input[i + 1] === '"') i++
        else inQuotes = false
      }
      continue
    }
    if (c !== separator && c !== '\r' && c !== '\n' && c !== undefined) continue
    if (c === undefined && start === i && row.length === 0 && rows.length) break
    if (quoted && input[i - 1] !== '"') throw new Error('CSV 第 ' + (rows.length + 1) + ' 行：引号后的内容无效。')
    row.push(quoted ? input.slice(start + 1, i - 1).replace(/""/g, '"') : input.slice(start, i))
    quoted = false
    if (c !== separator) {
      rows.push(row)
      row = []
      if (c === '\r' && input[i + 1] === '\n') i++
    }
    start = i + 1
  }
  return rows
}

export function readTableWorkbook(input: ArrayBuffer | Uint8Array, fileName: string): XLSX.WorkBook {
  const extension = fileName.split('.').pop()?.toLowerCase()
  if (extension === 'csv') {
    const data = input instanceof Uint8Array ? input : new Uint8Array(input)
    const encoding = data[0] === 255 && data[1] === 254 ? 'utf-16le' :
      data[0] === 254 && data[1] === 255 ? 'utf-16be' : 'utf-8'
    const source = new TextDecoder(encoding, { fatal: true }).decode(data).replace(/^\uFEFF/, '')
    const { separator, prefix } = csvSeparator(source)
    const workbook = XLSX.utils.book_new()
    const rows = literalCsvRows(source.slice(prefix), separator)
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Sheet1')
    return workbook
  }
  if (extension !== 'xls' && extension !== 'xlsx') throw new Error('仅支持 XLSX、XLS 或 CSV 文件')
  return XLSX.read(input, { type: 'array', cellFormula: true, cellNF: false, cellStyles: false, dense: false })
}

export function readWorkbookGrid(input: ArrayBuffer | Uint8Array, fileName: string, purpose: 'records' | 'characters' = 'characters'): WorkbookGrid {
  const extension = fileName.toLowerCase().split('.').pop()
  if (!['xlsx', 'xls', 'csv'].includes(extension ?? '')) throw new Error('\u4ec5\u652f\u6301 XLSX\u3001XLS \u6216 CSV \u6587\u4ef6')
  if (input.byteLength > MAX_WORKBOOK_BYTES) throw new Error('\u8868\u683c\u6587\u4ef6\u4e0d\u80fd\u8d85\u8fc7 20 MB')
  const workbook = readTableWorkbook(input, fileName)
  if (workbook.SheetNames.length > 100) throw new Error('\u5de5\u4f5c\u8868\u6570\u91cf\u4e0d\u80fd\u8d85\u8fc7 100')
  return {
    sheets: workbook.SheetNames.map((name) => {
      const sheet = workbook.Sheets[name]
      if (!sheet) return { name, rows: [], mergedRanges: [] }
      const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1:A1')
      const mergedRanges = (sheet['!merges'] ?? []).map(XLSX.utils.encode_range)
      const sheetCells = (range.e.r + 1) * (range.e.c + 1)
      if (sheetCells > MAX_SHEET_CELLS) {
        const reason = '\u5de5\u4f5c\u8868\u201c' + name + '\u201d\u7684\u5355\u5143\u683c\u6570\u91cf\u8d85\u8fc7 200000'
        if (workbook.SheetNames.length === 1) throw new Error(reason)
        return { name, rows: [], mergedRanges, skippedReason: reason }
      }
      const rows: GridSheet['rows'] = []
      for (let row = range.s.r; row <= range.e.r; row += 1) {
        const values: GridSheet['rows'][number] = []
        for (let column = range.s.c; column <= range.e.c; column += 1) {
          const value=cellValue(sheet[XLSX.utils.encode_cell({ r: row, c: column })])
          // Numeric character attributes have always been numbers. Record fields are literal,
          // including a body that consists of a number, leading zeroes or a calendar date.
          const numericAttribute = extension==='csv' && purpose==='characters' && typeof value==='string'
            && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
            && String(Number(value))===value && Math.abs(Number(value))<=Number.MAX_SAFE_INTEGER
          values.push(numericAttribute ? Number(value) : value)
        }
        rows.push(values)
      }
      return { name, rows, mergedRanges,
        ...(workbook.Workbook?.WBProps?.date1904 ? {date1904: true} : {}),
        ...(range.s.r ? {firstRow: range.s.r} : {})
      }
    })
  }
}

export function structureFingerprint(workbook: WorkbookGrid): string {
  const signature = workbook.sheets.map((sheet) => ({
    name: sheet.name.toLocaleLowerCase(),
    rows: sheet.rows.length,
    columns: Math.max(0, ...sheet.rows.map((row) => row.length)),
    labels: sheet.rows
      .slice(0, 20)
      .flat()
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim().toLocaleLowerCase())
      .filter(Boolean)
      .slice(0, 80)
  }))
  let hash = 2166136261
  for (const character of JSON.stringify(signature)) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
