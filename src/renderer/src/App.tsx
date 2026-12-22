import { JournalPanel } from '../../shared/JournalPanel'
import { actionTitles, clearJournal, recordChange } from '../../shared/journal'
import { saveReportImage, saveTextImage } from './long-image'
import { DISPLAY_SIZES, useDisplaySize } from './useDisplaySize'
import { useModuleSearch } from './module-search'
import { handleMultilineInput } from './multiline-input'
import type { Coc7ImportPreview } from '../../shared/coc7-import'

import { SelectField } from '../../shared/SelectField'
import { MEDIA_LABEL, SYSTEM_HINT, readingPreset } from '../../shared/reading-preset'
import { CharacterEditor } from './components/CharacterEditor'
import { memo, startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BatchCheckDialog } from './components/BatchCheckDialog'
import { ConfirmDialog, type ConfirmOptions } from './components/ConfirmDialog'
import { RecordImportDialog, type ImportOutcome } from './components/RecordImportDialog'
import appIcon from './assets/app-icon.png'
import { NoteBoard } from './components/NoteBoard'
import { ResourcesPage } from './components/ResourcesPage'
import {
  CloseIcon,
  FolderIcon,
  MaximizeIcon,
  MinimizeIcon,
  PlusIcon,
  RestoreIcon,
  SolidTriangleIcon,
  XIcon
} from './components/Icons'
import { type TableImportRow } from '../../shared/table-import'
import { sessionNameFor, sessionNumberFromName } from '../../shared/session-number'
import { groupMessages, sourceMessageForEdit } from '../../shared/log-filter'
import type { LogAction, ManualFormat } from '../../shared/logbook'
import { EditOptions, LogbookTools, ManualPreview, ReadingOptions } from '../../shared/LogbookTools'
import { exportPreset, ExportPreferences, type ExportPatch } from '../../shared/ExportPreferences'
import {
  countMatches,
  searchOutline,
  searchRecordMessages,
  splitByMatches,
  type OutlineSearchHit
} from '../../shared/record-search'
import { createEmptyCharacter, skillFinal } from '../../shared/coc-rules'
import type { BackupPreviewApi, MindmapPreviewApi } from '../../shared/api'
import { applyWorkspaceUpdate, type WorkspaceCache } from '../../shared/workspace-view'
import {
  DEFAULT_FILTER_PRESET,
  MODULE_PLAY_STATUSES,
  MODULE_PLAY_STATUS_LABELS,
  type AppSnapshot,
  type CharacterData,
  type FilterPreset,
  type ModulePlayStatus,
  type ModuleRecord,
  type ModuleResourceKind,
  type ParticipantPair,
  type SessionRecord
} from '../../shared/types'

type Page = 'records' | 'characters' | 'journal' | 'resources' | 'notes' | 'settings'

const pageMeta: Record<Page, { title: string; subtitle: (snapshot: AppSnapshot) => string }> = {
  records: {
    title: '跑团记录汇总',
    subtitle: (snapshot) => `模组 ${snapshot.modules.length} · 场次 ${snapshot.records.length}`
  },
  characters: { title: '调查员角色卡', subtitle: (snapshot) => `角色 ${snapshot.characters.length}` },
  journal: {
    title: '跑团档案',
    subtitle: (snapshot) => `模组 ${snapshot.modules.length} · 场次 ${snapshot.records.length} · 调查员 ${snapshot.characters.length}`
  },
  resources: {
    title: '资料汇总',
    subtitle: (snapshot) => {
      const mindmaps = snapshot.resources.filter((item) => item.kind === 'mindmap').length
      const links = snapshot.resources.filter((item) => item.kind === 'link').length
      const files = snapshot.resources.filter((item) => item.kind === 'file').length
      return `导图 ${mindmaps} · 链接 ${links} · 文件 ${files}`
    }
  },
  notes: { title: '跑团闲记', subtitle: (snapshot) => `闲记 ${snapshot.notes.length}` },
  settings: { title: '数据与设置', subtitle: () => '全部数据仅保存在本机' }
}

interface ModuleDraft {
  id?: string
  name: string
  /** 新建时不预选，用户必须明确选择才能保存 */
  playStatus?: ModulePlayStatus
  kps: string[]
  pairs: ParticipantPair[]
}

interface RecordDraft {
  fetchAfter?:boolean
  id?: string
  moduleId: string
  name: string
  link: string
  playDate: string
  manualContent: string
  manualFormat?: ManualFormat
  manualNames?: string[]
  expectedUpdatedAt?: string
  sequenceNo?: number
}

interface SequencePickerState {
  moduleId: string
  moduleName: string
  used: number[]
  gaps: number[]
  next: number
}

type RecordExportFormat = 'raw' | 'doc' | 'dialogue-doc' | 'docx' | 'txt' | 'pdf'
type CombinedExportFormat = 'txt' | 'docx' | 'pdf'
type TableExportFormat = 'csv' | 'xlsx'
type ExportFormat = RecordExportFormat | TableExportFormat
type ExportAction = 'batch' | 'combine' | 'table'

function exportFormatLabel(format: ExportFormat): string {
  if (format === 'raw') return '\u539f\u59cb\u6587\u4ef6'
  if (format === 'doc') return '\u5e26\u56fe DOC'
  if (format === 'dialogue-doc') return '\u5bf9\u8bdd DOC'
  return format.toUpperCase()
}

function ExportDialog({
  action,
  global,
  modules,
  selectedCount,
  onClose,
  onConfirm
}: {
  action: ExportAction
  global: FilterPreset
  modules: string[]
  selectedCount: number
  onClose(): void
  onConfirm(format: ExportFormat, scope: 'all' | 'selected', patch: ExportPatch): void
}): React.JSX.Element {
  const [scope, setScope] = useState<'all' | 'selected'>(selectedCount ? 'selected' : 'all')
  const [patch, setPatch] = useState<ExportPatch>({})
  const title = { batch: '批量下载', combine: '批量合成', table: '导出表格' }[action]
  const formats: ExportFormat[] =
    action === 'table'
      ? ['xlsx', 'csv']
      : action === 'combine'
        ? ['docx', 'txt', 'pdf']
        : ['raw', 'doc', 'dialogue-doc', 'docx', 'txt', 'pdf']
  return (
    <Modal title={title} onClose={onClose}>
      <div className="form-grid export-dialog">
        {action === 'table' && (
          <fieldset>
            <legend>导出范围</legend>
            <label className="radio-row">
              <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />
              全部模组与场次
            </label>
            <label className="radio-row">
              <input
                type="radio"
                checked={scope === 'selected'}
                disabled={!selectedCount}
                onChange={() => setScope('selected')}
              />
              已勾选场次（{selectedCount}）
            </label>
          </fieldset>
        )}
        <p className="muted">
          {action === 'combine'
            ? '按场次当前顺序合成为一个文件；无法使用的场次会列入结果。'
            : action === 'batch'
              ? `分别生成 ${selectedCount} 个场次文件。`
              : 'XLSX 会按模组分工作表；多模组 CSV 会打包为 ZIP。'}
        </p>
        {action !== 'table' && <>
          <ExportPreferences global={global} modules={modules} value={patch} change={setPatch} />
          {action === 'batch' && <small className="muted">原始文件始终保留完整正文，不应用阅读过滤。</small>}
        </>}
        <div className="format-options">
          {formats.map((format) => (
            <button className="primary" key={format} onClick={() => onConfirm(format, scope, patch)}>
              导出 {format.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onClose}>
          取消
        </button>
      </footer>
    </Modal>
  )
}

function BackupChoiceDialog({
  onClose,
  onSelect
}: {
  onClose(): void
  onSelect(includeArchives: boolean): void
}): React.JSX.Element {
  return (
    <Modal title="导出备份" onClose={onClose}>
      <div className="backup-choice">
        <p>普通备份不含书签、收藏、线索和调查员生涯。请另存跑团档案。修改历史和阅读进度仅保存在本机。</p>
        <button className="backup-option" onClick={() => onSelect(false)}>
          <strong>仅保存应用数据</strong>
          <span>生成 JSON，包含模组、场次、已保存正文及整理记录、角色卡和设置。归档文件另存。</span>
        </button>
        <button className="backup-option" onClick={() => onSelect(true)}>
          <strong>保存应用数据及归档文件</strong>
          <span>生成 ZIP，包含应用数据、完整正文及整理记录，并打包已登记的归档文件。</span>
        </button>
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onClose}>
          取消
        </button>
      </footer>
    </Modal>
  )
}

function RestorePreviewDialog({
  preview,
  onClose,
  onConfirm
}: {
  preview: BackupPreviewApi
  onClose(): void
  onConfirm(options: { restoreSettings: boolean }): void
}): React.JSX.Element {
  const [restoreSettings, setRestoreSettings] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  return (
    <Modal title="确认恢复备份" onClose={onClose}>
      <div className="form-grid">
        <p>备份时间：{new Date(preview.exportedAt).toLocaleString()}</p>
        <div className="restore-summary">
          <span>模组 {preview.modules}</span>
          <span>场次 {preview.records}</span>
          <span>角色卡 {preview.characters}</span>
          <span>归档文件 {preview.archiveFiles}</span>
        </div>
        <p className="muted">
          恢复前会为当前数据创建安全副本。1.1.0 起生成的备份包含已保存正文和整理记录。
          普通备份不含书签、收藏、线索和调查员生涯。请另存跑团档案。修改历史和阅读进度仅保存在本机。
        </p>
        {preview.warnings.map((warning) => (
          <p className="warning-text" key={warning}>
            {warning}
          </p>
        ))}
        <label className="radio-row">
          <input
            type="checkbox"
            checked={restoreSettings}
            onChange={(event) => setRestoreSettings(event.target.checked)}
          />
          同时恢复主题、过滤预设等设置（归档路径仍使用当前电脑的位置）
        </label>
        <label className="radio-row">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          我知道这会替换当前的模组、场次和角色卡数据
        </label>
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onClose}>
          取消
        </button>
        <button className="primary" disabled={!acknowledged} onClick={() => onConfirm({ restoreSettings })}>
          确认恢复
        </button>
      </footer>
    </Modal>
  )
}

function ClearDataDialog({
  onClose,
  onConfirm
}: {
  onClose(): void
  onConfirm(options: {
    resetSettings: boolean
    clearMappings: boolean
    deleteRegisteredArchives: boolean
  }): void
}): React.JSX.Element {
  const [resetSettings, setResetSettings] = useState(false)
  const [clearMappings, setClearMappings] = useState(false)
  const [deleteRegisteredArchives, setDeleteRegisteredArchives] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  return (
    <Modal title="清空应用数据" onClose={onClose}>
      <div className="form-grid">
        <p className="warning-text">建议先导出备份。此操作会清空模组、场次、角色卡和缓存。</p>
        <label className="radio-row">
          <input
            type="checkbox"
            checked={resetSettings}
            onChange={(event) => setResetSettings(event.target.checked)}
          />
          同时恢复所有设置为默认值
        </label>
        <label className="radio-row">
          <input
            type="checkbox"
            checked={clearMappings}
            onChange={(event) => setClearMappings(event.target.checked)}
          />
          同时删除已保存的角色卡导入映射
        </label>
        <label className="radio-row">
          <input
            type="checkbox"
            checked={deleteRegisteredArchives}
            onChange={(event) => setDeleteRegisteredArchives(event.target.checked)}
          />
          同时删除应用已登记的归档文件
        </label>
        <p className="muted">即使选择删除，也不会删除您自行放入归档目录的文件或非空文件夹。</p>
        <label className="radio-row">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          我确认要清空应用数据
        </label>
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onClose}>
          取消
        </button>
        <button
          className="danger-button"
          disabled={!acknowledged}
          onClick={() => onConfirm({ resetSettings, clearMappings, deleteRegisteredArchives })}
        >
          清空数据
        </button>
      </footer>
    </Modal>
  )
}

const emptySnapshot: AppSnapshot = {
  schemaVersion: 1,
  exportedAt: '',
  modules: [],
  records: [],
  characters: [],
  notes: [],
  resources: [],
  settings: {
    theme: 'light',
    archiveDirectory: '',
    filterPreset: {
      hideDiceCommands: false,
      hideImages: false,
      hideOffTopic: false,
      hideTime: false,
      hidePlatformAccount: true,
      hideYearMonthDay: true,
      indentFirstLine: false,
      darkDisplay: false
    },
    autoBackup: { enabled: true, interval: 'idle', retention: 10 }
  },
  importMappings: [],
  archiveEntries: []
}

/**
 * Windows 10 风格标题栏控件：三个 46×46 的矩形按钮，图标是 10×10 细线，
 * 悬停时背景变浅灰、关闭键变红。0.6.6 及更早是 macOS 风格的三色圆点。
 */
