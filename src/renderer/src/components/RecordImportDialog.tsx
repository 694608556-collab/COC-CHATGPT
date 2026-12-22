import { useState } from 'react'
import { readTableWorkbook } from '../../../shared/table-grid'
import {
  TABLE_TEMPLATE_HEADERS,
  buildTableImportTemplateCsv,
  buildTableImportTemplateXlsx,
  parseImportWorkbook,
  validateTableImportRow,
  type TableImportRow,
  type TableSheetStats
} from '../../../shared/table-import'
import { DialogShell } from './DialogShell'

export interface ImportOutcome {
  modules: number
  records: number
  updated: number
  skipped: number
  /** 本次新建的模组名，用来提示用户去确认跑团状态 */
  newModules: string[]
  bySheet?: Array<{ sheet: string; records: number; updated: number; skipped: number }>
  warnings?: string[]
}

type PreviewOutcome = ImportOutcome & { token?: string }
interface PendingImport {
  rows: TableImportRow[]
  result: PreviewOutcome
  sheets: TableSheetStats[]
  issues: Array<{ sheet: string; label: string }>
}

export function RecordImportDialog({
  onClose,
  onPreview,
  onImport
}: {
  onClose(): void
  onPreview(rows: TableImportRow[]): Promise<PreviewOutcome>
  onImport(rows: TableImportRow[], preview?: PreviewOutcome): Promise<ImportOutcome>
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [done, setDone] = useState(false)
  const [pending, setPending] = useState<PendingImport>()
  const [sheetReport, setSheetReport] = useState<string[]>([])
  const [warnings, setWarnings] = useState<string[]>([])

  const describeSheets = (
    { sheets, issues }: Pick<PendingImport, 'sheets' | 'issues'>,
    result?: ImportOutcome
  ) =>
    sheets.map((s) => {
      const summary = result?.bySheet?.find((r) => r.sheet === s.sheet)
      const invalid = issues.filter((row) => row.sheet === s.sheet).length
      return (
        s.sheet +
        ' · ' +
        (s.hasHeader ? s.candidates + ' 行数据' : '未识别到表头') +
        (summary
          ? '，新增 ' + summary.records + '，更新 ' + summary.updated + '，跳过 ' + summary.skipped
          : '') +
        (invalid ? '，无效 ' + invalid : '') +
        '，说明 ' +
        s.notes +
        '，空行 ' +
        s.blanks +
        (s.beforeHeader ? '，表头前或未识别 ' + s.beforeHeader + ' 行' : '')
      )
    })

  const download = (fileName: string, content: string | BlobPart, type: string): void => {
    const blob = new Blob([content], { type })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const downloadXlsxTemplate = (): void => {
    download(
      'COC跑团记录导入模板.xlsx',
      buildTableImportTemplateXlsx().buffer as ArrayBuffer,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
  }

  const downloadCsvTemplate = (): void => {
    download('COC跑团记录导入模板.csv', buildTableImportTemplateCsv(), 'text/csv;charset=utf-8')
  }

  const readFile = async (file: File): Promise<void> => {
    setBusy(true)
    setPending(undefined)
    setDone(false)
    setSheetReport([])
    setWarnings([])
    setMessage('正在读取表格，尚未写入…')
    try {
      const workbook = readTableWorkbook(await file.arrayBuffer(), file.name)
      const sheets: TableSheetStats[] = []
      const rows = parseImportWorkbook(workbook, sheets)
      const issues: PendingImport['issues'] = []
      const valid = rows.filter((row) => {
        const reason = validateTableImportRow(row, true)
        if (reason)
          issues.push({ sheet: row.sheet, label: row.sheet + ' 第 ' + row.rowNumber + ' 行：' + reason })
        return !reason
      })
      setSheetReport(describeSheets({ sheets, issues }))
      if (!rows.length) throw new Error('没有识别到表头，请使用本软件提供的空白模板或导出的表格')
      if (!valid.length) {
        throw new Error(
          '没有可导入的数据行（' + issues.length + ' 行信息不完整）\n' + issues.map((r) => r.label).join('\n')
        )
      }
      const result = await onPreview(valid)
      const candidate = { rows: valid, result, sheets, issues }
      setPending(candidate)
      setWarnings(result.warnings || [])
      setSheetReport(describeSheets(candidate, result))
      setMessage(
        '导入预览 · 尚未写入。预计新增 ' +
          result.records +
          ' 场，覆盖更新 ' +
          result.updated +
          ' 场，新增 ' +
          result.modules +
          ' 个模组，跳过 ' +
          (result.skipped + issues.length) +
          ' 行。'
      )
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导入预览失败')
    } finally {
      setBusy(false)
    }
  }

  const confirm = async (): Promise<void> => {
    if (!pending || busy) return
    setBusy(true)
    try {
      setMessage('正在导入，请稍候…')
      const result = await onImport(pending.rows, pending.result)
      setSheetReport(describeSheets(pending, result))
      setDone(true)
      const summary =
        `已读取 ${pending.sheets.length} 个工作表；新增 ${result.records} 场，覆盖更新 ${result.updated} 场，` +
        `新增 ${result.modules} 个模组，跳过 ${result.skipped + pending.issues.length} 行。`
      // 新模组的状态可能来自表格，也可能是留空后的默认值，提示用户去确认一下
      const statusHint = result.newModules.length
        ? `新建模组：${result.newModules.join('、')}。请确认跑团状态是否正确（表格未填写时按“未开始”处理）。`
        : ''
      setMessage(statusHint ? `${summary}\n${statusHint}` : summary)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导入失败')
    } finally {
      setPending(undefined)
      setBusy(false)
    }
  }

  return (
    <DialogShell
      title="导入表格"
      onClose={() => {
        if (!busy) onClose()
      }}
      wide
    >
      <div className="dialog-body">
        <p className="dialog-note">请按照下方模板格式整理数据后导入；本软件导出的表格可直接重新导入。</p>
        <div className="template-preview">
          <table>
            <thead>
              <tr>
                {TABLE_TEMPLATE_HEADERS.map((header) => (
                  <th key={header}>{header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>暗影循迹</td>
                <td>进行中</td>
                <td>第一场</td>
                <td>https://log.weizaima.com/?key=...</td>
                <td>阿默</td>
                <td>艾伦</td>
                <td>李四</td>
                <td>夏恩</td>
                <td>王五</td>
                <td></td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="dialog-note">
          PC/PL 必须按列成对填写：PC1/PL1、PC2/PL2、PC3/PL3；KP 填在 KP1 列，没有对应人员的格子留空。
        </p>
        <p className="dialog-note">
          跑团状态可填“未开始 / 进行中 / 已完成”，留空按“未开始”处理；只对本次新建的模组生效，
          不会改动软件里已有的模组。
        </p>
        <p className="dialog-note">
          链接状态、跑团日期、最近抓取时间三列由软件导出时自动记录，空白模板无需填写。重新导入时，
          跑团日期会原样带回；在线链接状态一律重置为“待检测”，本机已有正文会保留，重新检测成功后才更新。
          “手动保存内容”列完整保留手动正文，手动场次可不填链接，重新导入后无需抓取。
        </p>
        <div className="dialog-actions">
          <button className="secondary" onClick={downloadXlsxTemplate}>
            下载空白模板（xlsx）
          </button>
          <button className="secondary" onClick={downloadCsvTemplate}>
            下载空白模板（CSV）
          </button>
          <label className="secondary file-button">
            选择 CSV / XLSX / XLS
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void readFile(file)
              }}
            />
          </label>
        </div>
        {message ? (
          <p role="status" className="dialog-result">
            {message}
          </p>
        ) : null}
        {sheetReport.map((line) => (
          <p key={line} className="dialog-note">
            {line}
          </p>
        ))}
        {warnings.map((warning, index) => (
          <p key={index} className="warning-text">
            {warning}
          </p>
        ))}
        {pending?.issues.length ? (
          <details open>
            <summary>以下行不会导入</summary>
            {pending.issues.map((item) => (
              <p key={item.label} className="dialog-note">
                {item.label}
              </p>
            ))}
          </details>
        ) : null}
        {pending && (
          <details>
            <summary>核对模组、场次与日期</summary>
            {pending.rows.map((row) => (
              <p key={JSON.stringify([row.sheet, row.rowNumber])} className="dialog-note">
                {row.sheet} 第 {row.rowNumber} 行 · {row.moduleName} / {row.sessionName} ·{' '}
                {row.playDate || '未填日期，保留原值'}
              </p>
            ))}
          </details>
        )}
      </div>
      <footer className="modal-actions">
        <button className={pending ? 'secondary' : 'primary'} onClick={onClose} disabled={busy}>
          {pending ? '取消' : done ? '完成' : '关闭'}
        </button>
        {pending && (
          <button className="primary" onClick={() => void confirm()} disabled={busy}>
            确认导入
          </button>
        )}
      </footer>
    </DialogShell>
  )
}
