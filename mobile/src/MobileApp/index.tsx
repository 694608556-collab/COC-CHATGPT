import { usePreviewFocus } from './components/usePreviewFocus'
import { sameRecordSource } from '../../../src/shared/sea-source'
import { shareJournal } from '../journal-send'
import { JournalPanel } from '../../../src/shared/JournalPanel'
import { actionTitles, recordChange } from '../../../src/shared/journal'
import { revisions, mergeLibrary } from '../../../src/shared/transfer'
import { saveTextImage, type SavedImage } from '../long-image'
import { backupExportName } from '../../../src/shared/export-filenames'
import { retainBodySelection } from '../data/body-cache'
import { BodySearchCleanupError } from '../data/body-search-stream'
import { searchNativeBodies, warmBodySearchWorker } from '../data/backup-stream-client'
import type { BodySearchResult } from '../data/body-search-stream'
import { BatchCheck } from './components/BatchCheck'
import { buildTableImportTemplateCsv, buildTableImportTemplateXlsx } from '../../../src/shared/table-import'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { DEFAULT_FILTER_PRESET } from '../../../src/shared/types'
import type { FilterPreset, SessionRecord } from '../../../src/shared/types'
import { Native, decodeBase64, encodeBase64 } from '../data/native'
import type { LogbookPort, NativeState } from '../data/native'
import { restoreBackup } from '../data/restore'
import { previewNativeBackup, exportNativeBackup } from '../data/backup-stream-client'
import type { LeasedBackupPreview } from '../data/backup-stream-native'
import type { ImportPreview, MobileSnapshot } from '../data/types'
import type { TableConfirmTiming } from '../data/table-timing'
import { Records } from './components/Records'
import { useNavigationGestures } from './useNavigationGestures'
import { CharacterCards } from './components/CharacterCards'
import { DataSettings } from './components/DataSettings'
import { ArchiveGate } from './components/ArchiveGate'
import { RestoreDialog } from './components/RestoreDialog'
import { LogReader } from './components/LogReader'
import { LogbookTools } from '../../../src/shared/LogbookTools'
import { hasLogEdits, parseManual, reconcileLog, type LogAction, type ManualFormat } from '../../../src/shared/logbook'
import { organizeRecords, prepareStructuredEdit } from '../data/organize-records'
import { useReadingOptions } from './useReadingOptions'
import { useDisplaySize } from './useDisplaySize'
import { Editor } from './components/Editor'
import { ConfirmDialog } from './components/ConfirmDialog'
import { saveEdit } from '../data/edit'
import { SettingsBatch } from '../data/settings-batch'
import type { SettingsPatch } from '../data/settings-batch'
import { automaticBackupDelay } from '../data/automatic-backup'
import type { Edit } from '../data/edit'
import { createEmptyCharacter } from '../../../src/shared/coc-rules'
import { NavIcon } from './components/NavIcon'
import { SystemMessage } from './components/SystemMessage'
import { RemoveButton } from './components/RemoveButton'
import { applyAction } from '../data/actions'
import type { DataAction } from '../data/actions'
import { checkFetchActive, fetchRecords, type FetchControl } from './fetch-records'
import { stagedFetch } from './staged-fetch'
import type { SavedDocument } from '../data/native'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { ExportDialog } from './components/ExportDialog'
import { hasLegacyPrimary } from '../data/character-links'
import { ImageNotice } from './components/CharacterCards/CharacterImageButton'
import { SelectField } from './components/SelectField'
import { exportPreset, type ExportPatch } from '../../../src/shared/ExportPreferences'
import { createExport } from '../data/export'
import { generateNativePdf } from './native-pdf'
import { openNativeExportSession } from './export-source'
import type { NativeExportSession } from './export-source'
import { saveGeneratedExport } from '../data/export-archive'
import type { ExportFormat } from '../data/export'
import { checkPdfCancellation } from '../data/pdf'
import type { PdfProgress } from '../data/pdf'
import type { TablePreview } from '../data/tables'
import type { NativeTablePreview } from '../data/table-stream-native'
import {
  previewNativeTable,
  confirmNativeTable,
  previewNativeCoc7,
  warmTableImportWorker
} from '../data/table-stream-client'
import { TableStreamList } from './components/TableStreamList'
import { tablePreviewBaseline, restoreTableBodies, tableCacheNames, refreshedTableViews } from '../data/table-preview'
import { previewCoc7Import } from '../data/coc7-import'
import type { Coc7ImportSummary } from '../data/coc7-import'
import {
  importTableInBackground,
  prepareInBackground,
  prepareResponsiveEdit,
  confirmTableInBackground,
  releaseTableInBackground,
  prepareUploadInBackground,
  uploadChunkInBackground,
  closeUploadInBackground,
  readLocalInBackground,
  previewBase64InBackground,
  previewInBackground,
  readInBackground,
  readOverviewInBackground,
  serializeInBackground,
  exportInBackground,
  backupInBackground
} from '../data/background'
import { createRecordTableExport } from '../data/table-export'
import { useVisibleViewport } from './useVisibleViewport'
import { deferredIds, mergeRecordContent } from '../data/deferred-records'

/** Let the disabled import controls paint before acquiring or reading a source.
 * @param signal The import owner's cancellation signal; cancellation opens no file.
 * @returns True after a complete paint turn, or false if cancelled first. All source
 * acquisition and validation remains after this gate and inside click-to-preview timing.
 */
function paintImportFeedback(signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let frame: number | undefined,
      timer: ReturnType<typeof setTimeout> | undefined,
      settled = false
    /** Release only this paint gate's callbacks and complete once. @returns No value. */
    const finish = () => {
      if (settled) return
      settled = true
      if (frame !== undefined) cancelAnimationFrame(frame)
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve(!signal.aborted)
    }
    if (signal.aborted) {
      finish()
      return
    }
    signal.addEventListener('abort', finish, { once: true })
    frame = requestAnimationFrame(() => {
      timer = setTimeout(finish, 0)
    })
  })
}

/** @returns 初次使用的空数据，不推测或静默创建归档目录。 */
function emptySnapshot(): MobileSnapshot {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    modules: [],
    records: [],
    characters: [],
    settings: { theme: 'light', filterPreset: { ...DEFAULT_FILTER_PRESET } }
  }
}