function WindowControls({ maximized }: { maximized: boolean }): React.JSX.Element {
  return (
    <div className="window-controls" aria-label="窗口控制">
      <button
        className="caption-button minimize"
        aria-label="最小化"
        title="最小化"
        onClick={() => void window.coc.window.minimize()}
      >
        <MinimizeIcon />
      </button>
      <button
        className="caption-button maximize"
        aria-label={maximized ? '还原' : '最大化'}
        title={maximized ? '还原' : '最大化'}
        onClick={() => void window.coc.window.toggleMaximize()}
      >
        {maximized ? <RestoreIcon /> : <MaximizeIcon />}
      </button>
      <button
        className="caption-button close"
        aria-label="关闭"
        title="关闭"
        onClick={() => void window.coc.window.close()}
      >
        <CloseIcon />
      </button>
    </div>
  )
}

function Modal({
  title,
  children,
  onClose,
  roundedScroll = false
}: {
  title: string
  children: React.ReactNode
  onClose(): void
  roundedScroll?: boolean
}): React.JSX.Element {
  const content = (
    <>
      <header>
        <h2>{title}</h2>
        <button className="icon-button" aria-label="关闭对话框" onClick={onClose}>
          ×
        </button>
      </header>
      {children}
    </>
  )
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className={roundedScroll ? 'modal modal-rounded-scroll' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {roundedScroll ? <div className="modal-rounded-scroll__viewport">{content}</div> : content}
      </section>
    </div>
  )
}

function ModuleEditor({
  draft,
  onChange,
  onCancel,
  onSave
}: {
  draft: ModuleDraft
  onChange(value: ModuleDraft): void
  onCancel(): void
  onSave(): void
}): React.JSX.Element {
  const updatePair = (index: number, field: 'pc' | 'pl', value: string): void => {
    const pairs = draft.pairs.map((pair, pairIndex) =>
      pairIndex === index ? { ...pair, [field]: value } : pair
    )
    onChange({ ...draft, pairs })
  }
  return (
    <Modal title={draft.id ? '编辑模组' : '新建模组'} onClose={onCancel}>
      <div className="form-grid">
        <div className="module-head-fields">
          <label>
            模组名
            <input
              autoFocus
              value={draft.name}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              placeholder="例如：暗影循迹"
            />
          </label>
          <div className="field">
            <span className="field-label-text">跑团状态</span>
            <div className="play-status-picker" role="radiogroup" aria-label="跑团状态">
              {MODULE_PLAY_STATUSES.map((status) => (
                <button
                  type="button"
                  key={status}
                  role="radio"
                  aria-checked={draft.playStatus === status}
                  className={
                    draft.playStatus === status
                      ? `play-status-option selected play-status-${status}`
                      : `play-status-option play-status-${status}`
                  }
                  onClick={() => onChange({ ...draft, playStatus: status })}
                >
                  {MODULE_PLAY_STATUS_LABELS[status]}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="participant-editor">
          <div className="field-label">KP（守密人）</div>
          {draft.kps.map((kp, index) => (
            <div className="kp-edit-row" key={index}>
              <span className="tag">KP</span>
              <input
                aria-label={`KP${index + 1}`}
                placeholder="守密人名称"
                value={kp}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    kps: draft.kps.map((item, i) => (i === index ? event.target.value : item))
                  })
                }
              />
              <button
                className="icon-button module-remove"
                aria-label={`删除 KP${index + 1}`}
                onClick={() =>
                  onChange({
                    ...draft,
                    kps: draft.kps.filter((_, i) => i !== index)
                  })
                }
              >
                <XIcon />
              </button>
            </div>
          ))}
          <button
            className="secondary add-participant"
            onClick={() =>
              onChange({
                ...draft,
                kps: [...draft.kps, '']
              })
            }
          >
            <PlusIcon /> 添加 KP
          </button>
        </div>
        <div className="pair-editor">
          <div className="field-label">PC / PL 成对名单</div>
          {draft.pairs.map((pair, index) => (
            <div className="pair-row" key={index}>
              <span>{index + 1}</span>
              <input
                aria-label={`PC${index + 1}`}
                placeholder="PC 角色名"
                value={pair.pc}
                onChange={(event) => updatePair(index, 'pc', event.target.value)}
              />
              <input
                aria-label={`PL${index + 1}`}
                placeholder="PL 玩家名"
                value={pair.pl}
                onChange={(event) => updatePair(index, 'pl', event.target.value)}
              />
              <button
                className="icon-button module-remove"
                aria-label={`删除 PC${index + 1} / PL${index + 1}`}
                onClick={() =>
                  onChange({
                    ...draft,
                    pairs: draft.pairs.filter((_, pairIndex) => pairIndex !== index)
                  })
                }
              >
                <XIcon />
              </button>
            </div>
          ))}
          <button
            className="secondary"
            onClick={() => onChange({ ...draft, pairs: [...draft.pairs, { pc: '', pl: '' }] })}
          >
            + 添加一对 PC / PL
          </button>
        </div>
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onCancel}>
          取消
        </button>
        <button className="primary" onClick={onSave}>
          保存模组
        </button>
      </footer>
    </Modal>
  )
}

function RecordEditor({
  draft,
  modules,
  onChange,
  onCancel,
  onSave
}: {
  draft: RecordDraft
  modules: ModuleRecord[]
  onChange(value: RecordDraft): void
  onCancel(): void
  onSave(value: RecordDraft): void
}): React.JSX.Element {
  // Keep edits local to this dialog. A keystroke must not rerender every
  // module and session in the workspace. Save uses this exact, live value.
  const [manualContent, setManualContent] = useState(draft.manualContent)
  const body = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const field = body.current
    field?.addEventListener('beforeinput', handleMultilineInput)
    return () => field?.removeEventListener('beforeinput', handleMultilineInput)
  }, [])
  return (
    <Modal title={draft.id ? '编辑场次' : '新增场次'} onClose={onCancel}>
      <div className="form-grid">
        <SelectField
          label="所属模组"
          value={draft.moduleId}
          disabled={Boolean(draft.id)}
          options={modules.map((module) => ({ value: module.id, label: module.name }))}
          onChange={(moduleId) => onChange({ ...draft, moduleId })}
        />
        <label>
          场次名称
          <input
            autoFocus
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
            placeholder="留空时自动生成"
          />
        </label>
        <label>
          海豹完整网址
          <input
            value={draft.link}
            onChange={(event) => onChange({ ...draft, link: event.target.value })}
            placeholder="https://log.weizaima.com/?key=..."
          />
        </label>
        <label>
          跑团日期
          <input
            type="date"
            value={draft.playDate}
            onChange={(event) => onChange({ ...draft, playDate: event.target.value })}
          />
        </label>
        <label>
          手动记录正文
          <textarea
            ref={body}
            rows={8}
            value={manualContent}
            onChange={(event) => setManualContent(event.target.value)}
            placeholder="没有链接时可直接粘贴正文；手动内容不会被在线内容覆盖。"
          />
        </label>
        {!draft.id&&draft.link.trim()&&!manualContent.trim()&&<label className="checkbox-label"><input type="checkbox" checked={!!draft.fetchAfter} onChange={e=>onChange({...draft,fetchAfter:e.target.checked})}/>保存时联网获取完整正文</label>}
        {manualContent.trim() && (
          <ManualPreview text={manualContent} format={draft.manualFormat ?? 'auto'}
            names={draft.manualNames} onNames={manualNames=>onChange({...draft,manualNames})}
            onFormat={(manualFormat) => onChange({ ...draft, manualFormat })} />
        )}
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onCancel}>
          取消
        </button>
        <button className="primary" onClick={() => onSave({ ...draft, manualContent })}>
          保存场次
        </button>
      </footer>
    </Modal>
  )
}

function SequencePickerDialog({
  moduleName,
  gaps,
  next,
  used,
  onClose,
  onConfirm
}: {
  moduleName: string
  gaps: number[]
  next: number
  used: number[]
  onClose(): void
  onConfirm(sequenceNo: number): void
}): React.JSX.Element {
  const [choice, setChoice] = useState<number>(next)
  const [custom, setCustom] = useState('')
  const [error, setError] = useState('')
  const usedSet = new Set(used)

  const choosePreset = (value: number): void => {
    setCustom('')
    setError('')
    setChoice(value)
  }

  const confirm = (): void => {
    if (custom.trim() !== '') {
      const value = Number(custom)
      if (!Number.isInteger(value) || value < 1) {
        setError('场次编号必须是大于 0 的整数')
        return
      }
      if (value > 9999) {
        setError('场次编号不能超过 9999')
        return
      }
      if (usedSet.has(value)) {
        setError(`第 ${value} 场已存在，请选择其他编号`)
        return
      }
      onConfirm(value)
      return
    }
    onConfirm(choice)
  }

  return (
    <Modal title="选择下一场编号" onClose={onClose}>
      <div className="sequence-picker">
        <p className="sequence-used">
          模组“{moduleName}”现有场次编号不连续（已有：{used.length ? used.join('、') : '无'}）。
          可以填补空缺编号，也可以接续最后编号。
        </p>
        <div className="sequence-options">
          {gaps.map((gap) => (
            <button
              type="button"
              key={gap}
              className={!custom && choice === gap ? 'backup-option selected' : 'backup-option'}
              onClick={() => choosePreset(gap)}
            >
              <strong>第 {gap} 场</strong>
              <span>填补编号空缺</span>
            </button>
          ))}
          <button
            type="button"
            className={!custom && choice === next ? 'backup-option selected' : 'backup-option'}
            onClick={() => choosePreset(next)}
          >
            <strong>第 {next} 场</strong>
            <span>接续最后编号</span>
          </button>
        </div>
        <label className="sequence-custom">
          自定义编号
          <input
            type="number"
            min={1}
            max={9999}
            value={custom}
            onChange={(event) => {
              setCustom(event.target.value)
              setError('')
            }}
            placeholder="1-9999"
          />
          <span>范围 1-9999，且不能与现有编号重复</span>
        </label>
        {error && <p className="sequence-error">{error}</p>}
      </div>
      <footer className="modal-actions">
        <button className="secondary" onClick={onClose}>
          取消
        </button>
        <button className="primary" onClick={confirm}>
          确认
        </button>
      </footer>
    </Modal>
  )
}

function statusLabel(status: SessionRecord['status']): string {
  return { pending: '待检测', valid: '有效', invalid: '失效', fetch_failed: '检测失败', manual: '手动内容' }[
    status
  ]
}

const filterLabels: Array<[keyof FilterPreset, string]> = [
  ['hideDiceCommands', '骰子指令过滤'],
  ['hideImages', MEDIA_LABEL],
  ['hideOffTopic', '场外发言过滤'],
  ['hideTime', '时间显示过滤'],
  ['hidePlatformAccount', '平台账号隐藏'],
  ['hideYearMonthDay', '年月日不展示'],
  ['hideEmpty', '隐藏空白消息'],
  ['hideSystem', '隐藏系统消息'],
  ['simplifyRolls', '简化判定描述'],
  ['mergeConsecutive', '合并连续发言']
]

function FilterEditor({
  value,
  onClose,
  onSave
}: {
  value: FilterPreset
  onClose(): void
  onSave(value: FilterPreset): void
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  return (
    <Modal title="选项预设" onClose={onClose}>
      <div className="filter-list">
        {filterLabels.map(([key, label]) => (
          <button
            type="button"
            className={draft[key] ? 'filter-option active' : 'filter-option'}
            key={key}
            onClick={() => setDraft(readingPreset(draft, { [key]: !draft[key] }))}
          >
            <span>{label}</span>
            <small>{draft[key] ? '已开启' : '未开启'}</small>
          </button>
        ))}
      </div>
      <small className="lb-reading-hint">{SYSTEM_HINT}</small>
      <footer className="modal-actions">
        <button className="secondary" onClick={() => setDraft({ ...DEFAULT_FILTER_PRESET, hideEmpty: true, hideStickers: false, hideSystem: false, simplifyRolls: false, mergeConsecutive: false })}>
          恢复默认
        </button>
        <button className="secondary" onClick={onClose}>
          取消
        </button>
        <button className="primary" onClick={() => onSave(draft)}>
          保存预设
        </button>
      </footer>
    </Modal>
  )
}

import { useReader, usePagePosition, ReaderToolbar, ReaderSheet } from '../../shared/ReaderCompanion'
import { useImageNotice } from './components/useImageNotice'
import { fileSaved, filesSaved, Notice, type Feedback } from './components/FileNotice'

// Mount the first screen immediately. React can yield between batches without
// changing the full message list, message IDs, keyboard controls or scroll anchors.
const messageBatchSize = 96
type DesktopMessages = ReturnType<typeof useReader>['messages']
// Yield between groups when a common word matches thousands of messages.
const hitBatchSize = 64
const SearchHitBatch = memo(function SearchHitBatch({
  results, start, activeMessage, setActiveMessage
}: {
  results: ReturnType<typeof searchRecordMessages>
  start: number
  activeMessage?: number
  setActiveMessage: (index: number) => void
}) {
  const hits = results.slice(start, start + hitBatchSize)
  return (
    <ul style={{ containIntrinsicBlockSize: 'auto ' + hits.length * 4.6 + 'em' }}>
      {hits.map((hit, offset) => (
        <li key={hit.messageIndex} aria-posinset={start + offset + 1} aria-setsize={results.length}>
          <button
            className={
              hit.messageIndex === activeMessage ? 'detail-search-hit active' : 'detail-search-hit'
            }
            onClick={() => setActiveMessage(hit.messageIndex)}
          >
            <span className="detail-search-hit-head">{hit.header || '（无标题）'}</span>
            <span className="detail-search-hit-excerpt">
              {hit.excerptLength > 0 ? (
                <>
                  {hit.excerpt.slice(0, hit.excerptStart)}
                  <mark>
                    {hit.excerpt.slice(hit.excerptStart, hit.excerptStart + hit.excerptLength)}
                  </mark>
                  {hit.excerpt.slice(hit.excerptStart + hit.excerptLength)}
                </>
              ) : (
                hit.excerpt
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
})

const MessageBatch = memo(function MessageBatch({
  messages, start, merged, query: keyword, activeMessage, attributes, beginEdit, dense
}: {
  dense: boolean
  messages: DesktopMessages
  start: number
  merged: ReadonlySet<DesktopMessages[number]>
  query: string
  activeMessage?: number
  attributes: ReturnType<typeof useReader>['attributes']
  beginEdit(id: string): void
}) {
  // Keep every article available to bookmarks, keyboard navigation and native find.
  // Dense queries only need highlight markup near the viewport or the jump target.
  const element = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(start === 0 || typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!element.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1]
      if (entry) setNear(entry.isIntersecting)
    }, { root: element.current.parentElement, rootMargin: '850px 0px' })
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [])
  const query = !dense || near || activeMessage !== undefined ? keyword : ''
  return useMemo(() => {
    // 把一段文本渲染成带高亮的片段
    const highlight = (text: string): React.ReactNode =>
      !query || !countMatches(text, query) ? text : splitByMatches(text, query).map((segment, segmentIndex) =>
        segment.match ? (
          <mark key={segmentIndex}>{segment.text}</mark>
        ) : (
          <span key={segmentIndex}>{segment.text}</span>
        )
      )

    const batch = messages.slice(start, start + messageBatchSize)
    const last = messages[start + batch.length]
    const estimate = Math.max(1, batch.reduce((lines, item) =>
      lines + (merged.has(item) ? 0 : 1) + Math.max(1, Math.ceil(item.text.length / 42)), 0))
    return <div className="log-batch" ref={element} data-target={activeMessage !== undefined || undefined} style={{ containIntrinsicBlockSize: 'auto ' + estimate * 1.95 + 'em' }}>
      {batch.map((message, localIndex) => {
      const messageIndex = start + localIndex
      return (
        <article
          key={message.id}
          {...attributes(message.id)}
          data-message-index={messageIndex}
          data-message-id={message.id}
          data-continued={merged.has(message) || undefined}
          data-continues={localIndex === batch.length - 1 && last && merged.has(last) || undefined}
          tabIndex={0}
          aria-label="双击编辑正文"
          onDoubleClick={() => beginEdit(message.id)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); beginEdit(message.id) } }}
          className={messageIndex === activeMessage ? 'message-active' : undefined}
        >
          {(!merged.has(message) || (query && countMatches(message.header, query) > 0)) &&
            <strong>{highlight(message.header)}</strong>}
          <p>{highlight(message.text)}</p>
          {message.images.map((image) => (
            <span className="image-reference" key={image.url}>
              [图片] {image.url}
            </span>
          ))}
        </article>
      )
    })}
    </div>
  }, [messages, start, merged, query, activeMessage, attributes, beginEdit])
})

function RecordDetail({
  record,
  preset: globalFilter,
  focusMessageId,
  initialQuery = '',
  initialMessageIndex,
  toolsOpen,
  onOrganize,
  onSave,
  onClose
}: {
  record: SessionRecord
  preset: FilterPreset
  /** 从模组搜索点进来时带过来的关键词，省得再输一遍 */
  initialQuery?: string
  /** 从模组搜索点进来时，首次命中所在的消息序号 */
  initialMessageIndex?: number
  focusMessageId?: string
  toolsOpen: boolean
  onOrganize(): void
  onSave(action: LogAction, expectedUpdatedAt: string): Promise<void>
  onClose(): void
}): React.JSX.Element {
  const [draft, setDraft] = useState<{
    id: string
    text: string
    speaker: string
    version: string
    scope: 'one' | 'module' | 'session'
  }>()
  const [deletePending, setDeletePending] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  /** @param id 稳定消息ID。@returns 无返回值，创建完整未过滤草稿。 */
  const beginEdit = useCallback((id: string): void => {
    if (saving) return
    const original = sourceMessageForEdit(record, id)
    if (!original) return
    setDraft({
      id, text: original.text,
      speaker: original.displayName === '未知发言者' ? '未署名' : original.displayName,
      version: record.updatedAt, scope: 'one'
    })
    setSaveError('')
  }, [record, saving])
  /** @returns 提交结束后resolve，失败保留草稿和错误提示。 */
  async function saveMessage(remove = false): Promise<void> {
    if (!draft || saving) return
    setSaving(true)
    setSaveError('')
    try {
      await onSave(remove
        ? { kind: 'delete', id: draft.id }
        : { kind: 'edit', id: draft.id, text: draft.text, name: draft.speaker, scope: draft.scope },
        draft.version)
      setActiveMessage(undefined)
      setDraft(undefined)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存失败，请重试。')
    } finally { setSaving(false) }
  }
  const [searchValue, setQuery] = useState(initialQuery)
  const query = useDeferredValue(searchValue)
  const searchPending = query !== searchValue
  // 点击某条结果后，把对应那条消息滚到可视区；从模组搜索进来时直接用带过来的那条
  const [activeMessage, setActiveMessage] = useState<number | undefined>(initialMessageIndex)
  const reader = useReader(record, globalFilter, initialQuery, focusMessageId)
  const { wrap: previewRef, messages, filters: preset } = reader
  const [showAll, setShowAll] = useState(messages.length <= messageBatchSize || !!initialQuery || !!focusMessageId)
  const visibleCount = showAll || query || reader.location || activeMessage !== undefined
    ? messages.length
    : Math.min(messageBatchSize, messages.length)
  useEffect(() => {
    if (showAll) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setShowAll(true)))
    })
    return () => cancelAnimationFrame(frame)
  }, [showAll])
  usePagePosition(reader, false, visibleCount, !!query, (index, highlight) => {
    const target = previewRef.current?.querySelector<HTMLElement>('[data-message-index="' + index + '"]')
    target?.scrollIntoView({ block: highlight ? 'center' : 'start', behavior: 'auto' })
    if (highlight) setActiveMessage(index)
  })
  // 保存独立的索引和编辑目标，合并仅改变视觉分组。
  const merged = useMemo(
    () => new Set(groupMessages(messages, preset).flatMap((group) => group.slice(1))),
    [messages, preset]
  )
  const position = useRef<{ id: string; index: number; offset: number } | undefined>(undefined)
  function openTools(): void {
    const container = previewRef.current
    if (container) {
      const start = container.getBoundingClientRect().top
      const visible = Array.from(container.querySelectorAll<HTMLElement>('[data-message-index]'))
        .find((node) => node.getBoundingClientRect().bottom > start)
      if (visible) position.current = {
        id: visible.dataset.messageId!, index: Number(visible.dataset.messageIndex),
        offset: visible.getBoundingClientRect().top - start
      }
    }
    onOrganize()
  }
  useLayoutEffect(() => {
    const container = previewRef.current
    const anchor = position.current
    if (toolsOpen || !anchor || !container) return
    position.current = undefined
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-message-index]'))
    const target = nodes.find((node) => node.dataset.messageId === anchor.id) ??
      nodes[Math.min(nodes.length - 1, anchor.index)]
    if (target) container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - anchor.offset
  }, [toolsOpen])
  const { matches, results } = useMemo(() => {
    if (!query) return { matches: 0, results: [] }
    return {
      matches: countMatches(messages.map((message) => `${message.header}\n${message.text}`).join('\n\n'), query),
      results: searchRecordMessages(messages, query)
    }
  }, [messages, query])

  const matchedBatches = useMemo(() => new Set(
    results.map((hit) => Math.floor(hit.messageIndex / messageBatchSize))
  ), [results])
  // 用户改动关键词后，之前定位的那条就不再适用，重新开始
  const firstRun = useRef(true)
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      return
    }
    setActiveMessage(undefined)
  }, [query])

  useEffect(() => {
    if (activeMessage === undefined) return
    const container = previewRef.current
    if (!container) return
    const target = container.querySelector(`[data-message-index="${activeMessage}"]`)
    if (!(target instanceof HTMLElement)) return
    // Smooth scrolling through unmeasured batches can stop at an obsolete estimate.
    // Jump straight to the fully laid-out batch, then correct a boundary if needed.
    const center = () => target.scrollIntoView({ block: 'center', behavior: 'instant' })
    center()
    const frame = requestAnimationFrame(() => {
      const view = container.getBoundingClientRect()
      const line = target.getBoundingClientRect()
      if (line.bottom <= view.top || line.top >= view.bottom) center()
    })
    return () => cancelAnimationFrame(frame)
  }, [activeMessage])

  return (
    <>
    <Modal title={record.name} onClose={() => { if (!saving) onClose() }} roundedScroll>
      <div className="detail-meta">
        <span>来源：{record.sourceType === 'manual' ? '手动内容' : '海豹日志'}</span>
        <span>状态：{statusLabel(record.status)}</span>
        <span>
          日期：{record.playDate || '日期未知'}（
          {record.dateSource === 'manual' ? '手动' : record.dateSource === 'parsed' ? '自动解析' : '未取得'}）
        </span>
        {record.fetchedAt && <span>最近抓取：{new Date(record.fetchedAt).toLocaleString()}</span>}
        <button className="text-button organize-button" onClick={openTools}>正文整理</button>
      </div>
      <ReaderToolbar reader={reader} onScope={() => setActiveMessage(undefined)} />
      <div className="detail-search">
        <input
          value={searchValue}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="在当前场次正文内搜索"
        />
        <span aria-live="polite">{searchPending ? '搜索中…' : query ? `${matches} 处` : ''}</span>
      </div>
      {query && results.length > 0 && (
        <div className="detail-search-results" aria-busy={searchPending} inert={searchPending}>
          <div className="detail-search-results-head">
            找到 {results.length} 条相关记录
            <button className="text-button" onClick={() => setQuery('')}>
              清除
            </button>
          </div>
          {Array.from({ length: Math.ceil(results.length / hitBatchSize) }, (_, batch) => {
            const start = batch * hitBatchSize
            const selected = activeMessage !== undefined &&
              activeMessage >= results[start]!.messageIndex &&
              activeMessage <= results[Math.min(start + hitBatchSize, results.length) - 1]!.messageIndex
            return <SearchHitBatch key={start} start={start} results={results}
              activeMessage={selected ? activeMessage : undefined} setActiveMessage={setActiveMessage} />
          })}
        </div>
      )}
      <div className="log-preview" aria-busy={visibleCount < messages.length} {...reader.content}>
        {messages.length ? (
          Array.from({ length: Math.ceil(visibleCount / messageBatchSize) }, (_, batch) => {
            const start = batch * messageBatchSize
            const active = activeMessage !== undefined && activeMessage >= start && activeMessage < start + messageBatchSize
            return <MessageBatch
              key={start}
              start={start}
              messages={messages}
              query={matchedBatches.has(batch) ? query : ''}
              dense={matchedBatches.size > 3}
              activeMessage={active ? activeMessage : undefined}
              merged={merged}
              attributes={reader.attributes}
              beginEdit={beginEdit}
            />
          })
        ) : (
          <div className="module-empty">
            {record.rawContent || record.manualContent
              ? '当前没有可见消息，请检查正文整理中的阅读设置或已删除的消息。'
              : '尚无可预览正文，请先检测链接。'}
          </div>
        )}
      </div>
    </Modal>
    <ReaderSheet reader={reader} saveImage={saveTextImage} onEdit={beginEdit} />
    {draft && <Modal title="编辑正文" onClose={() => { if (!saving) setDraft(undefined) }}>
      <div className="message-editor-fields">
        <label>团内称呼<input value={draft.speaker} disabled={saving}
          onChange={(event) => setDraft({ ...draft, speaker: event.target.value })} /></label>
        <EditOptions record={record} messageId={draft.id} scope={draft.scope}
          onScope={(scope) => { if (!saving) setDraft({ ...draft, scope }) }} />
        <label>正文内容<textarea autoFocus value={draft.text} disabled={saving}
          onChange={(event) => setDraft({ ...draft, text: event.target.value })} /></label>
        {saveError && <p className="error-text" role="alert">{saveError}</p>}
      </div>
      <footer className="modal-actions">
        <button className="text-button delete-line" disabled={saving} onClick={() => setDeletePending(true)}>
          删除此条
        </button>
        <button className="secondary" disabled={saving} onClick={() => setDraft(undefined)}>取消</button>
        <button className="primary" disabled={saving} onClick={() => void saveMessage()}>{saving ? '保存中…' : '保存正文'}</button>
      </footer>
    </Modal>}
    {draft && deletePending && (
      <ConfirmDialog
        options={{
          title: '删除此条消息？',
          text: '仅移除此条发言。可在正文整理的“已删除的消息”中恢复。',
          confirmLabel: '确认删除',
          danger: true,
          onConfirm: () => saveMessage(true)
        }}
        onClose={() => setDeletePending(false)}
      />
    )}
    </>
  )
}