/** @returns 安卓三模块外壳；所有覆盖与写入仅经原生持久化接口。 */
export function MobileApp({
  port = Native,
  testBackup,
  initialOverview,
  onTableTiming
}: {
  port?: LogbookPort
  testBackup?: () => Uint8Array
  initialOverview?: ReturnType<LogbookPort['getOverview']>
  /** Optional diagnostics sink, supplied by public fixtures only; no snapshot or body values. */
  onTableTiming?: (timing: TableConfirmTiming) => void
}) {
  const [native, setNative] = useState<NativeState>()
  const displaySize = useDisplaySize()
  const nativeRef = useRef(native)
  nativeRef.current = native
  const [snapshot, setSnapshot] = useState<MobileSnapshot>(emptySnapshot)
  const [deferredRecords, setDeferredRecords] = useState(new Set<string>())
  const deferredRef = useRef(deferredRecords)
  const searchQueue = useRef<Promise<void>>(Promise.resolve())
  const searchCleanupFailure = useRef<Error | undefined>(undefined)
  const searchAbort = useRef<AbortController | undefined>(undefined)
  const [searchRequest, setSearchRequest] = useState<{ moduleId: string; query: string }>()
  const [bodySearchResults, setBodySearchResults] = useState<Record<string, BodySearchResult>>({})
  const [searchingModule, setSearchingModule] = useState('')
  const streamedSearch = native?.bodySearchStreamVersion === 1
  useEffect(() => {
    // Compile before the overview/file picker finishes; no file is opened.
    const timer = window.setTimeout(() => {
      warmTableImportWorker()
      warmBodySearchWorker()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])
  function replaceDeferred(ids: Set<string>) {
    deferredRef.current = ids
    setDeferredRecords(ids)
  }
  /** 只读一批正文，检查与当前概览同一版本，不修改延迟读取集合。 */
  async function readBodies(wanted: string[]): Promise<MobileSnapshot> {
    if (!native) throw new Error('本机数据尚未读取。')
    let checked: MobileSnapshot
    if (Capacitor.getPlatform() === 'android') {
      const source = await port.createExportSource({ ids: wanted, expectedRevision: native.revision })
      try {
        if (source.revision !== native.revision) throw new Error('数据已变化，请重新读取。')
        checked = await readLocalInBackground({ ...source, url: Capacitor.convertFileSrc(source.fileUri) })
      } finally {
        await port.releaseExportSource({ id: source.id })
      }
    } else {
      const result = await port.getRecordContent({ ids: wanted, expectedRevision: native.revision })
      if (result.revision !== native.revision) throw new Error('数据已变化，请重新读取。')
      checked = await readInBackground(result.json)
    }
    return checked
  }
  /**
   * 按需读取并整批核对正文，失败不将概览误作完整正文。
   * @param ids - 请求读取的场次 ID；重复、已读和已不存在的目标不会重复请求。
   * @param current - 本次操作基于的已校验快照，默认使用当前界面快照。
   * @returns 包含所选正文的新快照；无待取正文时返回原对象。
   */
  async function loadContent(ids: string[], current = snapshot): Promise<MobileSnapshot> {
    if (native?.backupStreamVersion === 1) {
      const keep = new Set(ids)
      if (record) keep.add(record.id)
      const retained = retainBodySelection(current, deferredRef.current, keep)
      if (retained.changed) {
        current = retained.snapshot
        replaceDeferred(retained.deferred)
        setSnapshot(current)
      }
    }
    const existing = new Set(current.records.map((record) => record.id))
    const wanted = [...new Set(ids)].filter((id) => deferredRef.current.has(id) && existing.has(id))
    if (!wanted.length) return current
    if (!native) throw new Error('本机数据尚未读取。')
    setNotice('正在读取已保存正文…')
    const checked = await readBodies(wanted)
    const next = mergeRecordContent(current, checked, wanted)
    const loaded = new Set(wanted)
    replaceDeferred(new Set([...deferredRef.current].filter((id) => !loaded.has(id))))
    setSnapshot(next)
    setNotice('')
    return next
  }
  const [batchCheck, setBatchCheck] = useState(false)
  const [journalCard, setJournalCard] = useState<string>()
  const [journalTransfer, setJournalTransfer] = useState(false)
  const [journalBusy, setJournalBusy] = useState(false)
  const journalReturn = useRef<'records' | 'characters' | 'settings'>('records')
  const journalScroll = useRef<number | undefined>(undefined)
  const [fetchNext,setFetchNext]=useState<{id:string;revision:number}>()
  const journalFile=useRef<SavedDocument|undefined>(undefined)
  const [journalFocus,setJournalFocus]=useState<string>()
  useEffect(()=>{
    const onSaved = (e: Event) => setSavedDocument((e as CustomEvent<SavedImage>).detail)
    window.addEventListener('logbook:image-saved',onSaved)
    return ()=>window.removeEventListener('logbook:image-saved',onSaved)
  },[])
  const [page, setPage] = useState<'records' | 'characters' | 'journal' | 'settings'>('records')
  const [record, setRecord] = useState<SessionRecord>()
  const [tools, setTools] = useState<{ moduleId: string; recordId?: string; revision: number }>()
  const [readingPreset, updateReadingPreset] = useReadingOptions(snapshot.settings.filterPreset,
    (filterPreset) => persistSettings({ filterPreset }))
  // 新阅读选项跟随设备，避免将原生旧版不认识的设置字段写入业务快照。
  const viewSnapshot = { ...snapshot, settings: { ...snapshot.settings, filterPreset: readingPreset } }
  const toolsModule = tools && snapshot.modules.find((m) => m.id === tools.moduleId)
  // 正文返回产生的临时定位目标；下一次点击消费，不写入业务数据。
  const [lastReadRecordId, setLastReadRecordId] = useState<string>()
  // 主页面切换开启普通列表；正文返回仍由 Records 单独定位。
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [page])
  /** 任意点击或系统返回都结束旧定位，不改变列表展开或业务数据。@returns 无返回值。 */
  function dismissReaderReturn() {
    if (lastReadRecordId) setLastReadRecordId(undefined)
  }
  /** 仅真正退出正文时产生一次定位提示；后续点击由外层捕获并清除。@returns 无返回值。 */
  function closeReader() {
    setJournalFocus(undefined)
    setLastReadRecordId(page === 'journal' ? undefined : record?.id)
    if (native?.backupStreamVersion === 1) {
      const retained = retainBodySelection(snapshot, deferredRef.current, new Set())
      if (retained.changed) {
        replaceDeferred(retained.deferred)
        setSnapshot(retained.snapshot)
      }
    }
    setRecord(undefined)
  }
  function openJournal(cardId?: string, transfer = false) {
    if (page === 'journal') {
      if (record) closeReader()
      return
    }
    journalReturn.current = page
    journalScroll.current = undefined
    setJournalCard(cardId)
    setJournalTransfer(transfer)
    setPage('journal')
  }
  function closeJournal() {
    if (journalBusy || busyLock.current) return
    setPage(journalReturn.current)
  }
  // 保留搜索、日历等档案上下文，查看正文后返回原来的位置。
  useLayoutEffect(() => {
    if (page === 'journal' && !record && journalScroll.current !== undefined) {
      window.scrollTo(0, journalScroll.current)
      journalScroll.current = undefined
    }
  }, [page, record])
  const [readerQuery, setReaderQuery] = useState('')
  const [moduleQueries, setModuleQueries] = useState<Record<string, string>>({})
  // 输入不读取正文；任何编辑都会撤销该模组的已提交搜索，重新输入原词也须再次提交。
  const [submittedModuleQueries, setSubmittedModuleQueries] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<ImportPreview | LeasedBackupPreview>()
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const confirmationResolver = useRef<((confirmed: boolean) => void) | undefined>(undefined)
  useEffect(() => () => confirmationResolver.current?.(false), [])
  /** @param message - 用户确认前的操作说明。 @returns 用户确认时 resolve true；取消、重复请求或卸载时为 false。 */
  function confirmOperation(message: string): Promise<boolean> {
    if (confirmationResolver.current) return Promise.resolve(false)
    return new Promise((resolve) => {
      confirmationResolver.current = resolve
      setConfirmation(message)
    })
  }
  /** @param confirmed - 本次确认选择。 @returns 无返回值；先关闭单一弹窗，再继续原操作。 */
  function resolveConfirmation(confirmed: boolean) {
    const resolve = confirmationResolver.current
    confirmationResolver.current = undefined
    setConfirmation('')
    resolve?.(confirmed)
  }
  const busyLock = useRef(false)
  const autoBackupLock = useRef(false)
  const [backingUp, setBackingUp] = useState(false)
  const [notice, setNotice] = useState('')
  const [quietSaving, setQuietSaving] = useState(false)
  const [saveStatus, setSaveStatus] = useState('')
  const settingsBatch = useRef<SettingsBatch | null>(null)
  const [settingsSaving, setSettingsSaving] = useState(false)
  const [settingsStatus, setSettingsStatus] = useState('')
  const [failedSettings, setFailedSettings] = useState<MobileSnapshot['settings']>()
  const settingsStatusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (settingsBatch.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      clearTimeout(settingsStatusTimer.current)
      window.removeEventListener('beforeunload', warn)
    }
  }, [])
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{
    draft: Edit
    revision: number
    importSummary?: Coc7ImportSummary
  }>()
  const [editorToolbar, setEditorToolbar] = useState<HTMLDivElement | null>(null)
  const viewport = useVisibleViewport()
  const [selectedCharacter, setSelectedCharacter] = useState('')
  const [pickingImage, setPickingImage] = useState(false)
  const [savedDocument, setSavedDocument] = useState<SavedDocument & {
    imageMessage?: string
    receipt?: { files: SavedDocument[]; message: string }
  }>()
  const [choosingFile, setChoosingFile] = useState(false)
  // Hold only the verified document references, never the body or its encoded bytes.
  function showSavedFiles(files: SavedDocument[], message: string) {
    setNotice('')
    const last = files[files.length - 1]
    if (last) setSavedDocument({ ...last, receipt: { files, message } })
  }
  function clearSavedFiles() {
    setSavedDocument(current => current?.receipt ? undefined : current)
  }
  const [savedInteraction, setSavedInteraction] = useState(0)
  const [savedFading, setSavedFading] = useState(false)
  useLayoutEffect(() => {
    if (savedDocument) window.scrollTo(0, 0)
  }, [savedDocument])
  useEffect(() => {
    if (!savedDocument) return
    setSavedFading(false)
    if (choosingFile) return
    const fade = setTimeout(() => setSavedFading(true), 3000)
    // Hiding this notice never removes the published file or its archive entry.
    // Identity guards prevent an older dismissal from hiding a newer save.
    const dismiss = setTimeout(() => {
      setSavedDocument((current) => (current === savedDocument ? undefined : current))
    }, 3300)
    return () => {
      clearTimeout(fade)
      clearTimeout(dismiss)
    }
  }, [savedDocument, savedInteraction, choosingFile])
  const pdfController = useRef<AbortController | undefined>(undefined)
  const [pdfProgress, setPdfProgress] = useState<PdfProgress>()
  const [pdfCancelling, setPdfCancelling] = useState(false)
  useEffect(() => () => pdfController.current?.abort(), [])
  const [documents, setDocuments] = useState<SavedDocument[]>([])
  const [exportRequest, setExportRequest] = useState<{
    ids: string[]
    combined: boolean
    quick?: boolean
  }>()
  const [tablePreviewLimit, setTablePreviewLimit] = useState({ names: 100, warnings: 100 })
  const [tablePreview, setTablePreview] = useState<
    | { data: TablePreview; revision: number; stream?: undefined }
    | {
        data: Pick<TablePreview, 'updated' | 'names' | 'warnings' | 'sheets'>
        revision: number
        stream: NativeTablePreview
      }
  >()
  const tablePanel = usePreviewFocus(!!tablePreview, '[data-table-import-trigger]',busy,
    ()=>void perform(discardTablePreview),!!confirmation)
  const [tableOffsets, setTableOffsets] = useState({ names: 0, warnings: 0 })
  const [tableImporting, setTableImporting] = useState(false)
  const tableAbort = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => tableAbort.current?.abort(), [])
  const legacyTableLease = tablePreview && !tablePreview.stream ? tablePreview.data.lease : undefined
  useEffect(() => {
    const id = legacyTableLease
    return () => {
      if (id) void releaseTableInBackground(id).catch(() => {})
    }
  }, [legacyTableLease])
  useEffect(() => {
    if (
      searchCleanupFailure.current ||
      !streamedSearch ||
      !native ||
      !searchRequest?.query.trim() ||
      busy ||
      record ||
      editing ||
      batchCheck ||
      preview ||
      tablePreview ||
      page !== 'records'
    )
      return
    const controller = new AbortController(),
      { moduleId, query } = searchRequest,
      revision = native.revision
    const preset = readingPreset
    const ids = snapshot.records.filter((row) => row.moduleId === moduleId).map((row) => row.id)
    const old = bodySearchResults[moduleId]
    if (old?.revision === revision && old.query === query.trim() && old.presetKey === JSON.stringify(preset))
      return
    searchAbort.current = controller
    setSearchingModule(moduleId)
    // 已由用户主动提交；立即排入受取消与租约清理保护的队列，不再等待输入防抖。
    {
      const task = searchQueue.current
        .catch(() => {})
        .then(async () => {
          if (controller.signal.aborted) return
          try {
            if (searchCleanupFailure.current) throw searchCleanupFailure.current
            const result = await searchNativeBodies(port, ids, revision, query, preset, controller.signal)
            if (!controller.signal.aborted) setBodySearchResults({ [moduleId]: result })
          } catch (error) {
            if (error instanceof BodySearchCleanupError) {
              searchCleanupFailure.current = error
              setError(error.message)
              throw error
            }
            if (!controller.signal.aborted)
              setError(error instanceof Error ? error.message : '正文搜索失败，请重试。')
          } finally {
            if (!controller.signal.aborted) setSearchingModule('')
          }
        })
      searchQueue.current = task
      void task.catch(() => {})
    }
    return () => {
      controller.abort()
      if (searchAbort.current === controller) searchAbort.current = undefined
      setSearchingModule((current) => (current === moduleId ? '' : current))
    }
  }, [
    streamedSearch,
    native?.revision,
    searchRequest,
    busy,
    record,
    editing,
    batchCheck,
    preview,
    tablePreview,
    page,
    readingPreset,
    snapshot.records
  ])
  const availableBodySearch = Object.fromEntries(
    Object.entries(bodySearchResults).filter(
      ([, result]) =>
        result.revision === native?.revision &&
        result.presetKey === JSON.stringify(readingPreset)
    )
  )
  async function commit(next: MobileSnapshot) {
    if (!native) throw new Error('本机数据尚未读取。')
    if (snapshot.records.some((r) => deferredRef.current.has(r.id)))
      throw new Error('正文尚未完整读取，未保存不完整数据。')
    setNotice('正在后台校验并编码待保存数据…')
    const candidate = { ...next, exportedAt: new Date().toISOString() }
    let validated: MobileSnapshot,
      revision: number,
      json: string | null = null
    if (
      Capacitor.getPlatform() === 'android' &&
      port.beginSnapshotEdit &&
      port.appendSnapshotEdit &&
      port.finishSnapshotEdit &&
      port.cancelSnapshotEdit
    ) {
      const prepared = await prepareUploadInBackground(candidate)
      validated = prepared.snapshot
      let upload: { id: string } | undefined
      try {
        upload = await port.beginSnapshotEdit({
          expectedRevision: native.revision,
          bytes: prepared.bytes,
          sha256: prepared.sha256
        })
        setNotice('正在保存数据，请保持应用打开…')
        for (let index = 0; index < prepared.count; index++) {
          const base64 = await uploadChunkInBackground(prepared.id, index)
          await port.appendSnapshotEdit({ id: upload.id, index, base64 })
        }
        revision = (await port.finishSnapshotEdit({ id: upload.id })).revision
      } finally {
        try {
          if (upload) await port.cancelSnapshotEdit({ id: upload.id })
        } finally {
          await closeUploadInBackground(prepared.id)
        }
      }
    } else {
      const prepared = await prepareResponsiveEdit(candidate)
      validated = prepared.snapshot
      json = prepared.json
      setNotice('正在保存数据，请保持应用打开…')
      revision = (await port.commitEdit({ json: prepared.json, expectedRevision: native.revision })).revision
    }
    setSnapshot(validated)
    setNative((current) => current && { ...current, json, revision })
    document.documentElement.dataset.theme = validated.settings.theme
    return { snapshot: validated, revision }
  }
  /**
   * 确认危险操作后发送轻量列表命令；安全提交失败时维持当前数据。
   * @param action - 明确的排序、删除或其他列表动作。
   * @returns 无返回值；成功后仅更新列表快照及原生版本。
   */
  async function act(action: DataAction) {
    if (action.type === 'delete' || action.type === 'clear' || action.type === 'delete-records') {
      const description =
        action.type === 'delete-records'
          ? `批量删除已选 ${action.ids.length} 个场次及其已保存正文？未选场次、模组和角色卡会保留。`
          : action.type === 'clear'
            ? '清空全部模组、场次和角色卡？归档文件会保留。'
            : action.kind === 'module'
              ? '删除此模组及其全部场次？角色卡会保留并解除此模组归属。'
              : action.kind === 'character'
                ? '删除此角色卡？参与者姓名会保留，角色关联会解除。'
                : '删除此场次及已保存正文？'
      if (!(await confirmOperation(description))) return
    }
    if (!native) throw new Error('本机数据尚未读取。')
    // Older native clients rebuild moduleId only from moduleIds on deletion. In the rare
    // legacy-only case use the existing complete, revision-checked transaction instead.
    if (action.type === 'delete' && action.kind === 'module' &&
        snapshot.characters.some(c => hasLegacyPrimary(c) && c.moduleId !== action.id)) {
      const complete = await loadContent(snapshot.records.map(row => row.id))
      const next = await applyAction(complete, action)
      await commit(next)
      setRecord(current => current && next.records.find(row => row.id === current.id))
      setNotice('操作已保存。')
      return
    }
    const next = await applyAction(snapshot, action)
    const before = snapshot
    // 先展示待保存的列表位置，但不解锁第二次写入；安全提交失败必须回到原列表。
    setSnapshot(next)
    setNotice(action.type === 'reorder' ? '正在保存排序…' : '正在保存操作…')
    let result: Awaited<ReturnType<LogbookPort['commitAction']>>
    try {
      result = await port.commitAction({ action, expectedRevision: native.revision })
    } catch (reason) {
      setSnapshot(before)
      setNotice('本次操作未保存，列表已恢复。')
      throw new Error(
        '本次操作未保存，列表已恢复。' + (reason instanceof Error ? reason.message : '请重新读取。')
      )
    }
    // 安全提交后确认时间/版本；失效的大 JSON 缓存不用于自动备份。
    setSnapshot({ ...next, exportedAt: result.exportedAt })
    setNative((current) => current && { ...current, json: null, revision: result.revision })
    if (action.type === 'delete' || action.type === 'clear' || action.type === 'delete-records') {
      setRecord((current) => current && next.records.find((item) => item.id === current.id))
      setSelectedCharacter((current) => (next.characters.some((item) => item.id === current) ? current : ''))
    }
    setNotice(action.type === 'reorder' ? '排序已保存。' : '操作已保存。')
  }
  async function probeIOS(ids: string[], onResult?: (record: SessionRecord) => void, control?: FetchControl) {
    if (!native) throw new Error('本机数据尚未读取。')
    const { fetched, saved, preserved } = await stagedFetch(
      port,
      snapshot,
      ids,
      native.revision,
      onResult ?? (() => {}),
      ({ completed, total, succeeded, failed }) => {
        // 检测弹窗持有本轮真实计数；避免每场结果再让外层整张列表重绘。
        if (!onResult)
          setNotice(`正在检测：${completed}/${total}，成功 ${succeeded}，失败 ${failed}。整批尚未保存。`)
      },
      { deferred: deferredRef.current, read: readBodies },
      control
    )
    if (saved) {
      const updates = new Map(fetched.filter(r => !preserved.has(r.id)).map((r) => [r.id, r]))
      const deferred = new Set(deferredRef.current)
      for (const row of snapshot.records)
        if (row.rawContent !== undefined || row.manualContent !== undefined) deferred.add(row.id)
      for (const row of fetched) if (row.status === 'valid') deferred.add(row.id)
      replaceDeferred(deferred)
      const next: MobileSnapshot = {
        ...snapshot,
        exportedAt: saved.exportedAt,
        records: snapshot.records.map(
          ({ rawContent, manualContent, ...metadata }) => updates.get(metadata.id) ?? metadata
        )
      }
      setSnapshot(next)
      setNative((current) => current && { ...current, json: null, revision: saved.revision })
      if (record) {
        try {
          const content = await port.getRecordContent({ ids: [record.id], expectedRevision: saved.revision })
          if (content.revision !== saved.revision) throw new Error('数据已变化。')
          const complete = mergeRecordContent(next, await readInBackground(content.json), [record.id])
          deferred.delete(record.id)
          replaceDeferred(new Set(deferred))
          setSnapshot(complete)
          setRecord(complete.records.find((row) => row.id === record.id))
        } catch {
          setRecord(undefined)
          setError('检测结果已保存；正文暂未能重新显示，请从列表重试。')
        }
      }
    }
    const failed = fetched.filter((r) => r.status !== 'valid').length
    const retained = preserved.size ? '，已保留 ' + preserved.size + ' 场原记录' : ''
    const summary = '检测完成，成功 ' + (fetched.length - failed) + ' 场，失败 ' + failed + ' 场' + retained + '。'
    if (failed && !onResult) setError(fetched.length === 1 ? fetched[0]?.lastError || summary : summary)
    else setNotice(summary)
  }
  /** @param ids - 用户选定的场次；只获取在线目标。 @returns 获取全部结束后一次校验／事务提交，失败不发布未保存结果。 */
  async function probe(ids: string[], onResult?: (record: SessionRecord) => void, options?: FetchControl) {
    const control: FetchControl = {
      ...options,
      confirmMedia: async (name) => {
        if (options?.signal?.aborted || !window.confirm('「' + name + '」新日志只有附件。要先备份旧版，再用附件替换本场正文吗？')) return false
        await exportBackup(false)
        return true
      },
      confirmDifference: async (name, warning) => {
        if (!(await confirmOperation('「' + name + '」' + warning + ' 确认线上改稿无误后，可先将旧版完整备份到归档目录，再替换本场。继续吗？'))) return false
        await exportBackup(false)
        return true
      }
    }
    checkFetchActive(control.signal)
    if (Capacitor.getPlatform() === 'ios') return probeIOS(ids, onResult, control)
    const complete = await loadContent(snapshot.records.map((r) => r.id))
    const wanted = new Set(ids)
    const targets = complete.records.filter(
      (item) => wanted.has(item.id) && item.sourceType === 'online' && !item.manualContent
    )
    const fetched = await fetchRecords(port, targets, {
      ...control,
      onResult,
      onProgress: ({ completed, total, succeeded, failed }) => {
        if (!onResult)
          setNotice(`正在获取正文：${completed}/${total}，成功 ${succeeded}，失败 ${failed}。尚未保存。`)
      }
    })
    const updates = new Map<string,SessionRecord>()
    fetched.forEach((item, index) => {
      const old = targets[index]!
      if (item.status === 'valid')
        updates.set(item.id, reconcileLog(item, old, complete.records.filter((row) => row.moduleId === item.moduleId)))
      else if (!old.rawContent?.messages.length) updates.set(item.id, item)
    })
    const next = { ...complete, records: complete.records.map((item) => updates.get(item.id) ?? item) }
    checkFetchActive(control.signal)
    if (updates.size) {
      control.onCommitting?.()
      await commit(next)
    }
    if (record) setRecord(next.records.find((r) => r.id === record.id))
    const failures = fetched.filter((r) => r.status !== 'valid').length
    const summary =
      '获取完成：' + (fetched.length - failures) + ' 个成功，' + failures + ' 个失败。已有正文在失败时保留。'
    if (failures) setError(summary)
    else setNotice(summary)
  }
  /** @param format - 确认的格式。 @returns 已校验文件发布后显示完成；PDF 逐页写私有暂存，取消/失败不发布当前文件。 */
  async function exportSelected(format: ExportFormat, patch: ExportPatch) {
    if (!exportRequest) return
    clearSavedFiles()
    if (exportRequest.quick && record && format === 'txt' && exportRequest.ids[0] === record.id) {
      await exportText(record, exportPreset(readingPreset, record.moduleId, patch))
      setExportRequest(undefined)
      return
    }
    const controller = format === 'pdf' ? new AbortController() : undefined
    pdfController.current = controller
    setPdfCancelling(false)
    if (controller) setPdfProgress({ stage: 'layout', completed: 0, total: 0 })
    const savedFiles: SavedDocument[] = []
    let source: NativeExportSession | undefined
    try {
      // 详情页已经读过的一场直接复用；整批或尚未读取的正文留在后台，避免重复读一场反而变慢。
      if (
        Capacitor.getPlatform() === 'android' &&
        (exportRequest.ids.length > 1 || exportRequest.ids.some((id) => deferredRef.current.has(id)))
      ) {
        if (!native) throw new Error('本机数据尚未读取。')
        source = await openNativeExportSession(port, exportRequest.ids, native.revision, controller?.signal)
      }
      const loaded = source ? snapshot : await loadContent(exportRequest.ids)
      const selected = loaded.records
        .filter((r) => exportRequest.ids.includes(r.id))
        .sort((a, b) => a.order - b.order)
      if (!selected.length) throw new Error('所选场次已不存在，请重新选择。')
      const groups = exportRequest.combined
        ? snapshot.modules
            .map((m) => selected.filter((r) => r.moduleId === m.id))
            .filter((rows) => rows.length)
        : selected.map((r) => [r])
      const failed: string[] = []
      for (const [groupIndex, group] of groups.entries()) {
        checkPdfCancellation(controller?.signal)
        const available = group.filter(
          (r) => r.rawContent || r.manualContent !== undefined || (source && deferredRef.current.has(r.id))
        )
        failed.push(...group.filter((r) => !available.includes(r)).map((r) => r.name + '：没有正文'))
        if (!available.length) continue
        let staging: string | undefined
        try {
          // The browser validation adapter also implements the spool; only iOS keeps its full-file writer.
          if (controller && Capacitor.getPlatform() !== 'ios') staging = (await port.beginPdfArchive()).id
          const module = snapshot.modules.find((m) => m.id === available[0]!.moduleId)!
          const filters = exportPreset(readingPreset, module.id, patch)
          let latest: PdfProgress = { stage: 'layout', completed: 0, total: 0 }
          const file =
            format === 'pdf'
              ? Capacitor.getPlatform() === 'android'
                ? await generateNativePdf(
                    port,
                    staging!,
                    module,
                    available,
                    filters,
                    exportRequest.combined,
                    controller!.signal,
                    (progress) => {
                      latest = { ...progress, fileIndex: groupIndex + 1, fileTotal: groups.length }
                      setPdfProgress(latest)
                    },
                    source
                      ? await source.file(
                          module,
                          available,
                          filters,
                          'txt',
                          exportRequest.combined
                        )
                      : undefined
                  )
                : await createExport(
                    module,
                    available,
                    filters,
                    format,
                    exportRequest.combined,
                    controller
                      ? {
                          signal: controller.signal,
                          onProgress: (progress) => {
                            latest = { ...progress, fileIndex: groupIndex + 1, fileTotal: groups.length }
                            setPdfProgress(latest)
                          },
                          write: staging
                            ? (bytes) => port.appendPdfArchive({ id: staging!, base64: encodeBase64(bytes) })
                            : undefined
                        }
                      : undefined
                  )
              : source
                ? await source.file(module, available, filters, format, exportRequest.combined)
                : await exportInBackground(
                    module,
                    available,
                    filters,
                    format,
                    exportRequest.combined
                  )
          checkPdfCancellation(controller?.signal)
          if (controller) setPdfProgress({ ...latest, stage: 'save' })
          const saved = staging
            ? await port.finishPdfArchive({ id: staging, name: file.name })
            : await saveGeneratedExport(port, file)
          savedFiles.push(saved)
        } catch (reason) {
          if (reason instanceof DOMException && reason.name === 'AbortError') throw reason
          failed.push(group[0]!.name + '：' + (reason instanceof Error ? reason.message : '导出失败'))
        } finally {
          if (staging) await port.cancelPdfArchive({ id: staging })
        }
      }
      setExportRequest(undefined)
      showSavedFiles(savedFiles, failed.length
        ? '已保存 ' + savedFiles.length + ' 个文件，部分场次未导出。'
        : '导出完成：' + savedFiles.length + ' 个文件保存并回读校验。')
      if (failed.length) setError(failed.join('；'))
    } catch (reason) {
      const cancelled = reason instanceof DOMException && reason.name === 'AbortError'
      if (savedFiles.length) {
        const prefix = cancelled ? '已取消 PDF 导出，' : '导出未全部完成，'
        showSavedFiles(savedFiles, prefix + '已保留 ' + savedFiles.length + ' 个文件。')
      }
      if (!cancelled) throw reason
      setExportRequest(undefined)
      if (!savedFiles.length) setNotice('已取消 PDF 导出；当前文件未保存，已完成的文件保留。')
    } finally {
      try {
        if (source) await source.close()
      } finally {
        pdfController.current = undefined
        setPdfProgress(undefined)
        setPdfCancelling(false)
      }
    }
  }
  async function exportTables(format: 'csv' | 'xlsx') {
    clearSavedFiles()
    // 只读取手动场次正文；在线缓存无需为表格冷读，未加载正文不能当作空白导出。
    const loaded = await loadContent(
      snapshot.records.filter((record) => record.sourceType === 'manual').map((record) => record.id)
    )
    const file = createRecordTableExport(
      { ...loaded, records: [...loaded.records].sort((a, b) => a.order - b.order) },
      format
    )
    const saved = await port.writeArchive({ name: file.name, mime: file.mime, base64: encodeBase64(file.bytes) })
    showSavedFiles([saved], '记录表格已保存并回读校验：1 个文件。')
  }
  /** 保存含手动正文列的空白模板，使用现有新建、回读和登记接口。@param format 模板格式。@returns 无返回值。 */
  async function exportTemplate(format: 'csv' | 'xlsx') {
    clearSavedFiles()
    const bytes =
      format === 'csv'
        ? new TextEncoder().encode(buildTableImportTemplateCsv())
        : buildTableImportTemplateXlsx()
    const saved = await port.writeArchive({
      name: 'COC跑团记录导入模板.' + format,
      mime: format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      base64: encodeBase64(bytes)
    })
    showSavedFiles([saved], '空白模板已保存并回读校验。')
  }
  /** 保留原忙锁与错误反馈，同时将保存失败传回检测面板，避免显示检测完毕。@param ids 所选场次。@param onResult 内存结果回调。@returns 已保存时完成，失败时拒绝。 */
  async function runBatchChecks(ids: string[], onResult: (record: SessionRecord) => void, control?: FetchControl) {
    if (busyLock.current) throw new Error('当前操作尚未结束。')
    let failure: unknown
    await perform(async () => {
      try {
        await probe(ids, onResult, control)
      } catch (error) {
        failure = error
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
      }
    })
    if (failure) throw failure
  }
  async function previewTable(kind: 'records' | 'characters') {
    if (!native) return
    const revision = native.revision
    if (native.tableStreamVersion === 1) {
      const controller = new AbortController()
      tableAbort.current = controller
      flushSync(() => setTableImporting(true))
      let progressTimer: ReturnType<typeof setTimeout> | undefined
      try {
        if (!(await paintImportFeedback(controller.signal))) return
        const selected = await port.openBackup({
          kind: kind === 'records' ? 'record-table' : 'character-table',
          stream: true,
          expectedRevision: revision
        })
        if (selected.cancelled) return
        if (!selected.tableSource) throw new Error('未取得完整表格来源，请重新选择。')
        // 选择文件时不显示应用进度；快速完成不闪提示，慢操作保留轻量取消入口。
        progressTimer = setTimeout(() => setNotice('正在读取并校验表格，完成后可预览确认…'), 500)
        const stream = await previewNativeTable(port, selected.tableSource, kind, controller.signal, tableCacheNames(snapshot))
        if (nativeRef.current?.revision !== revision || stream.revision !== revision) {
          await port.cancelTableStage!({ id: stream.id })
          throw new Error('数据已变化，请重新选择表格。')
        }
        setTableOffsets({ names: 0, warnings: 0 })
        setTablePreview({ data: stream, stream, revision })
        setNotice('')
      } finally {
        clearTimeout(progressTimer)
        tableAbort.current = undefined
        setTableImporting(false)
        setNotice('')
      }
      return
    }
    const selected = await port.openBackup({ kind: kind === 'records' ? 'record-table' : 'character-table' })
    if (selected.cancelled || !selected.base64 || !selected.name) return
    const data = await importTableInBackground(
      tablePreviewBaseline(snapshot),
      selected.base64,
      selected.name,
      kind,
      revision
    )
    if (nativeRef.current?.revision !== revision) {
      if (data.lease) await releaseTableInBackground(data.lease)
      throw new Error('数据已变化，请重新选择表格。')
    }
    setTablePreviewLimit({ names: 100, warnings: 100 })
    setTablePreview({ data, revision })
  }
  async function discardTablePreview() {
    if (tablePreview?.stream) await port.cancelTableStage!({ id: tablePreview.stream.id })
    else if (tablePreview?.data.lease) await releaseTableInBackground(tablePreview.data.lease)
    setTablePreview(undefined)
  }
  async function tablePage(kind: 'names' | 'warnings', offset: number) {
    if (!tablePreview?.stream || !port.readTablePreview) return
    const current = tablePreview.stream
    const result = await port.readTablePreview({ id: current.id, kind, offset, limit: 100 })
    const total = kind === 'names' ? current.namesCount : current.warningsCount
    if (
      result.total !== total ||
      result.values.length !== Math.min(100, total - offset) ||
      result.values.some((value) => typeof value !== 'string')
    )
      throw new Error('表格预览分页校验失败，请重新选择表格。')
    const stream = { ...current, [kind]: result.values }
    setTablePreview({ data: stream, stream, revision: current.revision })
    setTableOffsets((previous) => ({ ...previous, [kind]: offset }))
  }
  async function importCoc7() {
    if (!native) return
    const revision = native.revision
    let imported: ReturnType<typeof previewCoc7Import>
    if (native.tableStreamVersion === 1) {
      const controller = new AbortController()
      tableAbort.current = controller
      flushSync(() => setTableImporting(true))
      let progressTimer: ReturnType<typeof setTimeout> | undefined
      try {
        if (!(await paintImportFeedback(controller.signal))) return
        const selected = await port.openBackup({
          kind: 'character-table',
          stream: true,
          coc7Template: true,
          expectedRevision: revision
        })
        if (selected.cancelled) return
        if (!selected.tableSource) throw new Error('未取得完整角色卡来源，请重新选择。')
        if (selected.tableSource.revision !== revision) {
          await port.cancelTableStage!({ id: selected.tableSource.id })
          throw new Error('数据已变化，请重新选择角色卡。')
        }
        progressTimer = setTimeout(() => setNotice('正在读取并校验角色卡…'), 500)
        imported = await previewNativeCoc7(port, selected.tableSource, controller.signal)
      } finally {
        clearTimeout(progressTimer)
        tableAbort.current = undefined
        setTableImporting(false)
        setNotice('')
      }
    } else {
      const selected = await port.openBackup({ kind: 'character-table' })
      if (selected.cancelled || !selected.base64 || !selected.name) return
      imported = previewCoc7Import(decodeBase64(selected.base64), selected.name)
    }
    if (nativeRef.current?.revision !== revision) throw new Error('数据已变化，请重新选择角色卡。')
    setNotice('')
    setSaveStatus('')
    setEditing({
      draft: { kind: 'character', value: imported.character },
      revision,
      importSummary: {
        skippedSkills: imported.skippedSkills,
        warnings: imported.warnings,
        issues: imported.issues
      }
    })
    window.scrollTo(0, 0)
  }
  async function confirmTable() {
    if (!tablePreview || !native || native.revision !== tablePreview.revision)
      throw new Error('数据已变化，请重新选择表格。')
    if (
      tablePreview.data.updated &&
      !(await confirmOperation(
        '将覆盖更新预览中列出的 ' + tablePreview.data.updated + ' 场手动正文，其他场次保留。确认继续？'
      ))
    )
      return
    if (nativeRef.current?.revision !== tablePreview.revision) throw new Error('数据已变化，请重新选择表格。')
    if (tablePreview.stream) {
      setNotice('正在保存表格数据…')
      const id = tablePreview.stream.id
      let result: Awaited<ReturnType<typeof confirmNativeTable>>
      try {
        result = await confirmNativeTable(port, id)
      } catch (error) {
        setTablePreview(undefined)
        throw error
      }
      setTablePreview(undefined)
      setNative((current) => current && { ...current, json: null, revision: result.revision })
      try {
        const overview = await port.getOverview()
        await reload(Promise.resolve(overview))
        if (overview.revision === result.revision && (tablePreview.stream.invalidated || !tablePreview.data.updated)) {
          const changed = new Set(tablePreview.stream.invalidated)
          const cached = new Map(snapshot.records
            .filter((r) => !changed.has(r.id) && deferredRef.current.has(r.id) &&
              (r.rawContent !== undefined || r.manualContent !== undefined))
            .map((r) => [r.id, r]))
          if (cached.size) {
            setSnapshot((next) => ({...next, records: next.records.map((row) => {
              const old = cached.get(row.id)
              return old ? {...row, rawContent: old.rawContent, manualContent: old.manualContent} : row
            })}))
            replaceDeferred(new Set([...deferredRef.current].filter((id) => !cached.has(id))))
          }
        }
      } catch (error) {
        setNotice('表格已保存。')
        throw new Error(
          '表格已保存，但列表刷新失败，请重开应用。' + (error instanceof Error ? error.message : '')
        )
      }
      setNotice('表格数据已保存。' + (result.warning ?? ''))
      return
    }
    if (port.commitTable) {
      setNotice('正在后台校验表格数据…')
      const started = onTableTiming ? performance.now() : undefined
      const useDelta = native.tableDeltaVersion === 1 && !!port.commitTableDelta && !!tablePreview.data.lease
      const prepared = useDelta
        ? await confirmTableInBackground(tablePreview.data.lease!, tablePreview.revision, !!onTableTiming)
        : await prepareInBackground(tablePreview.data.next, !!onTableTiming)
      const preparedAt = started === undefined ? undefined : performance.now()
      // Verify only the manual bodies targeted by this import. Unrelated
      // deferred records never cross the bridge or enter the preview.
      const written = new Set(prepared.snapshot.records.filter((r) => r.manualContent !== undefined).map((r) => r.id))
      const wanted = [...written].filter((id) => deferredRef.current.has(id))
      const original = wanted.length ? mergeRecordContent(snapshot, await readBodies(wanted), wanted) : snapshot
      const restored = refreshedTableViews(restoreTableBodies(prepared.snapshot, original), written)
      if (nativeRef.current?.revision !== tablePreview.revision)
        throw new Error('数据已变化，请重新选择表格。')
      setNotice('正在保存新增场次和明确更新的手动正文…')
      const bridgeAt = started === undefined ? undefined : performance.now()
      const result = await (useDelta ? port.commitTableDelta! : port.commitTable).call(port, {
        json: prepared.json,
        expectedRevision: tablePreview.revision,
        ...(onTableTiming ? { measure: true } : {})
      })
      const receivedAt = started === undefined ? undefined : performance.now()
      replaceDeferred(new Set([...deferredRef.current].filter((id) => !written.has(id))))
      setSnapshot({
        ...restored,
        exportedAt: result.exportedAt ?? prepared.snapshot.exportedAt
      })
      setNative((current) => current && { ...current, json: null, revision: result.revision })
      if (
        onTableTiming &&
        started !== undefined &&
        preparedAt !== undefined &&
        bridgeAt !== undefined &&
        receivedAt !== undefined
      ) {
        // Diagnostics must never turn an already committed save into a reported failure.
        try {
          onTableTiming({
            clock: 'webview-monotonic',
            totalMs: receivedAt - started,
            prepareRoundTripMs: preparedAt - started,
            bridgeRoundTripMs: receivedAt - bridgeAt,
            ...(prepared.timing ? { worker: prepared.timing } : {}),
            ...(result.timing ? { native: result.timing } : {})
          })
        } catch {
          /* The successful commit and normal UI completion remain authoritative. */
        }
      }
    } else {
      const complete = await loadContent(snapshot.records.map((r) => r.id))
      if (nativeRef.current?.revision !== tablePreview.revision)
        throw new Error('数据已变化，请重新选择表格。')
      await commit(restoreTableBodies(tablePreview.data.next, complete))
    }
    setTablePreview(undefined)
    setNotice(tablePreview.data.updated ? '表格数据已添加或更新并保存。' : '表格数据已添加并保存。')
  }
  async function runAutoBackup(manual = false) {
    const started = nativeRef.current
    if (!started || busyLock.current || autoBackupLock.current || !started.archive.valid) return
    autoBackupLock.current = true
    setBackingUp(true)
    try {
      const result = await port.automaticBackup({
        expectedRevision: started.revision
      })
      setNative((current) =>
        current && current.archive.uri === started.archive.uri
          ? { ...current, lastAutoBackupAt: result.savedAt, lastAutoBackupRevision: result.revision }
          : current
      )
      if (manual)
        setNotice('自动备份已保存：' + result.document.name + (result.warning ? '。' + result.warning : ''))
      else if (result.warning) setError(result.warning)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '自动备份失败，请检查保存位置。')
    } finally {
      autoBackupLock.current = false
      setBackingUp(false)
    }
  }
  useEffect(() => {
    if (!native?.archive.valid || tablePreview || preview) return
    const due = automaticBackupDelay(
      snapshot,
      native.lastAutoBackupAt,
      Date.now(),
      native.revision,
      native.lastAutoBackupRevision
    )
    if (due === undefined) return
    let timer: ReturnType<typeof setTimeout>
    const attempt = () => {
      if (busyLock.current || autoBackupLock.current) timer = setTimeout(attempt, 1000)
      else void runAutoBackup()
    }
    timer = setTimeout(attempt, Math.min(due, 2147483647))
    return () => clearTimeout(timer)
  }, [
    snapshot,
    native?.revision,
    native?.archive.valid,
    native?.lastAutoBackupAt,
    native?.lastAutoBackupRevision,
    tablePreview,
    preview
  ])
  const backHandler = useRef<() => void>(() => {})
  useNavigationGestures(() => backHandler.current(), requestHome)
  /** @returns 无返回值；回桌面仅后台化，不清除草稿；写入期间拒绝应用内退出。 */
  useEffect(()=>{
    if(!fetchNext||busy||editing||!native||busyLock.current)return
    setFetchNext(undefined)
    if(native.revision!==fetchNext.revision||!snapshot.records.some(r=>r.id===fetchNext.id)){setNotice('场次已变化，请从批量检测重新获取。');return}
    void perform(()=>probe([fetchNext.id]))
  },[fetchNext,editing,busy,native?.revision])
  function requestHome() {
    window.dispatchEvent(new Event('logbook-gesture-reset'))
    if (busyLock.current) {
      setNotice('数据正在处理，请完成后再返回桌面。')
      return
    }
    if (Capacitor.getPlatform() === 'android') void CapacitorApp.minimizeApp()
    else if (process.env.NODE_ENV === 'development')
      setNotice('浏览器预览：已请求返回手机桌面，草稿和数据未清除。')
  }
  backHandler.current = () => {
    dismissReaderReturn()
    if (confirmationResolver.current) {
      resolveConfirmation(false)
      return
    }
    // 先关闭应用内下拉；第二次返回才进入原有编辑/导出保护逻辑。
    if (document.querySelector('[data-app-dropdown]')) {
      window.dispatchEvent(new Event('logbook-dropdown-close'))
      return
    }
    if (document.querySelector('.body-edit-backdrop')) {
      if (!busyLock.current) window.dispatchEvent(new Event('logbook-body-cancel'))
      return
    }
    if (tools) {
      if (!busyLock.current) setTools(undefined)
      return
    }
    if (tableImporting) {
      tableAbort.current?.abort()
      setNotice('正在取消表格导入…')
      return
    }
    if (busyLock.current && (editing || preview || exportRequest || tablePreview || batchCheck)) {
      setNotice('操作进行中，请稍候。')
      return
    }
    if (preview) void perform(discardBackupPreview)
    else if (batchCheck) setBatchCheck(false)
    else if (exportRequest) setExportRequest(undefined)
    else if (tablePreview) void perform(discardTablePreview)
    else if (editing) window.dispatchEvent(new Event('logbook-editor-back'))
    else if (record) closeReader()
    else if (page === 'journal') closeJournal()
    else if (page === 'characters' && pickingImage) setPickingImage(false)
    else if (selectedCharacter) setSelectedCharacter('')
    else if (page !== 'records') setPage('records')
    else if (Capacitor.getPlatform() === 'android') void CapacitorApp.minimizeApp()
  }
  useEffect(() => {
    const browserBack = () => backHandler.current()
    window.addEventListener('logbook-back', browserBack)
    let disposed = false
    let remove: (() => Promise<void>) | undefined
    if (Capacitor.getPlatform() === 'android')
      void CapacitorApp.addListener('backButton', browserBack).then((handle) => {
        if (disposed) void handle.remove()
        else remove = () => handle.remove()
      })
    let removeResume: (() => Promise<void>) | undefined
    if (Capacitor.isNativePlatform())
      void CapacitorApp.addListener('appStateChange', (state) => {
        window.dispatchEvent(new Event('logbook-gesture-reset'))
        if (state.isActive) void checkForeground()
      }).then((handle) => {
        if (disposed) void handle.remove()
        else removeResume = () => handle.remove()
      })
    return () => {
      disposed = true
      window.removeEventListener('logbook-back', browserBack)
      void remove?.()
      void removeResume?.()
    }
  }, [])
  /** @returns 无返回值；回前台只检查版本和授权，原数据/草稿未变时不重读或弹提示。 */
  async function checkForeground() {
    if (busyLock.current) return
    try {
      const current = nativeRef.current
      const status = await port.getStatus()
      if (busyLock.current || !current || nativeRef.current !== current) return
      if (status.revision !== current.revision) {
        if (!document.querySelector('.editor')) await perform(reload, true)
        // 草稿仍基于旧快照，不能把新版本序号配给旧数据；保存时应拒绝陈旧覆盖。
        else
          setNative({
            ...current,
            archive: status.archive,
            lastAutoBackupAt: status.lastAutoBackupAt,
            lastAutoBackupRevision: status.lastAutoBackupRevision
          })
      } else setNative({ ...current, ...status })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存位置检查失败。')
    }
  }
  function startEdit(draft: Edit) {
    if (native && !busyLock.current) {
      setNotice('')
      setSaveStatus('')
      setEditing({ draft, revision: native.revision })
    }
  }
  function newModule() {
    startEdit({
      kind: 'module',
      value: {
        id: crypto.randomUUID(),
        name: '',
        playStatus: 'not_started',
        kps: [],
        pairs: [],
        order: snapshot.modules.length,
        collapsed: false,
        createdAt: '',
        updatedAt: ''
      }
    })
  }
  /**
   * 建立空名称草稿，序号接续本模组当前最大值，不重排已有场次。
   * @param moduleId - 已存在的归属模组。
   * @param sourceType - 手动正文或在线日志来源。
   * @returns 无返回值；打开受保护的编辑页。
   */
  function newRecord(moduleId: string, sourceType: 'manual' | 'online' = 'manual') {
    if (!snapshot.modules.some((module) => module.id === moduleId)) return
    startEdit({
      kind: 'record',
      value: {
        id: crypto.randomUUID(),
        name: '',
        moduleId,
        sequenceNo:
          snapshot.records
            .filter((r) => r.moduleId === moduleId)
            .reduce((maximum, r) => Math.max(maximum, r.sequenceNo), 0) + 1,
        sourceType,
        status: sourceType === 'manual' ? 'manual' : 'pending',
        dateSource: 'none',
        manualContent: sourceType === 'manual' ? '' : undefined,
        order: snapshot.records.length,
        createdAt: '',
        updatedAt: ''
      }
    })
  }
  /** 先校验目标模组的全部正文，避免在概览上编辑、漏算同账号发言。 */
  function openTools(moduleId: string, recordId?: string) {
    if (!native) return
    void perform(async () => {
      await loadContent(snapshot.records.filter((row) => row.moduleId === moduleId).map((row) => row.id))
      setTools({ moduleId, recordId, revision: native.revision })
    }, 'read')
  }

  /** 保留打开时的版本，整库完整读取并校验，原生 CAS 提交成功才发布新正文。 */
  async function persistLogAction(
    moduleId: string,
    recordId: string,
    action: LogAction,
    revision: number
  ): Promise<void> {
    if (!native || busyLock.current) throw new Error('正在处理其他操作，请稍后保存。')
    if (nativeRef.current?.revision !== revision || native.revision !== revision)
      throw new Error('数据已变化，请取消后重新打开正文。')
    busyLock.current = true
    setBusy(true)
    try {
      searchAbort.current?.abort()
      await searchQueue.current
      if (searchCleanupFailure.current) throw searchCleanupFailure.current
      const current = await loadContent(snapshot.records.map((row) => row.id))
      const edited=organizeRecords(current,moduleId,recordId,action)
      const saved = await commit(edited)
      await recordChange(actionTitles[action.kind],current.records,saved.snapshot.records).catch(()=>setError('正文已保存，但无法记录撤销历史，请检查空间。'))
      if (record) setRecord(saved.snapshot.records.find((row) => row.id === record.id))
      // 连续修改团员时，只让本次保存所属的名册使用原生提交返回的新版本。
      if ((action.kind === 'rename' || action.kind === 'syncManualRoles') && tools) {
        setTools((opened) => (opened === tools ? { ...tools, revision: saved.revision } : opened))
      }
      setNotice(action.kind === 'syncManualRoles' ? '手动场次的团员身份已同步。' : action.kind === 'delete' ? '发言已删除，可在正文整理中恢复。' : '正文修改已保存。')
    } catch (error) {
      setNotice('')
      throw error
    } finally {
      busyLock.current = false
      setBusy(false)
    }
  }

  /** 提交失败时保持编辑草稿；带整理数据的手动场次必须与其完整正文一同提交。 */
  async function persistEdit(draft: Edit, format?: ManualFormat, fetchAfter=false, names?:string[]) {
    if (!editing || busyLock.current) return
    busyLock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    const previous =
      draft.kind === 'record' ? snapshot.records.find((row) => row.id === draft.value.id) : undefined
    const quiet =
      !previous ||
      draft.kind !== 'record' ||
      sameRecordSource(previous,draft.value)
    setQuietSaving(quiet)
    setSaveStatus(quiet ? '保存中…' : '')
    if (!quiet) setNotice('正在保存变更…')
    try {
      if (nativeRef.current?.revision !== editing.revision) throw new Error('数据已变化，请重新打开场次。')
      if (draft.kind === 'record' && previous && hasLogEdits(previous) &&
          !sameRecordSource(previous,draft.value)) {
        throw new Error('本场有本地修改。更换来源前，请先备份并在「正文整理」中恢复原始正文。')
      }
      if (draft.kind === 'record' && (
        (previous?.rawContent && previous.moduleId !== draft.value.moduleId) ||
        (draft.value.sourceType === 'manual' &&
          (previous?.rawContent || format || parseManual(draft.value.manualContent ?? '').log))
      )) {
        if (previous?.sourceType === 'manual' && previous.rawContent && !hasLogEdits(previous) && (
          previous.manualContent !== draft.value.manualContent || format
        ) && !(await confirmOperation('手动原文或格式已修改。重新解析会替换本场已有的整理、改名和删除记录，继续保存？'))) {
          setSaveStatus('')
          return
        }
        const complete = await loadContent(snapshot.records.map((row) => row.id))
        await commit(await prepareStructuredEdit(complete, draft, format, names))
        setNotice('')
      } else {
        const result = await saveEdit(port, snapshot, draft, editing.revision)
        setSnapshot(result.snapshot)
        setNative((current) => current && { ...current, json: result.json, revision: result.revision })
        if(fetchAfter&&!previous&&draft.kind==='record'&&draft.value.sourceType==='online')setFetchNext({id:draft.value.id,revision:result.revision})
      }
      setEditing(undefined)
      setRecord(undefined)
      if (quiet) setSaveStatus('已保存')
      else setNotice('修改已保存。')
    } catch (reason) {
      setSaveStatus('')
      throw reason
    } finally {
      setQuietSaving(false)
      busyLock.current = false
      setBusy(false)
    }
  }

  /** @returns 当前存储与授权；读取失败保留旧显示，不重置数据库。 */
  async function reload(prefetched?: ReturnType<LogbookPort['getOverview']>) {
    setNotice('正在读取列表与设置…')
    const state = await (prefetched ?? port.getOverview())
    const data = state.json ? await readOverviewInBackground(state.json) : emptySnapshot()
    const deferred = deferredIds(data, state.deferredRecordIds)
    setTools(undefined)
    setSnapshot(data)
    replaceDeferred(deferred)
    setNative({ ...state, json: null })
    setRecord(undefined)
    setSelectedCharacter((id) => (data.characters.some((character) => character.id === id) ? id : ''))
    setFailedSettings(undefined)
    setSettingsStatus('')
    document.documentElement.dataset.theme = data.settings.theme
    setNotice('')
  }
  /**
   * 串行化用户操作并显示失败，防止重复点击并发覆盖。
   * @param action - 一个完整操作，不读取其他应用数据。
   * @param quiet - true 为普通保存的页内状态，read 为无进度／保存文案的读取；false 保留重要操作进度。
   * @returns 无返回值；失败展示错误且不宣称保存成功。
   */
  async function perform(action: () => Promise<void>, quiet: boolean | 'read' = false) {
    if (busyLock.current) return
    busyLock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    setQuietSaving(!!quiet)
    setSaveStatus(quiet === true ? '保存中…' : '')
    try {
      searchAbort.current?.abort()
      await searchQueue.current
      if (searchCleanupFailure.current) throw searchCleanupFailure.current
      await action()
      if (quiet) {
        setNotice('')
        setSaveStatus(quiet === true ? '已保存' : '')
      }
    } catch (reason) {
      setSaveStatus('')
      setError(reason instanceof Error ? reason.message : '操作失败，请重试。')
      setNotice((current) =>
        current.startsWith('正在') || current.startsWith('请选择') ? '操作未完成，请查看错误提示。' : current
      )
    } finally {
      setQuietSaving(false)
      busyLock.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    void perform(() => reload(initialOverview))
  }, [])

  /** @param localFolder - iOS 用户明确选择本机应用目录；默认仍打开系统选择器。 @returns 校验成功后重新读取状态；取消不将首次配置标为成功。 */
  async function chooseArchive(localFolder = false) {
    const choice = await port.selectArchive(
      localFolder && Capacitor.getPlatform() === 'ios' ? { localFolder: true } : undefined
    )
    if (choice.cancelled) {
      setNotice('尚未确认新位置；原位置保持不动。')
      return
    }
    await reload()
    setNotice('归档位置已确认，并通过读写校验。')
  }
  /** @returns 仅生成预览，不在文件选择后自动恢复。 */
  async function discardBackupPreview() {
    if (preview && 'lease' in preview) {
      if (!port.cancelBackupStage) throw new Error('本机缺少私有暂存清理能力，请重开应用。')
      await port.cancelBackupStage({ id: preview.lease })
    }
    setPreview(undefined)
    setNotice('已取消导入，当前数据未改变。')
  }
  async function chooseBackup() {
    if (preview) await discardBackupPreview()
    setNotice('请选择备份文件；读取后将进行后台校验…')
    const streaming = native?.backupStreamVersion === 1
    const choice = await port.openBackup(
      streaming ? { kind: 'backup', stream: true, expectedRevision: native!.revision } : undefined
    )
    if (!choice.cancelled && streaming) {
      if (!choice.source) throw new Error('本机未提供完整备份流，未尝试整库载入。')
      setNotice('正在逐场校验并私有暂存完整备份，尚未覆盖数据…')
      setPreview(await previewNativeBackup(port, choice.source))
      setNotice('备份校验完成；请核对并确认，尚未覆盖当前数据。')
      return
    }
    if (choice.cancelled || !choice.base64) {
      setNotice('已取消选择备份，当前数据未改变。')
      return
    }
    setNotice('正在后台解码和校验备份，尚未写入数据…')
    setPreview(await previewBase64InBackground(choice.base64))
    setNotice('备份校验完成；请核对并确认，尚未覆盖当前数据。')
  }
  /**
   * 用户点击确认后在事务内覆盖，不创建操作前副本。
   * @param restoreSettings - 是否恢复主题及阅读过滤项，不恢复保存路径。
   * @returns 无返回值；失败保留预览供用户处理。
   */
  async function confirmRestore(restoreSettings: boolean) {
    if (!preview || !native) throw new Error('预览已失效，请重新选择备份。')
    setNotice('正在准备安全导入，尚未覆盖数据…')
    // 先让确认弹窗的阶段与禁用状态实际绘制，再处理大对象或调用原生桥。
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if ('lease' in preview) {
      if (!port.commitBackupRestore) throw new Error('本机缺少完整流式恢复能力，未写入数据。')
      setNotice('正在核对空间、完整候选和版本，并一次导入全部数据…')
      await port.commitBackupRestore({ id: preview.lease, confirmed: true, restoreSettings })
    } else
      await restoreBackup(port, preview, {
        confirmed: true,
        restoreSettings,
        revision: native.revision,
        current: snapshot,
        serialize: async (value) => {
          setNotice('正在后台编码完整导入数据…')
          const json = await serializeInBackground(value)
          setNotice('正在导入数据，请保持应用打开…')
          return json
        }
      })
    setPage('records')
    setPreview(undefined)
    setRecord(undefined)
    await reload()
    setNotice('导入完成。')
  }
  /** @returns 保存含已获取正文的安卓备份；不冒充已兼容旧电脑版的整库格式。 */
  async function exportBackup(includeArchives = false) {
    if (native?.backupStreamVersion === 1) {
      setNotice('正在逐场生成完整备份，并核对保存空间…')
      const name = backupExportName(includeArchives ? 'zip' : 'json')
      const file = await exportNativeBackup(port, native.revision, includeArchives, name)
      setSavedDocument(file)
      setNotice(`备份已保存并回读校验：${file.name}${file.warning ? '；' + file.warning : ''}`)
      return
    }
    let exported: SavedDocument[] | undefined
    if (includeArchives) {
      const known = (await port.listDocuments({ all: true, metadataOnly: true })).documents
      exported = known.filter(
        (file) =>
          file.purpose === 'export' ||
          file.purpose === 'import' ||
          (!file.purpose && !/^(before-|auto-backup-|coc-android-backup-)/.test(file.name))
      )
    }
    const name = backupExportName(includeArchives ? 'zip' : 'json')
    let source: NativeExportSession | undefined
    try {
      let prepared: { name: string; mime: string; bytes: Uint8Array }
      if (Capacitor.getPlatform() === 'android' && snapshot.records.length) {
        if (!native) throw new Error('本机数据尚未读取。')
        source = await openNativeExportSession(
          port,
          snapshot.records.map((r) => r.id),
          native.revision
        )
        prepared = await source.backup(name, exported)
      } else {
        const complete = await loadContent(snapshot.records.map((r) => r.id))
        let files: Array<{ name: string; bytes: Uint8Array }> | undefined
        if (exported) {
          files = []
          for (const file of exported) {
            const content = await port.readDocument({ uri: file.uri })
            files.push({ name: content.name, bytes: decodeBase64(content.base64) })
          }
        }
        prepared = {
          name,
          mime: includeArchives ? 'application/zip' : 'application/json',
          bytes: await backupInBackground(complete, files)
        }
      }
      const file = await saveGeneratedExport(port, prepared, 'backup')
      setSavedDocument(file)
      setNotice(`备份已保存并回读校验：${file.name}`)
    } finally {
      await source?.close()
    }
  }
  /** 设置可连续点选；等待中的更改合并，其他写操作仍由同一锁保护。 */
  async function persistSettings(changes: SettingsPatch) {
    if (!native || (busyLock.current && !settingsBatch.current)) return
    const existing = settingsBatch.current
    const batch = existing ?? new SettingsBatch(snapshot.settings, native.revision, snapshot.exportedAt)
    batch.update(changes)
    setSnapshot((current) => ({ ...current, settings: batch.desired }))
    document.documentElement.dataset.theme = batch.desired.theme
    if (existing) return
    settingsBatch.current = batch
    busyLock.current = true
    setBusy(true)
    setSettingsSaving(true)
    setQuietSaving(true)
    setSaveStatus('')
    setNotice('')
    setError('')
    setFailedSettings(undefined)
    setSettingsStatus('')
    clearTimeout(settingsStatusTimer.current)
    let showedWaiting = false
    settingsStatusTimer.current = setTimeout(() => {
      showedWaiting = true
      setSettingsStatus('保存中…')
    }, 350)
    try {
      await batch.flush(
        (options) => port.commitSettings(options),
        () => {
          setSnapshot((current) => ({ ...current, settings: batch.desired, exportedAt: batch.exportedAt }))
          setNative((current) => current && { ...current, json: null, revision: batch.revision })
          setTools((opened) => opened && { ...opened, revision: batch.revision })
        }
      )
      clearTimeout(settingsStatusTimer.current)
      setSettingsStatus(showedWaiting ? '已保存' : '')
      if (showedWaiting) settingsStatusTimer.current = setTimeout(() => setSettingsStatus(''), 1500)
    } catch (reason) {
      clearTimeout(settingsStatusTimer.current)
      setFailedSettings(batch.desired)
      setSnapshot((current) => ({ ...current, settings: batch.committed, exportedAt: batch.exportedAt }))
      document.documentElement.dataset.theme = batch.committed.theme
      setSettingsStatus('未保存，已恢复上次成功设置')
      setError(reason instanceof Error ? reason.message : '设置未保存，请重试。')
    } finally {
      settingsBatch.current = null
      busyLock.current = false
      setBusy(false)
      setSettingsSaving(false)
      setQuietSaving(false)
    }
  }
  /**
   * 使用桌面现有过滤/文本渲染逻辑导出单场次。
   * @param target - 用户当前阅读的场次。
   * @param filters - 当前阅读器过滤选项。
   * @returns 无返回值，成功显示实际文档名。
   */
  async function exportText(target: SessionRecord, filters: FilterPreset) {
    const module = snapshot.modules.find((row) => row.id === target.moduleId)
    if (!module) throw new Error('所属模组已不存在，请重新读取。')
    const exported = await exportInBackground(module, [target], filters, 'txt', false)
    const file = await saveGeneratedExport(port, exported)
    showSavedFiles([file], 'TXT 已保存并回读校验。')
  }
  const titles = {
    records: '跑团记录汇总',
    characters: '角色卡',
    journal: '跑团档案',
    settings: '数据与设置'
  }
  const atHome =
    !batchCheck &&
    !editing &&
    !preview &&
    !tablePreview &&
    !exportRequest &&
    !record &&
    !selectedCharacter &&
    page === 'records'
  return (
    <div className="mobile-shell" onClickCapture={dismissReaderReturn}>
      <div className="app-edge-zone left" data-navigation-zone="left" aria-hidden="true" />
      <div className="app-edge-zone right" data-navigation-zone="right" aria-hidden="true" />
      <div className="app-home-zone" data-navigation-zone="home" aria-hidden="true" />
      {batchCheck && (
        <BatchCheck
          deferred={deferredRef.current}
          modules={snapshot.modules}
          records={snapshot.records}
          onClose={() => setBatchCheck(false)}
          onRun={runBatchChecks}
        />
      )}
      <header className="app-header">
        {Capacitor.getPlatform() !== 'ios' && (
          <button
            type="button"
            className="app-back"
            aria-label={atHome && Capacitor.getPlatform() === 'android' ? '返回手机桌面' : '返回上一页'}
            disabled={atHome && Capacitor.getPlatform() !== 'android'}
            onClick={() => backHandler.current()}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
        )}
        <div className="app-brand">
          <img src="icon.png" alt="" />
          <strong>COC 跑团记录簿</strong>
        </div>
        <span className="version">1.3.0</span>
      </header>
      <main
        className={page === 'settings' && !editing ? 'settings-page' : undefined}
        aria-hidden={confirmation ? true : undefined}
      >
        {savedDocument && (
          <ImageNotice docked={!!savedDocument.receipt || /\.png$/i.test(savedDocument.name)}>
          <section
            className={`panel recent-saved${savedFading ? ' is-fading' : ''}${/\.png$/i.test(savedDocument.name) ? ' recent-image recent-docked' : savedDocument.receipt ? ' recent-export recent-docked' : ''}`}
            onClickCapture={() => {
              setSavedFading(false)
              setSavedInteraction((value) => value + 1)
            }}
          >
            <div className="recent-saved-title">
              <p>
                {savedDocument.imageMessage && <strong role="status">{savedDocument.imageMessage}</strong>}
                {savedDocument.receipt && <strong role="status">{savedDocument.receipt.message}</strong>}
                {(!savedDocument.receipt || savedDocument.receipt.files.length === 1) && <>最近保存：{savedDocument.name}</>}
                {/-角色卡(?:[ (（_-].*)?\.png$/i.test(savedDocument.name) &&
                  <small className="muted">含背景详情与经历，分享前请核对。</small>}
              </p>
              <RemoveButton label="关闭最近保存" onClick={() => setSavedDocument(undefined)} />
            </div>
            {savedDocument.receipt && savedDocument.receipt.files.length > 1 && (
              <SelectField
                label="最近保存：选择文件"
                value={savedDocument.uri}
                disabled={busy}
                onOpenChange={setChoosingFile}
                options={savedDocument.receipt.files.map(file => ({ value: file.uri, label: file.name }))}
                onChange={(uri) => {
                  const receipt = savedDocument.receipt
                  const file = receipt?.files.find(item => item.uri === uri)
                  if (file) setSavedDocument({ ...file, receipt })
                }}
              />
            )}
            <button
              disabled={busy}
              onClick={() => void perform(() => port.openDocument({ uri: savedDocument.uri }))}
            >
              {/\.png$/i.test(savedDocument.name) ? '查看长图' : '打开文件'}
            </button>
            <button
              disabled={busy}
              onClick={() => void perform(() => port.shareDocument({ uri: savedDocument.uri }))}
            >
              {/\.png$/i.test(savedDocument.name) ? '分享长图' : '分享文件'}
            </button>
          </section>
          </ImageNotice>
        )}
        {!native ? (
          <section className="panel">
            <h1>准备本机数据</h1>
            <p>{busy ? '正在读取…' : '尚未读取成功。不会自动清空任何数据。'}</p>
            <button disabled={busy} onClick={() => void perform(reload)}>
              重新读取
            </button>
          </section>
        ) : !native.archive.valid ? (
          <ArchiveGate
            busy={busy}
            label={native.archive.label}
            onChoose={() => void perform(chooseArchive)}
            onChooseLocal={
              Capacitor.getPlatform() === 'ios' ? () => void perform(() => chooseArchive(true)) : undefined
            }
          />
        ) : (
          <>
            <div className="page-heading">
              {process.env.NODE_ENV === 'development' && testBackup && !editing && !record && page !== 'journal' && (
                <section className="panel sample-help">
                  <h2>公开搜索测试数据</h2>
                  <p>
                    2 个模组、4 个场次，含 240 条跨页正文和手动笔记。载入会先预览，确认后覆盖当前测试数据。
                  </p>
                  <button
                    disabled={busy || !!preview}
                    onClick={() =>
                      void perform(async () => setPreview(await previewInBackground(testBackup())))
                    }
                  >
                    载入公开测试数据
                  </button>
                  <p className="muted">
                    打开“第一场：灯塔线索”，搜索“灯塔”可测试三页跳转；搜索“a+b”可测试符号。手动笔记可搜索“铜钥匙”。
                  </p>
                </section>
              )}
              <h1>{titles[page]}</h1>
              {!editing && saveStatus && (
                <span className="inline-save-status" role="status" aria-label="普通保存状态">
                  {saveStatus}
                </span>
              )}
            </div>
            {page === 'journal' && (
              <JournalPanel
                suspended={!!record || !!editing}
                initialCard={journalCard}
                initialTransfer={journalTransfer}
                onBusyChange={setJournalBusy}
                library={snapshot}
                filters={readingPreset}
                image={saveTextImage}
                close={closeJournal}
                load={async (ids) => {
                  const wanted = new Set(ids),
                    deferred = ids.filter((id) => deferredRef.current.has(id))
                  const base = deferred.length
                    ? mergeRecordContent(snapshot, await readBodies(deferred), deferred)
                    : snapshot
                  return base.records.filter((r) => wanted.has(r.id))
                }}
                read={async (id, msg) => {
                  journalScroll.current = window.scrollY
                  const data = await loadContent([id])
                  setJournalFocus(msg)
                  setReaderQuery('')
                  setRecord(data.records.find((r) => r.id === id))
                  setNotice('')
                }}
                share={async () => {
                  if (!journalFile.current) throw new Error('请先导出文件。')
                  return shareJournal(port, journalFile.current)
                }}
                send={async (json) => {
                  const doc = await saveGeneratedExport(
                    port,
                    {
                      name: 'COC-Journal-' + Date.now() + '.json',
                      mime: 'application/json',
                      bytes: new TextEncoder().encode(json)
                    },
                    'backup'
                  )
                  journalFile.current = doc
                  setSavedDocument(doc)
                  return '合并文件已保存在归档目录 · ' + doc.name
                }}
                receive={async () => {
                  const file = await port.openBackup({ kind: 'backup', stream: false })
                  if (file.cancelled) return
                  if (!file.base64) throw new Error('没有读取到文件，请选择本机的合并文件。')
                  return new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(file.base64))
                }}
                commit={async (pack, keys, expected) => {
                  if (
                    busyLock.current ||
                    autoBackupLock.current ||
                    nativeRef.current?.revision !== native.revision
                  )
                    throw new Error('本机数据已变化，请重新打开档案。')
                  busyLock.current = true
                  setBusy(true)
                  try {
                    searchAbort.current?.abort()
                    await searchQueue.current
                    if (searchCleanupFailure.current) throw searchCleanupFailure.current
                    const current = await loadContent(snapshot.records.map((r) => r.id))
                    if (revisions(current) !== expected) throw new Error('本机数据已变化，请重新打开档案。')
                    const next = mergeLibrary(current, pack, keys)
                    await port.automaticBackup({ expectedRevision: native.revision })
                    await commit({ ...current, ...next })
                  } finally {
                    setNotice('')
                    busyLock.current = false
                    setBusy(false)
                  }
                }}
              />
            )}
            {editing ? (
              <Editor
                toolbarTarget={editorToolbar}
                initial={editing.draft}
                importSummary={editing.importSummary}
                snapshot={snapshot}
                busy={busy}
                onSave={persistEdit}
                onClose={() => setEditing(undefined)}
                onConfirm={confirmOperation}
              />
            ) : (
              <>
                {(page === 'records' || (page === 'journal' && record)) &&
                  (record ? (
                    <LogReader
                      focusMessageId={journalFocus}
                      key={record.id}
                      record={record}
                      initialQuery={readerQuery}
                      preset={readingPreset}
                      busy={busy}
                      onBack={closeReader}
                      revision={native.revision}
                      onMessage={(action, revision) => persistLogAction(record.moduleId, record.id, action, revision)}
                      onConfirm={confirmOperation}
                      onOrganize={() => openTools(record.moduleId, record.id)}
                      onEdit={() => startEdit({ kind: 'record', value: record })}
                      onFetch={() => void perform(() => probe([record.id]))}
                      onReset={() => void perform(() => act({ type: 'reset', id: record.id }))}
                      onDelete={() =>
                        void perform(() => act({ type: 'delete', kind: 'record', id: record.id }))
                      }
                      onExport={() => setExportRequest({ ids: [record.id], combined: false, quick:true })}
                      onExportMore={() =>
                        setExportRequest({ ids: [record.id], combined: false })
                      }
                    />
                  ) : (
                    <Records
                      streamedSearch={streamedSearch}
                      bodySearchResults={availableBodySearch}
                      searchingModule={searchingModule}
                      returnRecordId={lastReadRecordId}
                      deferredRecords={deferredRecords}
                      snapshot={viewSnapshot}
                      onRoster={(moduleId) => openTools(moduleId)}
                      onBatchCheck={() => setBatchCheck(true)}
                      onNewModule={newModule}
                      onNewRecord={(moduleId) => newRecord(moduleId)}
                      onNewOnline={(moduleId) => newRecord(moduleId, 'online')}
                      onAction={(action) => void perform(() => act(action))}
                      onFetch={(ids) => void perform(() => probe(ids))}
                      onExport={(ids, combined) =>
                        setExportRequest({ ids, combined })
                      }
                      busy={busy}
                      onEditModule={(value) => startEdit({ kind: 'module', value })}
                      queries={moduleQueries}
                      submittedQueries={submittedModuleQueries}
                      onQuery={(id, query) => {
                        setModuleQueries((current) => ({ ...current, [id]: query }))
                        setSubmittedModuleQueries((current) => ({ ...current, [id]: '' }))
                        setSearchRequest((current) => (current?.moduleId === id ? undefined : current))
                      }}
                      onSearch={(id, query) => {
                        setSubmittedModuleQueries((current) => ({ ...current, [id]: query }))
                        if (streamedSearch) {
                          setSearchRequest({ moduleId: id, query })
                          return
                        }
                        if (
                          query.trim() &&
                          snapshot.records.some((r) => r.moduleId === id && deferredRef.current.has(r.id))
                        )
                          void perform(async () => {
                            await loadContent(
                              snapshot.records.filter((r) => r.moduleId === id).map((r) => r.id)
                            )
                          })
                      }}
                      onRead={(value, query = '') => {
                        setJournalFocus(undefined)
                        if (deferredRef.current.has(value.id)) {
                          void perform(async () => {
                            const loaded = await loadContent([value.id])
                            setReaderQuery(query)
                            setRecord(loaded.records.find((r) => r.id === value.id))
                          }, 'read')
                        } else {
                          setReaderQuery(query)
                          setRecord(value)
                        }
                      }}
                      onImport={() => {
                        setPage('settings')
                      }}
                    />
                  ))}
                {page === 'characters' && (
                  <CharacterCards
                    busy={busy}
                    characters={snapshot.characters}
                    modules={snapshot.modules}
                    selected={selectedCharacter}
                    pickingImage={pickingImage}
                    onPickImage={setPickingImage}
                    largeType={displaySize.size > 1}
                    onShowLife={openJournal}
                    onSelect={setSelectedCharacter}
                    onImport={() => void perform(importCoc7)}
                    onDelete={(id) => void perform(() => act({ type: 'delete', kind: 'character', id }))}
                    onEdit={(value) => startEdit({ kind: 'character', value })}
                    onNew={(edition) =>
                      startEdit({
                        kind: 'character',
                        value: createEmptyCharacter({ edition })
                      })
                    }
                  />
                )}
                {page === 'settings' && (
                  <DataSettings
                    displaySize={displaySize.size}
                    displaySizeError={displaySize.error}
                    onDisplaySize={displaySize.chooseSize}
                    storageUsage={native.storageUsage}
                    expandedLibrary={native.backupStreamVersion === 1}
                    savedBodyCount={
                      snapshot.records.filter(
                        (r) => deferredRecords.has(r.id) || r.rawContent || r.manualContent !== undefined
                      ).length
                    }
                    archive={native.archive}
                    snapshot={viewSnapshot}
                    onReadingOptions={updateReadingPreset}
                    busy={busy}
                    settingsDisabled={busy && !settingsSaving}
                    saveStatus={settingsStatus}
                    canRetry={!!failedSettings}
                    onRetry={() => failedSettings && void persistSettings(failedSettings)}
                    onChoose={() => void perform(chooseArchive)}
                    backingUp={backingUp}
                    onImport={() => void perform(chooseBackup)}
                    onBackup={() => void perform(exportBackup)}
                    onZipBackup={() => void perform(() => exportBackup(true))}
                    onArchiveExport={() => openJournal(undefined, true)}
                    onTheme={(theme) => void persistSettings({ theme })}
                    onSettings={(settings) => void persistSettings(settings)}
                    onAutoBackup={() => void runAutoBackup(true)}
                    lastAutoBackupAt={native.lastAutoBackupAt}
                    onClear={() => void perform(() => act({ type: 'clear' }))}
                    onTemplate={(format) => void perform(() => exportTemplate(format))}
                    onTableExport={(format) => void perform(() => exportTables(format))}
                    onTableImport={() => void perform(() => previewTable('records'))}
                    documents={documents}
                    onListDocuments={() =>
                      void perform(async () => setDocuments((await port.listDocuments()).documents))
                    }
                    onOpenDocument={(uri) => void perform(() => port.openDocument({ uri }))}
                    onShareDocument={(uri) => void perform(() => port.shareDocument({ uri }))}
                  />
                )}
              </>
            )}
          </>
        )}
      </main>
      {tools && toolsModule && (
        <LogbookTools
          module={toolsModule}
          records={snapshot.records.filter((row) => row.moduleId === toolsModule.id)}
          recordId={tools.recordId}
          candidates={snapshot.characters
            .filter((character) => character.moduleIds.includes(toolsModule.id) || character.moduleId === toolsModule.id)
            .map((character) => character.basic.name)}
          preset={readingPreset}
          onPreset={updateReadingPreset}
          onAction={(action) => persistLogAction(tools.moduleId, tools.recordId ?? '', action, tools.revision)}
          onClose={() => setTools(undefined)}
        />
      )}
      <div
        className="navigation-dock"
        style={
          editing
            ? {
                top: viewport.top + viewport.height,
                left: viewport.left,
                width: viewport.width,
                right: 'auto',
                bottom: 'auto',
                transform: 'translateY(-100%)'
              }
            : undefined
        }
      >
        <div
          ref={setEditorToolbar}
          className="editor-toolbar-slot"
          aria-hidden={confirmation ? true : undefined}
        />
        <div className="operation-feedback">
          {tableImporting && notice && !error && (
            <SystemMessage kind="progress" ariaLabel="导入处理进度" message={notice} />
          )}
          {busy &&
            !tableImporting &&
            !tablePreview &&
            !quietSaving &&
            !preview &&
            !error &&
            !confirmation && (
              <SystemMessage kind="progress" ariaLabel="数据处理进度" message={notice || '正在处理…'} />
            )}
          {error && !preview && (
            <SystemMessage
              kind="error"
              message={error}
              onDismiss={() => {
                setError('')
                setNotice('')
              }}
            />
          )}
          {notice && !busy && !preview && !error && (
            <SystemMessage message={notice} autoHide onDismiss={() => setNotice('')} />
          )}
        </div>
        <nav className="bottom-nav" aria-label="主导航" hidden={!!editing}>
          {(['records', 'characters', 'journal', 'settings'] as const).map((tab) => (
            <button
              key={tab}
              disabled={!!editing || journalBusy || !native?.archive.valid}
              aria-current={page === tab ? 'page' : undefined}
              className={page === tab ? 'active' : ''}
              onClick={() => {
                if (tab === 'journal') openJournal()
                else setPage(tab)
                setJournalFocus(undefined)
                setRecord(undefined)
                setPickingImage(false)
                setSelectedCharacter('')
              }}
            >
              <span className="nav-icon">
                <NavIcon page={tab} />
              </span>
              {tab === 'records' ? '跑团记录' : titles[tab]}
            </button>
          ))}
        </nav>
      </div>
      {confirmation && <ConfirmDialog message={confirmation} onResolve={resolveConfirmation} />}
      {preview && (
        <RestoreDialog
          preview={preview}
          busy={busy}
          stage={notice}
          error={error}
          currentRecords={snapshot.records.length}
          onCancel={() => void perform(discardBackupPreview)}
          onConfirm={(restoreSettings) => void perform(() => confirmRestore(restoreSettings))}
        />
      )}
      {exportRequest && (
        <ExportDialog
          global={readingPreset}
          modules={snapshot.records.filter(row => exportRequest.ids.includes(row.id)).map(row => row.moduleId)}
          error={error}
          progress={pdfProgress}
          cancelling={pdfCancelling}
          onCancel={
            pdfController.current
              ? () => {
                  setPdfCancelling(true)
                  pdfController.current?.abort()
                }
              : undefined
          }
          count={exportRequest.ids.length}
          combined={exportRequest.combined}
          busy={busy}
          onClose={() => setExportRequest(undefined)}
          onExport={(format, patch) => void perform(() => exportSelected(format, patch))}
        />
      )}
      {tablePreview && (
        <div className="modal-backdrop">
          <section ref={tablePanel} tabIndex={-1} className="restore-dialog panel" role="dialog" aria-modal="true" aria-hidden={confirmation ? true : undefined} aria-label="表格导入预览">
            <h2>表格导入预览</h2>
            {busy && <SystemMessage kind="progress" message={notice || '正在添加表格数据…'} />}
            {error && <SystemMessage kind="error" message={error} />}
            <div className="dialog-body">
              {tablePreview.data.updated > 0 && (
                <p>保存前将复核同名场次。若替换正文会覆盖本地改稿，将停止整次导入，保留原文。</p>
              )}
              {tablePreview.data.sheets?.map((sheet) => (
                <p key={sheet.sheet}>{sheet.sheet} · {sheet.hasHeader ? sheet.candidates + ' 行数据' : '未识别到表头'}
                  ，说明 {sheet.notes}，空行 {sheet.blanks}
                  {sheet.beforeHeader ? '，表头前或未识别 ' + sheet.beforeHeader + ' 行' : ''}
                </p>
              ))}
              {tablePreview.stream ? (
                <TableStreamList
                  preview={tablePreview.stream}
                  offsets={tableOffsets}
                  busy={busy}
                  onPage={(kind, offset) => void perform(() => tablePage(kind, offset))}
                />
              ) : (
                <>
                  <p>
                    {tablePreview.data.updated ? '将添加或更新' : '新增'} {tablePreview.data.names.length}{' '}
                    项；
                    {tablePreview.data.updated ? '手动正文更新已在下方列明。' : '当前业务数据保留。'}
                  </p>
                  {tablePreview.data.names.slice(0, tablePreviewLimit.names).map((name, i) => (
                    <p key={i}>{name}</p>
                  ))}
                  {tablePreview.data.names.length > tablePreviewLimit.names && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        setTablePreviewLimit((current) => ({ ...current, names: current.names + 100 }))
                      }
                    >
                      显示更多场次（剩余 {tablePreview.data.names.length - tablePreviewLimit.names} 项）
                    </button>
                  )}
                  {!!tablePreview.data.warnings.length && (
                    <p>导入提醒共 {tablePreview.data.warnings.length} 条</p>
                  )}
                  {tablePreview.data.warnings.slice(0, tablePreviewLimit.warnings).map((warning, i) => (
                    <SystemMessage kind="warning" message={warning} key={i} />
                  ))}
                  {tablePreview.data.warnings.length > tablePreviewLimit.warnings && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        setTablePreviewLimit((current) => ({ ...current, warnings: current.warnings + 100 }))
                      }
                    >
                      显示更多提醒（剩余 {tablePreview.data.warnings.length - tablePreviewLimit.warnings} 条）
                    </button>
                  )}
                </>
              )}
            </div>
            <div className="dialog-actions">
              <button disabled={busy} onClick={() => void perform(discardTablePreview)}>
                取消
              </button>
              <button className="primary" disabled={busy} onClick={() => void perform(confirmTable)}>
                {busy
                  ? '正在保存…'
                  : tablePreview.data.updated
                    ? '确认添加或更新表格数据'
                    : '确认添加表格数据'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