export default function App(): React.JSX.Element {
  const displaySize = useDisplaySize()
  const [page, setPage] = useState<Page>('records')
  const [snapshot, setSnapshot] = useState<AppSnapshot>(emptySnapshot)
  const [appVersion, setAppVersion] = useState('')
  const [noteCreating, setNoteCreating] = useState(false)
  // 资料汇总页的「+ 导图/链接/文件」按钮在页头，而表单在页面组件里，
  // 用这个值把「要新建哪种资料」传过去（与闲记的 creating 同一套做法）
  const [resourceCreating, setResourceCreating] = useState<ModuleResourceKind | undefined>()
  const [loading, setLoading] = useState(true)
  const [windowMaximized, setWindowMaximized] = useState(false)
  const [confirmOptions, setConfirmOptions] = useState<ConfirmOptions>()
  const [message, setMessage] = useState<Feedback>()
  const [cacheWarning, setCacheWarning] = useState(0)
  const [messageClosing, setMessageClosing] = useState(false)
  const [moduleDraft, setModuleDraft] = useState<ModuleDraft>()
  const [moduleSearch, setModuleSearch] = useState<Record<string, string>>({})
  /*
   * 导图大纲缓存：resourceId → 该导图的全部大纲行。
   *
   * 读导图是异步的，而搜索是同步渲染的，所以先装好再搜。
   *
   * 0.7.9：类型此前错写成 string[]，而 IPC 返回的是 { text, depth }[]。
   * 类型写错让下面 moduleOutlineHits 里「把对象当字符串用」的 bug 通过了
   * 类型检查，运行时抛 line.toLocaleLowerCase is not a function，
   * React 随即卸载整棵组件树——用户看到的就是白屏死机。这里按真实结构声明。
   */
  const [outlineCache, setOutlineCache] = useState<Record<string, MindmapPreviewApi['outline']>>({})
  const [recordDraft, setRecordDraft] = useState<RecordDraft>()
  const [sequencePicker, setSequencePicker] = useState<SequencePickerState>()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [filterOpen, setFilterOpen] = useState(false)
  const [tools, setTools] = useState<{ moduleId: string; recordId?: string }>()
  const [tableImportOpen, setTableImportOpen] = useState(false)
  const [batchCheckOpen, setBatchCheckOpen] = useState(false)
  const [journalCard, setJournalCard] = useState<string>()
  const [journalTransfer, setJournalTransfer] = useState(false)
  const [journalBusy, setJournalBusy] = useState(false)
  const { imageNotice, saveWithNotice } = useImageNotice()
  const journalReturn = useRef<Exclude<Page, 'journal'>>('records')
  function openJournal(cardId?: string, transfer = false) {
    if (page === 'journal') return
    journalReturn.current = page
    setJournalCard(cardId)
    setJournalTransfer(transfer)
    setPage('journal')
  }
  const [journalFocus,setJournalFocus]=useState<string>()
  const [detailRecordId, setDetailRecordId] = useState<string>()
  // 从模组搜索点进场次时带过去的搜索词与首次命中位置，详情页会直接高亮并标出那条
  const [detailQuery, setDetailQuery] = useState('')
  const [detailMessageIndex, setDetailMessageIndex] = useState<number>()
  const [exportAction, setExportAction] = useState<ExportAction>()
  const [singleExport, setSingleExport] = useState<{ id:string; moduleId:string; format:RecordExportFormat; patch:ExportPatch }>()
  const [coc7Draft, setCoc7Draft] = useState<Coc7ImportPreview>()
  const [importingCharacter, setImportingCharacter] = useState(false)
  // The editor keeps its own opening version even if another operation refreshes the list.
  const [editingCard, setEditingCard] = useState<{ base: CharacterData; isNew: boolean; error?: string }>()
  const [deletingCard, setDeletingCard] = useState(false)
  const [backupChoiceOpen, setBackupChoiceOpen] = useState(false)
  const [restorePreview, setRestorePreview] = useState<BackupPreviewApi>()
  const [clearDataOpen, setClearDataOpen] = useState(false)
  const [cacheInfo, setCacheInfo] = useState<{ bytes: number; files: number }>({ bytes: 0, files: 0 })
  const [archiveStatus, setArchiveStatus] = useState<{ ok: boolean; reason?: string }>()
  const collapseWrites = useRef<Record<string, Promise<void>>>({})

  const workspace = useRef<WorkspaceCache | undefined>(undefined)
  const requestNumber = useRef(0)
  const themeRequest = useRef(0)
  const savedTheme = useRef(snapshot.settings.theme)
  const pendingTheme = useRef<'light' | 'dark' | undefined>(undefined)
  const refresh = async (): Promise<void> => {
    const request = ++requestNumber.current
    const previous = workspace.current
    const update = await window.coc.app.workspaceView(previous?.cursor)
    if (request !== requestNumber.current) return
    const next = applyWorkspaceUpdate(update, previous)
    if (!previous && update.pendingCacheFailures) setCacheWarning(update.pendingCacheFailures)
    workspace.current = next.cache
    const value = next.snapshot
    const theme = pendingTheme.current ?? value.settings.theme
    if (!pendingTheme.current) savedTheme.current = theme
    setSnapshot({ ...value, settings: { ...value.settings, theme } })
    document.documentElement.dataset.theme = theme
    setLoading(false)
    if (!appVersion) setAppVersion(await window.coc.app.version())
  }

  useEffect(() => {
    if (!loading) void window.coc.app.ready()
  }, [loading])

  // 文件系统统计只在显示设置时使用。折叠模组、调字号和编辑草稿不扫描磁盘。
  useEffect(() => {
    if (loading || page !== 'settings') return
    let active = true
    void Promise.allSettled([window.coc.backup.cacheStats(), window.coc.files.archiveStatus()]).then(([cache, archive]) => {
      if (!active) return
      if (cache.status === 'fulfilled') setCacheInfo(cache.value)
      setArchiveStatus(archive.status === 'fulfilled' ? archive.value : undefined)
    })
    return () => { active = false }
  }, [loading, page, snapshot.records, snapshot.settings.archiveDirectory])

  // 一次输入只搜一次，输入框之外的弹窗、提示和勾选不会触发重复全文扫描。
  const recordsByModule = useMemo(() => {
    const groups = new Map<string, SessionRecord[]>()
    for (const record of snapshot.records) {
      const group = groups.get(record.moduleId)
      if (group) group.push(record)
      else groups.set(record.moduleId, [record])
    }
    return groups
  }, [snapshot.records])
  const search = useModuleSearch(recordsByModule, moduleSearch, snapshot.settings.filterPreset, setMessage)

  // 导图大纲的命中。大纲要先读导图才能拿到，而搜索是同步渲染的，
  // 所以用 outlineCache 预先装好（见下面的 useEffect）。
  const moduleOutlineHits = (module: ModuleRecord): OutlineSearchHit[] => {
    const query = moduleSearch[module.id]?.trim()
    if (!query) return []
    const entries = snapshot.resources
      .filter((resource) => resource.moduleId === module.id && resource.kind === 'mindmap')
      .map((resource) => ({
        resourceId: resource.id,
        resourceTitle: resource.title || resource.path || '未命名导图',
        /*
         * outline 的元素是 { text, depth }，不是字符串。
         *
         * 0.7.9：这里此前直接把对象数组当成字符串数组传下去，searchOutline 里
         * 调 line.toLocaleLowerCase() 抛「不是函数」，React 渲染异常会把整棵
         * 组件树卸载——用户看到的就是「输入任意字符应用直接白屏死机」。
         * 只取 text；顺带用 filter 兜住 undefined，避免坏数据再次炸掉整页。
         */
        lines: (outlineCache[resource.id] ?? [])
          .map((line) => line?.text)
          .filter((text): text is string => typeof text === 'string' && text.length > 0)
      }))
      .filter((entry) => entry.lines.length > 0)
    return searchOutline(entries, query)
  }

  useEffect(() => {
    void refresh().catch((error: unknown) => {
      setMessage(error instanceof Error ? error.message : '无法读取本地数据')
      setLoading(false)
    })
  }, [])

  /**
   * 预读导图大纲，供全模组搜索使用。
   *
   * 只读不写，读失败（文件被移走、格式不对）就跳过——搜索少一份来源，
   * 但不该因此报错打断界面。
   */
  useEffect(() => {
    const mindmaps = snapshot.resources.filter(
      (resource) => resource.kind === 'mindmap' && resource.path
    )
    if (!mindmaps.length) {
      setOutlineCache({})
      return
    }
    let cancelled = false
    void Promise.all(
      mindmaps.map(async (resource) => {
        try {
          const data = await window.coc.resources.readMindmap(resource.path!)
          return [resource.id, data.outline] as const
        } catch {
          return [resource.id, [] as string[]] as const
        }
      })
    ).then((entries) => {
      if (cancelled) return
      setOutlineCache(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
    // 路径或 id 变化时重读；用串做依赖避免数组每次渲染都触发
  }, [snapshot.resources.map((resource) => `${resource.id}:${resource.path ?? ''}`).join('|')])

  useEffect(() => {
    if (!message) {
      setMessageClosing(false)
      return
    }
    setMessageClosing(false)
    const fadeTimer = window.setTimeout(() => setMessageClosing(true), 5000)
    const closeTimer = window.setTimeout(() => setMessage(undefined), 5550)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(closeTimer)
    }
  }, [message])

  useEffect(() => {
    const syncMaximized = (): void => {
      void window.coc.window.isMaximized().then(setWindowMaximized)
    }
    syncMaximized()
    window.addEventListener('resize', syncMaximized)
    return () => window.removeEventListener('resize', syncMaximized)
  }, [])

  const run = async (action: () => Promise<unknown>, success?: string): Promise<void> => {
    try {
      await action()
      await refresh()
      if (success) setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '操作未完成')
    }
  }

  // 折叠只改一个布尔值，不应等待整份快照、缓存统计和归档目录检查后才反馈。
  // 先更新本地快照让三角按钮和内容立即变化，再按模组串行写入数据库，避免快速连点时后一次状态被前一次覆盖。
  const toggleModuleCollapsed = (module: ModuleRecord): void => {
    const collapsed = !module.collapsed
    setSnapshot((current) => ({
      ...current,
      modules: current.modules.map((item) => (item.id === module.id ? { ...item, collapsed } : item))
    }))

    const previous = collapseWrites.current[module.id] ?? Promise.resolve()
    const write = previous.catch(() => undefined).then(async () => {
      try {
        const saved = await window.coc.modules.update(module.id, { collapsed })
        setSnapshot((current) => ({
          ...current,
          modules: current.modules.map((item) => (item.id === saved.id ? saved : item))
        }))
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          modules: current.modules.map((item) =>
            item.id === module.id ? { ...item, collapsed: !collapsed } : item
          )
        }))
        setMessage(error instanceof Error ? error.message : '保存模组折叠状态失败')
      }
    })
    collapseWrites.current[module.id] = write
    void write
  }

  // 文件已经生成后，界面刷新属于附加动作；即使刷新暂时失败，也不能把成功的
  // 下载/导出显示成失败。普通数据操作仍继续使用 run 的严格错误提示。
  const refreshAfterFileOperation = async (): Promise<void> => {
    try {
      await refresh()
    } catch {
      // 保留文件操作已经设置的成功提示。
    }
  }

  const exportRecord = async (recordId: string, format: RecordExportFormat, filters?: FilterPreset): Promise<void> => {
    try {
      const entry = await window.coc.files.exportRecord(recordId, format, filters)
      await refreshAfterFileOperation()
      setMessage(fileSaved(exportFormatLabel(format) + ' 已保存至归档目录', entry.path))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导出未完成')
    }
  }

  const createBackup = async (includeArchives: boolean): Promise<void> => {
    setBackupChoiceOpen(false)
    try {
      const result = await window.coc.backup.create(includeArchives)
      setMessage(`备份已保存：${result.path}`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '备份生成失败')
    }
  }

  const chooseRestore = async (): Promise<void> => {
    try {
      const preview = await window.coc.backup.chooseRestore()
      if (preview) setRestorePreview(preview)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法读取备份')
    }
  }

  const executeExport = async (format: ExportFormat, scope: 'all' | 'selected', patch: ExportPatch): Promise<void> => {
    if (!exportAction) return
    const ids = [...selected]
    const action = exportAction
    const saved: { moduleId: string; path: string }[] = []
    const scopeFolder = action === 'combine' ? 'combined' : 'archive'
    setExportAction(undefined)
    try {
      if (action === 'table') {
        const entry = await window.coc.files.exportTable(
          scope === 'selected' ? ids : undefined,
          format as TableExportFormat
        )
        setMessage(fileSaved('表格已保存至归档目录', entry.path))
      } else if (action === 'batch') {
        const groups = new Map<string, string[]>()
        for (const r of snapshot.records) {
          if (!selected.has(r.id)) continue
          const list = groups.get(r.moduleId) ?? []
          list.push(r.id)
          groups.set(r.moduleId, list)
        }
        for (const [moduleId, items] of groups) {
          const filters = exportPreset(snapshot.settings.filterPreset, moduleId, patch)
          const job = await window.coc.files.batchExport(items, format as RecordExportFormat, filters)
          for (const item of job.results) {
            if (item.state === 'success' && item.value?.path) saved.push({ moduleId, path: item.value.path })
          }
        }
        setMessage(filesSaved(`批量下载完成：成功 ${saved.length}，失败 ${ids.length - saved.length}。`, saved, scopeFolder))
      } else {
        const grouped = new Map<string, string[]>()
        for (const recordId of ids) {
          const record = snapshot.records.find((item) => item.id === recordId)
          if (!record) continue
          const group = grouped.get(record.moduleId) ?? []
          group.push(recordId)
          grouped.set(record.moduleId, group)
        }
        let included = 0
        let failed = 0
        for (const [moduleId, group] of grouped) {
          const filters = exportPreset(snapshot.settings.filterPreset, moduleId, patch)
          const result = await window.coc.files.exportCombined(group, format as CombinedExportFormat, filters)
          saved.push({ moduleId, path: result.entry.path })
          included += result.included.length
          failed += result.failed.length
        }
        setMessage(filesSaved(
          `合集已保存 ${saved.length} 份；包含 ${included} 场，跳过 ${failed} 场。`, saved, scopeFolder
        ))
      }
      await refreshAfterFileOperation()
    } catch (error) {
      const reason = error instanceof Error ? error.message : '导出未完成'
      if (saved.length) {
        await refreshAfterFileOperation()
        setMessage(filesSaved(`导出未全部完成，已保存 ${saved.length} 份。${reason}`, saved, scopeFolder))
      } else setMessage(reason)
    }
  }

  const saveModule = async (): Promise<void> => {
    if (!moduleDraft) return
    if (!moduleDraft.name.trim()) {
      setMessage('请填写模组名')
      return
    }
    // 跑团状态是必选项：新建时不预选，必须明确选一个
    if (!moduleDraft.playStatus) {
      setMessage('请选择跑团状态')
      return
    }
    const input = {
      name: moduleDraft.name,
      playStatus: moduleDraft.playStatus,
      kps: moduleDraft.kps,
      pairs: moduleDraft.pairs
    }
    await run(
      () =>
        moduleDraft.id ? window.coc.modules.update(moduleDraft.id, input) : window.coc.modules.create(input),
      '模组已保存'
    )
    setModuleDraft(undefined)
  }

  const saveTheme = async (theme: 'light' | 'dark'): Promise<void> => {
    const ticket = ++themeRequest.current
    function display(next: 'light' | 'dark'): void {
      document.documentElement.dataset.theme = next
      setSnapshot((current) => ({ ...current, settings: { ...current.settings, theme: next } }))
    }
    pendingTheme.current = theme
    display(theme)
    try {
      const saved = await window.coc.settings.update({ theme })
      savedTheme.current = saved.theme
    } catch (error) {
      if (ticket === themeRequest.current) {
        display(savedTheme.current)
        setMessage(error instanceof Error ? error.message : '主题保存失败')
      }
    } finally {
      if (ticket === themeRequest.current) pendingTheme.current = undefined
    }
  }

  const saveReading = async (filterPreset: Partial<FilterPreset>): Promise<void> => {
    const settings = await window.coc.settings.update({ filterPreset })
    setSnapshot((current) => ({ ...current, settings: { ...current.settings, filterPreset: settings.filterPreset } }))
  }

  const organize = async (
    moduleId: string,
    recordId: string | undefined,
    action: LogAction,
    draftVersion?: string
  ): Promise<void> => {
    const versions = snapshot.records.filter((item) => item.moduleId === moduleId)
      .map(({ id, updatedAt }) => ({ id, updatedAt: id === recordId && draftVersion ? draftVersion : updatedAt }))
    const changed = await window.coc.records.organize(moduleId, recordId, action, versions)
    const logged=await recordChange(actionTitles[action.kind],snapshot.records,changed).then(()=>true,()=>false)
    const byId = new Map(changed.map((item) => [item.id, item]))
    setSnapshot((current) => ({
      ...current,
      records: current.records.map((item) => byId.get(item.id) ?? item)
    }))
    setMessage(!logged?'正文已保存，但无法记录撤销历史，请检查空间。':action.kind === 'syncManualRoles' ? '手动场次的团员身份已同步。' : action.kind === 'delete' ? '消息已删除，可在正文整理中恢复。' : '正文修改已保存。')
  }

  const saveRecord = async (recordDraft: RecordDraft, allowSourceChange=false): Promise<void> => {
    if (recordDraft.link) {
      try {
        new URL(recordDraft.link)
      } catch {
        setMessage('请输入包含 http:// 或 https:// 的完整网址')
        return
      }
      const duplicate = await window.coc.records.findDuplicate(
        recordDraft.moduleId,
        recordDraft.link,
        recordDraft.id
      )
      if (duplicate && !allowSourceChange && !window.confirm(`这个链接已用于“${duplicate.name}”。仍然保存吗？`)) return
    }
    const original = recordDraft.id && snapshot.records.find(r=>r.id===recordDraft.id)
    if (!allowSourceChange && original && original.sourceType==='online' && original.link && recordDraft.link &&
      recordDraft.link!==original.link && !recordDraft.manualContent &&
      (original.rawContent?.messages.length || original.fetchedAt)) {
      setConfirmOptions({
        title: '更换日志来源',
        text: '会先获取并校验新日志，成功后才替换「' + original.name + '」的链接和正文。若需要两份记录，请取消并新建场次。',
        danger: true, confirmLabel: '确认更换',
        onConfirm: () => saveRecord(recordDraft, true)
      })
      return
    }
    const input = {
      name: recordDraft.name || undefined,
      link: recordDraft.link || undefined,
      manualContent: recordDraft.manualContent || undefined,
      manualFormat: recordDraft.manualContent ? recordDraft.manualFormat : undefined,
      manualNames: recordDraft.manualFormat === 'organized' ? recordDraft.manualNames : undefined,
      playDate: recordDraft.id ? recordDraft.playDate : recordDraft.playDate || undefined
    }
    await run(async () => {
      if (recordDraft.id) {
        const saved = await window.coc.records.update(recordDraft.id, {
          ...input,
          expectedUpdatedAt: recordDraft.expectedUpdatedAt,
          dateSource: recordDraft.playDate
            ? original && original.playDate === recordDraft.playDate ? original.dateSource : 'manual'
            : 'none'
        })
        if(saved.status==='valid' && saved.lastError) {
          setRecordDraft(undefined)
          setMessage(saved.lastError)
          return
        }
      } else {
        const added = await window.coc.records.create({
          moduleId: recordDraft.moduleId,
          ...(recordDraft.sequenceNo !== undefined ? { sequenceNo: recordDraft.sequenceNo } : {}),
          ...input
        })
        if(recordDraft.fetchAfter&&added.sourceType==='online'&&added.link){
          setRecordDraft(undefined)
          setMessage('场次已创建，正在获取完整正文…')
          try{
            const checked=await window.coc.records.probe(added.id)
            setMessage(checked.lastError || (checked.status==='valid' && checked.rawContent?.messages.length ? '完整正文已保存。' : '链接已保存，未获取到正文。'))
          }catch{setMessage('链接已保存，正文获取失败，请在批量检测中重试。')}
          return
        }
      }
      setRecordDraft(undefined)
      setMessage('场次已保存')
    })
  }

  const openRecordEditor = (module: ModuleRecord, sequenceNo?: number): void => {
    setRecordDraft({
      moduleId: module.id,
      name: sequenceNo !== undefined ? sessionNameFor(module.name, sequenceNo) : '',
      link: '',
      playDate: '',
      manualContent: '', fetchAfter: true,
      ...(sequenceNo !== undefined ? { sequenceNo } : {})
    })
  }

  // 添加场次：编号连续时直接打开编辑器；存在空缺（如删除过场次）时先让用户选择编号。
  // 0.6.6 起编号以场次名里的“第 N 场”为准，这里同样按名称取号，避免出现
  // “名称连续、编号却有空洞”的假空缺（导入表格重排过场次名时会出现）。
  const requestAddRecord = (module: ModuleRecord): void => {
    const used = snapshot.records
      .filter((record) => record.moduleId === module.id)
      .map((record) => sessionNumberFromName(record.name) ?? record.sequenceNo)
    const maximum = used.length ? Math.max(...used) : 0
    const usedSet = new Set(used)
    const gaps: number[] = []
    for (let number = 1; number <= maximum; number += 1) {
      if (!usedSet.has(number)) gaps.push(number)
    }
    if (!gaps.length) {
      openRecordEditor(module)
      return
    }
    setSequencePicker({
      moduleId: module.id,
      moduleName: module.name,
      used: [...used].sort((a, b) => a - b),
      gaps,
      next: maximum + 1
    })
  }

  const confirmSequence = (sequenceNo: number): void => {
    const module = snapshot.modules.find((item) => item.id === sequencePicker?.moduleId)
    setSequencePicker(undefined)
    if (module) openRecordEditor(module, sequenceNo)
  }

  // 新建草稿切换所属模组后，原编号选择不再适用，需要清空并重置预填名称
  const onRecordDraftChange = (draft: RecordDraft): void => {
    if (!draft.id && draft.moduleId !== recordDraft?.moduleId) {
      setRecordDraft({ ...draft, sequenceNo: undefined, name: '' })
      return
    }
    setRecordDraft(draft)
  }

  // A renderer connected to an older preload can only confirm a single, non-destructive operation.
  // All current packages use the transactional table IPC below, including one-row imports.
  const singleImport = async (rows:TableImportRow[]) => {
    const row=rows[0]
    const target=snapshot.modules.find(m=>m.name.toLowerCase()===row?.moduleName.toLowerCase())
    if (rows.length!==1 || !row || !target || !row.link || row.kps.length || row.pairs.length || row.manualContent)
      throw new Error('需要与当前界面匹配的程序文件才能安全批量导入。请重新打开更新后的程序。')
    const duplicate=await window.coc.records.findDuplicate(target.id,row.link)
    if(duplicate && (duplicate.rawContent || duplicate.manualContent || duplicate.name!==row.sessionName ||
      (row.playDate && row.playDate!==duplicate.playDate)))
      throw new Error('旧版导入接口不能安全更新这条记录。请重新打开更新后的程序。')
    return { row,target,duplicate,summary:{modules:0,records:duplicate?0:1,updated:duplicate?1:0,
      skipped:0,newModules:[],token:JSON.stringify([target.id,duplicate?.id,duplicate?.updatedAt,row])} }
  }
  const previewTableRows = async (rows: TableImportRow[]) => {
    if(typeof window.coc.records.previewTable==='function')return window.coc.records.previewTable(rows)
    return (await singleImport(rows)).summary
  }
  const importTableRows = async (
    rows: TableImportRow[],
    preview?: ImportOutcome & { token?: string }
  ): Promise<ImportOutcome> => {
    if (!preview?.token) throw new Error('请重新预览后确认导入。')
    let result: ImportOutcome
    if(typeof window.coc.records.commitTable==='function') {
      result = await window.coc.records.commitTable(rows,preview.token)
    } else {
      const {row,target:module,duplicate,summary}=await singleImport(rows)
      if(summary.token!==preview.token)throw new Error('场次已变化，请重新预览。')
      const touchedModuleIds=new Set<string>()
      touchedModuleIds.add(module.id)
      if(duplicate) await window.coc.records.resetProbe(duplicate.id)
      else await window.coc.records.create({
        moduleId:module.id, name:row.sessionName, link:row.link, playDate:row.playDate
      })
      for (const moduleId of touchedModuleIds) await window.coc.records.realignSequences(moduleId)
      result=summary
    }
    try { await refresh() }
    catch { setMessage('导入已保存，列表刷新失败。请重新打开应用查看，避免重复导入。') }
    return result
  }
  /** 只读选择七版模板并进入未保存草稿；取消或解析失败不写数据库。@returns 无返回值。 */
  const importCoc7Character = async (): Promise<void> => {
    setImportingCharacter(true)
    try {
      const preview = await window.coc.files.chooseCoc7Import()
      if (preview) setCoc7Draft(preview)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '角色卡读取失败')
    } finally {
      setImportingCharacter(false)
    }
  }

  /** 用户确认后原子新增角色；失败保留草稿以便重试。@param data 完整编辑草稿。@returns 无返回值。 */
  const saveImportedCharacter = async (data: CharacterData): Promise<void> => {
    try {
      await window.coc.characters.saveImported(data)
      setCoc7Draft(undefined)
      await refresh()
      setMessage('七版角色卡已导入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '角色卡保存失败，草稿已保留')
    }
  }

  const createCharacter = (): void => {
    setMessage(undefined)
    setEditingCard({ base: createEmptyCharacter({ edition: 7 }), isNew: true })
  }

  const saveCharacter = async (data: CharacterData, asCopy = false): Promise<void> => {
    if (!editingCard) return
    try {
      if (editingCard.isNew || asCopy) await window.coc.characters.create({ draft: data })
      else await window.coc.characters.update(editingCard.base.id, data, editingCard.base.updatedAt)
    } catch (error) {
      setEditingCard({
        ...editingCard,
        error: error instanceof Error ? error.message : '角色卡保存失败，草稿已保留。'
      })
      // Refresh the list behind the editor. Neither the draft nor its baseline changes.
      await refresh().catch(() => undefined)
      return
    }
    // The write committed. Retrying a failed list refresh must never duplicate a new card.
    setEditingCard(undefined)
    try {
      await refresh()
      setMessage(asCopy ? '已另存为新卡，原卡未改动。' : '角色卡已保存')
    } catch {
      setMessage('角色卡已保存，列表刷新失败，请重新打开应用查看。')
    }
  }

  const requestDeleteCharacter = (character: CharacterData): void => {
    setConfirmOptions({
      title: '删除角色卡',
      text: `删除角色卡“${character.basic.name || '未命名调查员'}”？模组内的 PC 名字会保留。未保存的编辑将一并丢弃。`,
      confirmLabel: '确认删除',
      danger: true,
      onConfirm: async () => {
        setDeletingCard(true)
        try {
          await window.coc.characters.delete(character.id, character.updatedAt)
        } catch (error) {
          const message = error instanceof Error ? error.message : '删除失败，草稿已保留。'
          // 刷新卡片列表供下次打开，当前编辑器仍保留原草稿和版本。
          await refresh().catch(() => undefined)
          setEditingCard((card) => (card?.base.id === character.id ? { ...card, error: message } : card))
          return
        } finally {
          setDeletingCard(false)
        }
        setEditingCard(undefined)
        try {
          await refresh()
          setMessage('角色卡已删除')
        } catch {
          setMessage('角色卡已删除，列表刷新失败，请重新打开应用查看。')
        }
      }
    })
  }

  const header = pageMeta[page]
  const versionLabel = appVersion ? `V${appVersion}` : ''

  return (
    <div className={windowMaximized ? 'window-frame maximized' : 'window-frame'}>
      <main className={windowMaximized ? 'app-shell maximized' : 'app-shell'}>
      <header className="titlebar" onDoubleClick={() => void window.coc.window.toggleMaximize()}>
        <span className="app-name">
          <img className="app-icon" src={appIcon} alt="" />
          COC 跑团记录簿
        </span>
        <WindowControls maximized={windowMaximized} />
      </header>
      <div className="workspace">
        <nav className="sidebar" aria-label="主导航">

          {(['records', 'characters', 'journal', 'resources', 'notes', 'settings'] as const).map((item) => (
            <button
              className={page === item ? 'nav-item active' : 'nav-item'}
              key={item}
              disabled={journalBusy}
              aria-current={page === item ? 'page' : undefined}
              onClick={() => item === 'journal' ? openJournal() : setPage(item)}
            >
              <span className="nav-dot" />
              {
                {
                  records: '跑团记录汇总',
                  characters: '调查员角色卡',
                  journal: '跑团档案',
                  resources: '资料汇总',
                  notes: '跑团闲记',
                  settings: '数据与设置'
                }[item]
              }
            </button>
          ))}
          <div className="privacy-note">
            <strong>{versionLabel}</strong>
            <span>数据仅本机保存、无账户</span>
            <span>仅海豹链接相关联网</span>
            <span>应用制作：亦如长风万里沙</span>
          </div>
        </nav>
        <section className="main-panel">
          <header className="module-header">
            <div>
              <h1>{header.title}</h1>
              <p>{header.subtitle(snapshot)}</p>
            </div>
            <div className="header-actions">
              {page === 'records' && (
                <button
                  className="primary"
                  onClick={() => setModuleDraft({ name: '', kps: [''], pairs: [] })}
                >
                  + 新建模组
                </button>
              )}
              {page === 'characters' && (
                <>
                  <button className="secondary" disabled={importingCharacter} onClick={() => void importCoc7Character()}>导入第七版角色卡</button>
                  <button className="primary" onClick={() => void createCharacter()}>
                    + 新建角色卡
                  </button>
                </>
              )}
              {page === 'notes' && (
                <button className="primary" onClick={() => setNoteCreating(true)}>
                  + 新建闲记
                </button>
              )}
              {page === 'resources' && (
                <>
                  <button className="primary" onClick={() => setResourceCreating('mindmap')}>
                    + 导图
                  </button>
                  <button className="primary" onClick={() => setResourceCreating('link')}>
                    + 链接
                  </button>
                  <button className="primary" onClick={() => setResourceCreating('file')}>
                    + 文件
                  </button>
                </>
              )}
            </div>
          </header>
          <div className={page === 'records' ? 'content records-content' : page === 'journal' ? 'content journal-content' : 'content'}>
            {cacheWarning > 0 && page === 'records' && (
              <div className="section-heading" role="alert">
                <span className="warning-text">还有 {cacheWarning} 场磁盘缓存未同步。正文保存在数据库中，请检查磁盘空间与目录权限后重启。</span>
                <button className="secondary" onClick={() => setCacheWarning(0)}>知道了</button>
              </div>
            )}
            {page === 'journal' && imageNotice}
            {message && !(page === 'journal' && imageNotice) && (
              <Notice value={message} setMessage={setMessage} closing={messageClosing} />
            )}
            {loading ? (
              <div className="empty-state">正在读取本地数据…</div>
            ) : page === 'journal' ? (
              <JournalPanel
                suspended={!!detailRecordId}
                onBusyChange={setJournalBusy}
                initialCard={journalCard}
                initialTransfer={journalTransfer}
                library={snapshot}
                filters={snapshot.settings.filterPreset}
                image={(title, lines, report) =>
                  report ? saveWithNotice(() => saveReportImage(report)) : saveTextImage(title, lines)
                }
                load={async (ids) => {
                  const wanted = new Set(ids)
                  return snapshot.records.filter((r) => wanted.has(r.id))
                }}
                close={() => setPage(journalReturn.current)}
                read={async (id, msg) => {
                  setDetailQuery('')
                  setDetailMessageIndex(undefined)
                  setJournalFocus(msg)
                  setDetailRecordId(id)
                }}
                send={async (json) =>
                  (await window.coc.app.saveArchive(json)) ? '合并文件已保存，请妥善保管。' : '已取消保存。'
                }
                receive={() =>
                  new Promise((resolve, reject) => {
                    const input = document.createElement('input')
                    input.type = 'file'
                    input.accept = '.json,application/json'
                    input.oncancel = () => resolve(undefined)
                    input.onchange = () => {
                      const file = input.files?.[0]
                      if (!file) resolve(undefined)
                      else void file.text().then(resolve, reject)
                    }
                    input.click()
                  })
                }
                commit={async (pack, keys, expected) => {
                  await window.coc.app.mergeArchive(pack, keys, expected)
                  await refresh()
                }}
              />
            ) : page === 'records' ? (
              <>
                <div className="toolbar records-toolbar">
                  <button className="secondary" onClick={() => setTableImportOpen(true)}>
                    导入表格
                  </button>
                  <button className="secondary" onClick={() => setExportAction('table')}>
                    导出表格
                  </button>
                  <span className="toolbar-divider" />
                  <button className="secondary" onClick={() => setBatchCheckOpen(true)}>
                    批量检测
                  </button>
                  <button
                    className="secondary"
                    disabled={!selected.size}
                    onClick={() => setExportAction('batch')}
                  >
                    批量下载
                  </button>
                  <button
                    className="secondary"
                    disabled={!selected.size}
                    onClick={() => setExportAction('combine')}
                  >
                    批量合成
                  </button>{' '}
                  <button className="secondary" onClick={() => setFilterOpen(true)}>
                    选项预设
                  </button>
                </div>
                {!snapshot.modules.length ? (
                  <div className="empty-state">
                    <h2>还没有模组</h2>
                    <p>先建立一个模组，再添加 KP、PC / PL 和场次记录。</p>
                    <button
                      className="primary"
                      onClick={() => setModuleDraft({ name: '', kps: [''], pairs: [] })}
                    >
                      新建第一个模组
                    </button>
                  </div>
                ) : (
                  <div className="module-list">
                    {snapshot.modules.map((module, moduleIndex) => {
                      const records = recordsByModule.get(module.id) ?? []
                      const recordHits = search.completed.get(module.id)?.hits ?? []
                      const searching = search.jobs.has(module.id) && !search.completed.has(module.id)
                      const outlineHits = module.collapsed ? [] : moduleOutlineHits(module)
                      const allSelected =
                        records.length > 0 && records.every((record) => selected.has(record.id))
                      return (
                        <section className="module-card" key={module.id}>
                          <header className="module-row">
                            <button
                              className="collapse-button"
                              aria-label={module.collapsed ? '展开模组' : '折叠模组'}
                              onClick={() => toggleModuleCollapsed(module)}
                            >
                              <SolidTriangleIcon className={module.collapsed ? 'collapsed' : ''} />
                            </button>
                            <button
                              className="module-name"
                              onClick={() =>
                                setModuleDraft({
                                  id: module.id,
                                  name: module.name,
                                  playStatus: module.playStatus,
                                  kps: module.kps.length ? module.kps : [''],
                                  pairs: module.pairs
                                })
                              }
                            >
                              {module.name}
                            </button>
                            <button
                              className="icon-button folder-action"
                              title="打开该模组归档文件夹"
                              onClick={() =>
                                void run(() => window.coc.files.openDirectory('module', module.id))
                              }
                            >
                              <FolderIcon />
                            </button>
                            <span className="count-badge">{records.length} 场</span>
                            <span className={`play-status-badge play-status-${module.playStatus}`}>
                              {MODULE_PLAY_STATUS_LABELS[module.playStatus]}
                            </span>
                            <div className="module-actions">
                              <label className="select-all">
                                <input
                                  type="checkbox"
                                  checked={allSelected}
                                  onChange={(event) =>
                                    setSelected((current) => {
                                      const next = new Set(current)
                                      for (const record of records) {
                                        if (event.target.checked) next.add(record.id)
                                        else next.delete(record.id)
                                      }
                                      return next
                                    })
                                  }
                                />
                                全选本模组
                              </label>

                              <button
                                className="text-button"
                                onClick={() => setTools({ moduleId: module.id })}
                              >
                                团员名册
                              </button>
                              <button
                                className="text-button"
                                onClick={() => requestAddRecord(module)}
                              >
                                + 添加场次
                              </button>
                              <button
                                className="icon-button"
                                disabled={moduleIndex === 0}
                                aria-label="模组上移"
                                onClick={() => void run(() => window.coc.modules.move(module.id, -1))}
                              >
                                ↑
                              </button>
                              <button
                                className="icon-button"
                                disabled={moduleIndex === snapshot.modules.length - 1}
                                aria-label="模组下移"
                                onClick={() => void run(() => window.coc.modules.move(module.id, 1))}
                              >
                                ↓
                              </button>
                              <button
                                className="icon-button module-remove"
                                aria-label={`删除模组 ${module.name}`}
                                title="删除模组"
                                onClick={() =>
                                  setConfirmOptions({
                                    title: '删除模组',
                                    text: `删除模组“${module.name}”及其场次？角色卡会保留。`,
                                    confirmLabel: '确认删除',
                                    danger: true,
                                    onConfirm: () =>
                                      run(
                                        () => window.coc.modules.delete(module.id),
                                        '模组已删除'
                                      )
                                  })
                                }
                              >
                                <XIcon />
                              </button>
                            </div>
                          </header>
                          {!module.collapsed && (
                            <>
                              <div className="participants">
                                <span>KP：{module.kps.join('、') || '未填写'}</span>
                                <span>
                                  PC / PL：
                                  {module.pairs
                                    .map((pair) => `${pair.pc || '未填写'} / ${pair.pl || '未填写'}`)
                                    .join('；') || '未填写'}
                                </span>
                                <div className="module-search-box">
                                  <input
                                    className="module-search" aria-busy={searching}
                                    type="text"
                                    aria-label={`在模组“${module.name}”的全部场次正文内搜索`}
                                    placeholder="全模组正文搜索"
                                    value={moduleSearch[module.id] ?? ''}
                                    onChange={(event) =>
                                      setModuleSearch((current) => ({
                                        ...current,
                                        [module.id]: event.target.value
                                      }))
                                    }
                                  />
                                  {(moduleSearch[module.id] ?? '') !== '' && (
                                    <button
                                      type="button"
                                      className="module-search-clear"
                                      aria-label={`清除模组“${module.name}”的正文搜索`}
                                      onClick={() => setModuleSearch((current) => ({ ...current, [module.id]: '' }))}
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              </div>
                              {(recordHits.length > 0 ||
                                outlineHits.length > 0) && (
                                <div className="module-search-results">
                                  <div className="module-search-head">
                                    在“{module.name}”中找到{' '}
                                    {recordHits.length > 0 &&
                                      `${recordHits.length} 场正文`}
                                    {recordHits.length > 0 &&
                                      outlineHits.length > 0 &&
                                      '、'}
                                    {outlineHits.length > 0 &&
                                      `${outlineHits.length} 份导图`}
                                    匹配
                                    <button
                                      className="text-button"
                                      onClick={() =>
                                        setModuleSearch((current) => ({ ...current, [module.id]: '' }))
                                      }
                                    >
                                      清除
                                    </button>
                                  </div>
                                  <ul>
                                    {recordHits.map((hit) => (
                                      <li key={hit.recordId}>
                                        <button
                                          className="module-search-hit"
                                          onClick={() => {
                                            // 把模组搜索的关键词与命中位置带进详情页，
                                            // 打开即高亮并标出那条消息
                                            setDetailQuery(moduleSearch[module.id] ?? '')
                                            setDetailMessageIndex(hit.messageIndex)
                                            setDetailRecordId(hit.recordId)
                                          }}
                                        >
                                          <span className="module-search-hit-head">
                                            <strong>{hit.recordName}</strong>
                                            <span className="module-search-count">{hit.matches} 处</span>
                                          </span>
                                          <span className="module-search-excerpt">
                                            {hit.excerptLength > 0 ? (
                                              <>
                                                {hit.excerpt.slice(0, hit.excerptStart)}
                                                <mark>
                                                  {hit.excerpt.slice(
                                                    hit.excerptStart,
                                                    hit.excerptStart + hit.excerptLength
                                                  )}
                                                </mark>
                                                {hit.excerpt.slice(
                                                  hit.excerptStart + hit.excerptLength
                                                )}
                                              </>
                                            ) : (
                                              hit.excerpt
                                            )}
                                          </span>
                                        </button>
                                      </li>
                                    ))}
                                    {/* 0.6.8：导图大纲的命中。按「命中了哪几个节点」展示，
                                        点「预览」直接打开那张导图。 */}
                                    {outlineHits.map((hit) => (
                                      <li key={hit.resourceId}>
                                        <div className="module-search-hit outline-hit">
                                          <span className="module-search-hit-head">
                                            <strong>{hit.resourceTitle}</strong>
                                            <span className="resource-kind resource-kind-mindmap">
                                              导图
                                            </span>
                                            <span className="module-search-count">
                                              {hit.matches} 个节点
                                            </span>
                                          </span>
                                          <span className="module-search-excerpt">
                                            {hit.lines.map((line) => (
                                              <span key={line} className="outline-line">
                                                {line}
                                              </span>
                                            ))}
                                          </span>
                                        </div>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {records.length ? (
                                <div className="module-records-viewport">
                                  <div className="module-records-scroll">
                                    <table>
                                  <thead>
                                    <tr>
                                      <th className="check-column">选择</th>
                                      <th>名称</th>
                                      <th>状态</th>
                                      <th>跑团日期</th>
                                      <th>操作</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {records.map((record, recordIndex) => (
                                      <tr key={record.id}>
                                        <td>
                                          <input
                                            aria-label={`选择 ${record.name}`}
                                            type="checkbox"
                                            checked={selected.has(record.id)}
                                            onChange={(event) =>
                                              setSelected((current) => {
                                                const next = new Set(current)
                                                if (event.target.checked) next.add(record.id)
                                                else next.delete(record.id)
                                                return next
                                              })
                                            }
                                          />
                                        </td>
                                        <td>
                                          <button
                                            className="record-name"
                                            onClick={() => setDetailRecordId(record.id)}
                                          >
                                            {record.name}
                                          </button>
                                          {record.link && (
                                            /*
                                             * 不加 title（0.8.1）。
                                             *
                                             * 用户反馈「鼠标停留在跑团链接时，过一会会自动
                                             * 出现完整地址的悬停窗，这个功能在跑团记录页面
                                             * 没有必要」——那是浏览器原生 title 提示，样式是
                                             * 系统黑底方块，与应用风格也不一致。
                                             * 地址文字本身仍然显示（过长会截断），需要完整
                                             * 地址时点进详情页即可。
                                             */
                                            <small className="record-link">{record.link}</small>
                                          )}
                                        </td>
                                        <td>
                                          <span className={`status status-${record.status}`}>
                                            {statusLabel(record.status)}
                                          </span>
                                        </td>
                                        <td>{record.playDate || '日期未知'}</td>
                                        <td>
                                          <div className="row-actions">
                                            <button
                                              className="text-button"
                                              disabled={record.sourceType === 'manual'}
                                              title={
                                                record.sourceType === 'manual'
                                                  ? '手动内容无需检测'
                                                  : '检测并更新缓存'
                                              }
                                              onClick={() =>
                                                void run(
                                                  async () => {
                                                    const result=await window.coc.records.probe(record.id)
                                                    setMessage(result.lastError || (result.status==='valid' ? '完整正文已保存。' : '本次未获取到有效正文。'))
                                                  }
                                                )
                                              }
                                            >
                                              检测
                                            </button>
                                            {(
                                              ['raw', 'doc', 'dialogue-doc', 'docx', 'txt', 'pdf'] as const
                                            ).map((format) => (
                                              <button
                                                className="text-button"
                                                key={format}
                                                onClick={() => format === 'raw' ? void exportRecord(record.id, format) :
                                                  setSingleExport({ id:record.id, moduleId:record.moduleId, format, patch:{} })}
                                              >
                                                {exportFormatLabel(format)}
                                              </button>
                                            ))}
                                            <button
                                              className="icon-button"
                                              disabled={recordIndex === 0}
                                              aria-label="场次上移"
                                              onClick={() =>
                                                void run(() => window.coc.records.move(record.id, -1))
                                              }
                                            >
                                              ↑
                                            </button>
                                            <button
                                              className="icon-button"
                                              disabled={recordIndex === records.length - 1}
                                              aria-label="场次下移"
                                              onClick={() =>
                                                void run(() => window.coc.records.move(record.id, 1))
                                              }
                                            >
                                              ↓
                                            </button>
                                            <button
                                              className="text-button"
                                              onClick={() =>
                                                setRecordDraft({
                                                  id: record.id,
                                                  expectedUpdatedAt: record.updatedAt,
                                                  moduleId: record.moduleId,
                                                  name: record.name,
                                                  link: record.link || '',
                                                  playDate: record.playDate || '',
                                                  manualContent: record.manualContent || ''
                                                })
                                              }
                                            >
                                              编辑
                                            </button>
                                            <button
                                              className="icon-button module-remove"
                                              aria-label={`删除场次 ${record.name}`}
                                              title="删除场次"
                                              onClick={() =>
                                                setConfirmOptions({
                                                  title: '删除场次',
                                                  text: `删除场次“${record.name}”？`,
                                                  confirmLabel: '确认删除',
                                                  danger: true,
                                                  onConfirm: () => {
                                                    setSelected((current) => {
                                                      const next = new Set(current)
                                                      next.delete(record.id)
                                                      return next
                                                    })
                                                    return run(
                                                      () => window.coc.records.delete(record.id),
                                                      '场次已删除'
                                                    )
                                                  }
                                                })
                                              }
                                            >
                                              <XIcon />
                                            </button>
                                          </div>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                    </table>
                                  </div>
                                </div>
                              ) : (
                                <div className="module-empty">
                                  暂无场次。可以添加海豹链接，或直接粘贴手动记录。
                                </div>
                              )}
                            </>
                          )}
                        </section>
                      )
                    })}
                  </div>
                )}
              </>
            ) : page === 'resources' ? (
              <ResourcesPage
                modules={snapshot.modules}
                resources={snapshot.resources}
                hiddenGroups={snapshot.settings.hiddenResourceGroups ?? []}
                retainedGroups={snapshot.settings.retainedResourceGroups ?? []}
                creating={resourceCreating}
                onCreatingHandled={() => setResourceCreating(undefined)}
                onChanged={refresh}
                onNotice={setMessage}
              />
            ) : page === 'characters' ? (
              snapshot.characters.length ? (
                <div className="character-grid">
                  {snapshot.characters.map((character) => {
                    const linkedModules = snapshot.modules.filter((item) =>
                      character.moduleIds.includes(item.id)
                    )
                    const topSkills = [...character.skills]
                      .sort((a, b) => skillFinal(b) - skillFinal(a))
                      .slice(0, 3)
                    return (
                      <article className="character-card" key={character.id}>
                        <div className="character-card-head">
                          <span>
                            {linkedModules.map((item) => item.name).join('、') || '未关联模组'}
                          </span>
                          <span className="edition-badge">第{character.edition === 7 ? '七' : '六'}版</span>
                        </div>
                        <div className="character-card-heading">
                          <button
                            className="character-card-main"
                            aria-label={`编辑角色卡 ${character.basic.name || '未命名调查员'}`}
                            onClick={() => {
                              setMessage(undefined)
                              setEditingCard({ base: character, isNew: false })
                            }}
                          >
                            <strong>{character.basic.name || '未命名调查员'}</strong>
                          </button>
                        </div>
                        <span>{character.basic.age || '未关联年龄'} · {character.basic.occupation || '未填写职业'}</span>
                        <span className="attribute-summary">
                          力量 {character.attrs.STR} · 体质 {character.attrs.CON} · 敏捷{' '}
                          {character.attrs.DEX} · 智力 {character.attrs.INT}
                        </span>
                        <span className="character-skills">
                          {topSkills.map((skill) => `${skill.name} ${skillFinal(skill)}`).join(' · ')}
                        </span>
                      </article>
                    )
                  })}
                </div>
              ) : (
                <div className="empty-state">
                  <h2>还没有调查员角色卡</h2>
                  <p>可创建第六版或第七版角色卡，属性换版会自动换算并保留原始快照。</p>
                  <button className="primary" onClick={() => void createCharacter()}>
                    新建第一张角色卡
                  </button>
                </div>
              )
            ) : page === 'notes' ? (
              <NoteBoard
                notes={snapshot.notes}
                modules={snapshot.modules}
                creating={noteCreating}
                onCreatingHandled={() => setNoteCreating(false)}
                onChanged={refresh}
                onNotice={setMessage}
                onStartCreating={() => setNoteCreating(true)}
              />
            ) : (
              <div className="settings-grid">
                <section className="settings-card">
                  <h2>数据概览</h2>
                  <div className="stats">
                    <div>
                      <strong>{snapshot.modules.length}</strong>
                      <span>模组</span>
                    </div>
                    <div>
                      <strong>{snapshot.records.length}</strong>
                      <span>场次</span>
                    </div>
                    <div>
                      <strong>{snapshot.characters.length}</strong>
                      <span>角色卡</span>
                    </div>
                    <div>
                      <strong>{snapshot.notes.length}</strong>
                      <span>闲记</span>
                    </div>
                    <div>
                      <strong>{snapshot.resources.length}</strong>
                      <span>资料</span>
                    </div>
                  </div>
                </section>
                <section className="settings-card">
                  <h2>备份与恢复</h2>
                  <p>可只备份应用数据，也可将应用已登记的归档文件一并保存。恢复前会先显示内容摘要。</p>
                  <p>普通备份不含书签、收藏、线索和调查员生涯。请另存跑团档案。修改历史和阅读进度仅保存在本机。</p>
                  <div className="header-actions">
                    <button className="primary" onClick={() => setBackupChoiceOpen(true)}>
                      导出备份
                    </button>
                    <button className="secondary" onClick={() => void chooseRestore()}>
                      恢复备份
                    </button>
                    <button className="secondary" onClick={() => openJournal(undefined, true)}>
                      另存跑团档案
                    </button>
                  </div>
                </section>
                <section className="settings-card">
                  <h2>界面外观</h2>
                  <p>主题会立即保存，重新启动后保持。</p>
                  <div className="segmented">
                    <button
                      className={snapshot.settings.theme === 'light' ? 'active' : ''}
                      onClick={() => void saveTheme('light')}
                    >
                      浅色
                    </button>
                    <button
                      className={snapshot.settings.theme === 'dark' ? 'active' : ''}
                      onClick={() => void saveTheme('dark')}
                    >
                      深色
                    </button>
                  </div>
                </section>
                <section className="settings-card">
                  <h2>显示字号</h2>
                  <div className="segmented" aria-label="显示字号">
                    {DISPLAY_SIZES.map((size) => (
                      <button key={size.value} className={displaySize.size === size.value ? 'active' : ''}
                        aria-pressed={displaySize.size === size.value} onClick={() => displaySize.chooseSize(size.value)}>
                        {size.label}
                      </button>
                    ))}
                  </div>
                  {displaySize.error && <p role="alert">{displaySize.error}</p>}
                </section>
                <section className="settings-card">
                  <h2>阅读设置</h2>
                  <p className="muted">阅读和正文导出的默认选项，模组可单独设置。</p>
                  <ReadingOptions preset={snapshot.settings.filterPreset}
                    onPreset={(patch) => saveReading(patch).catch((error: unknown) => {
                      setMessage(error instanceof Error ? error.message : '保存阅读设置失败')
                    })} />
                  <button className="secondary" onClick={() => setFilterOpen(true)}>全部选项预设</button>
                </section>
                <section className="settings-card">
                  <h2>下载归档位置</h2>
                  <p className="path-text">{snapshot.settings.archiveDirectory}</p>
                  {archiveStatus && !archiveStatus.ok && (
                    <p className="archive-warning">
                      此目录当前无法写入{archiveStatus.reason ? `（${archiveStatus.reason}）` : ''}
                      ，下载、合成与导出会失败。请点“更改位置”重新选择，或点“恢复默认位置”。
                    </p>
                  )}
                  <p className="muted">新下载和导出的文件会写入此目录；应用只管理已登记文件。</p>
                  <div className="header-actions">
                    <button
                      className="secondary"
                      onClick={() =>
                        void (async () => {
                          const selectedPath = await window.coc.files.chooseArchiveDirectory()
                          if (selectedPath) {
                            await refresh()
                            setMessage(`归档位置已改为：${selectedPath}`)
                          }
                        })()
                      }
                    >
                      更改位置
                    </button>
                    <button
                      className="secondary"
                      onClick={() =>
                        void (async () => {
                          try {
                            const fallback = await window.coc.files.archiveDefault()
                            await refresh()
                            setMessage(`归档位置已恢复为：${fallback}`)
                          } catch (error) {
                            setMessage(error instanceof Error ? error.message : '无法恢复默认位置')
                          }
                        })()
                      }
                    >
                      恢复默认位置
                    </button>
                    <button
                      className="secondary"
                      onClick={() => void run(() => window.coc.files.openDirectory('archive'))}
                    >
                      打开文件夹
                    </button>
                  </div>
                </section>
                <section className="settings-card">
                  <h2>记录缓存</h2>
                  <p>
                    可释放 {cacheInfo.bytes.toLocaleString()} 字节，共 {cacheInfo.files}{' '}
                    个可重新抓取的缓存文件。
                  </p>
                  <button
                    className="secondary"
                    disabled={!cacheInfo.files}
                    onClick={() =>
                      setConfirmOptions({
                        title: '清理记录缓存',
                        text: `清理 ${cacheInfo.files} 个记录缓存文件？不会删除场次、角色卡或归档文件。`,
                        confirmLabel: '确认清理',
                        onConfirm: async () => {
                          try {
                            const removed = await window.coc.backup.clearCache()
                            await refresh()
                            setMessage(
                              `已清理 ${removed.files} 个缓存文件，释放 ${removed.bytes} 字节。`
                            )
                          } catch (error) {
                            setMessage(error instanceof Error ? error.message : '缓存清理失败')
                          }
                        }
                      })
                    }
                  >
                    清理记录缓存
                  </button>
                </section>
                <section className="settings-card danger-card">
                  <h2>清空应用数据</h2>
                  <p>默认保留设置、归档位置和已保存的导入映射。归档文件是否删除由您单独选择。</p>
                  <button className="danger-button" onClick={() => setClearDataOpen(true)}>
                    清空数据
                  </button>
                </section>
              </div>
            )}
          </div>
        </section>
      </div>
      {moduleDraft && (
        <ModuleEditor
          draft={moduleDraft}
          onChange={setModuleDraft}
          onCancel={() => setModuleDraft(undefined)}
          onSave={() => void saveModule()}
        />
      )}
      {recordDraft && (
        <RecordEditor
          key={recordDraft.id ?? 'new'}
          draft={recordDraft}
          modules={snapshot.modules}
          onChange={onRecordDraftChange}
          onCancel={() => setRecordDraft(undefined)}
          onSave={(value) => void saveRecord(value)}
        />
      )}
      {sequencePicker && (
        <SequencePickerDialog
          moduleName={sequencePicker.moduleName}
          gaps={sequencePicker.gaps}
          next={sequencePicker.next}
          used={sequencePicker.used}
          onClose={() => setSequencePicker(undefined)}
          onConfirm={confirmSequence}
        />
      )}
      {filterOpen && (
        <FilterEditor
          value={snapshot.settings.filterPreset}
          onClose={() => setFilterOpen(false)}
          onSave={(filterPreset) => {
            void run(() => window.coc.settings.update({ filterPreset }), '选项预设已保存')
            setFilterOpen(false)
          }}
        />
      )}
      {detailRecordId &&
        (() => {
          const record = snapshot.records.find((item) => item.id === detailRecordId)
          return record ? (
            <RecordDetail
              key={record.id}
              focusMessageId={journalFocus}
              record={record}
              preset={snapshot.settings.filterPreset}
              initialQuery={detailQuery}
              initialMessageIndex={detailMessageIndex}
              toolsOpen={Boolean(tools)}
              onOrganize={() => setTools({ moduleId: record.moduleId, recordId: record.id })}
              onSave={(action, version) => organize(record.moduleId, record.id, action, version)}
              onClose={() => {
                setJournalFocus(undefined)
                setDetailRecordId(undefined)
                setDetailQuery('')
                setDetailMessageIndex(undefined)
              }}
            />
          ) : null
        })()}
      {tools && (() => {
        const module = snapshot.modules.find((item) => item.id === tools.moduleId)
        return module && (
          <LogbookTools
            module={module}
            recordId={tools.recordId}
            records={snapshot.records.filter((item) => item.moduleId === module.id)}
            candidates={snapshot.characters.filter((item) => item.moduleIds.includes(module.id) || item.moduleId === module.id)
              .map((item) => item.basic.name).filter(Boolean)}
            preset={snapshot.settings.filterPreset}
            onPreset={saveReading}
            onAction={(action) => organize(module.id, tools.recordId, action)}
            onClose={() => setTools(undefined)}
          />
        )
      })()}
      {singleExport && (
        <Modal title={'导出 ' + exportFormatLabel(singleExport.format)} onClose={() => setSingleExport(undefined)}>
          <div className="form-grid export-dialog">
            <ExportPreferences global={snapshot.settings.filterPreset} modules={[singleExport.moduleId]}
              value={singleExport.patch} change={patch => setSingleExport({ ...singleExport, patch })} />
          </div>
          <footer className="modal-actions">
            <button className="secondary" onClick={() => setSingleExport(undefined)}>取消</button>
            <button className="primary" onClick={() => {
              setSingleExport(undefined)
              void exportRecord(singleExport.id, singleExport.format,
                exportPreset(snapshot.settings.filterPreset, singleExport.moduleId, singleExport.patch))
            }}>保存导出文件</button>
          </footer>
        </Modal>
      )}
      {exportAction && (
        <ExportDialog
          action={exportAction}
          global={snapshot.settings.filterPreset}
          modules={snapshot.records.filter(row => selected.has(row.id)).map(row => row.moduleId)}
          selectedCount={selected.size}
          onClose={() => setExportAction(undefined)}
          onConfirm={(format, scope, patch) => void executeExport(format, scope, patch)}
        />
      )}
      {tableImportOpen && (
        <RecordImportDialog onClose={() => setTableImportOpen(false)} onPreview={previewTableRows} onImport={importTableRows} />
      )}
      {batchCheckOpen && (
        <BatchCheckDialog
          modules={snapshot.modules}
          records={snapshot.records}
          onClose={() => setBatchCheckOpen(false)}
          onRefresh={refresh}
        />
      )}
      {coc7Draft && (
          <CharacterEditor
            character={coc7Draft.character}
            modules={snapshot.modules}
            importSummary={coc7Draft}
            onClose={() => setCoc7Draft(undefined)}
            onSave={saveImportedCharacter}
          />
        )}
      {/* 查看生涯时保留编辑器实例、输入内容、滚动位置和打开时的版本。 */}
      {editingCard && (
        <div hidden={page !== 'characters'} inert={deletingCard || !!confirmOptions}>
          <CharacterEditor
            key={editingCard.base.id}
            character={editingCard.base}
            modules={snapshot.modules}
            onClose={() => setEditingCard(undefined)}
            onSave={saveCharacter}
            onOpenCareer={editingCard.isNew ? undefined : () => openJournal(editingCard.base.id)}
            onDelete={editingCard.isNew ? undefined : () => requestDeleteCharacter(editingCard.base)}
            isNew={editingCard.isNew}
            saveError={editingCard.error}
          />
        </div>
      )}
      {confirmOptions && (
        <ConfirmDialog options={confirmOptions} onClose={() => setConfirmOptions(undefined)} />
      )}
      {backupChoiceOpen && (
        <BackupChoiceDialog
          onClose={() => setBackupChoiceOpen(false)}
          onSelect={(includeArchives) => void createBackup(includeArchives)}
        />
      )}
      {restorePreview && (
        <RestorePreviewDialog
          preview={restorePreview}
          onClose={() => setRestorePreview(undefined)}
          onConfirm={(options) => {
            void (async () => {
              try {
                await window.coc.backup.restore(restorePreview.token, options)
                await refresh()
                setRestorePreview(undefined)
                setMessage('备份已恢复。')
              } catch (error) {
                setMessage(error instanceof Error ? error.message : '恢复失败')
              }
            })()
          }}
        />
      )}
      {clearDataOpen && (
        <ClearDataDialog
          onClose={() => setClearDataOpen(false)}
          onConfirm={(options) => {
            void (async () => {
              try {
                const deleted = await window.coc.backup.clearData(options)
                await clearJournal()
                for(const k of Object.keys(localStorage))if(/^(coc-reader-position-v1|coc-reader-preset-v1|coc\.record-review\.120:)/.test(k))localStorage.removeItem(k)
                await refresh()
                setClearDataOpen(false)
                setMessage(`应用数据已清空；同时删除了 ${deleted} 个已登记归档文件。`)
              } catch (error) {
                setMessage(error instanceof Error ? error.message : '清空数据失败')
              }
            })()
          }}
        />
      )}
      </main>
    </div>
  )
}
