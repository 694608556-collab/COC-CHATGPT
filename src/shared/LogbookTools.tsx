import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FilterPreset, ModuleRecord, SessionRecord } from './types'
import { MEDIA_LABEL, SYSTEM_HINT } from './reading-preset'
import {
  deletedMessages,
  isOrganized,
  memberKey,
  parseManual,
  roster,
  type LogAction,
  type ManualFormat,
  type Member
} from './logbook'
import { manualRolePlan, roleNames as roles, type SyncRoles } from './manual-roles'
import { SelectField } from './SelectField'
import './logbook-tools.css'

type Options = {
  preset: FilterPreset
  onPreset: (patch: Partial<FilterPreset>) => void | Promise<void>
  disabled?: boolean
}
const original = {
  hideTime: '隐藏时间',
  hideYearMonthDay: '隐藏年月日',
  hidePlatformAccount: '隐藏平台账号',
  hideDiceCommands: '隐藏骰指令',
  hideOffTopic: '隐藏题外话'
}
const added = {
  hideImages: MEDIA_LABEL,
  hideEmpty: '隐藏空白消息',
  hideSystem: '隐藏系统消息',
  simplifyRolls: '简化判定描述',
  mergeConsecutive: '合并同一团员的连续发言'
}
const formats: Record<ManualFormat, string> = {
  auto: '自动识别',
  qq: 'QQ 聊天记录',
  organized: '已整理跑团日志',
  plain: '普通文本'
}
type Scope = 'one' | 'session' | 'module'
function friendly(error: unknown) {
  return error instanceof Error ? error.message : '保存失败，请重试。'
}
function mask(value: string) {
  return value.length > 4 ? '•••• ' + value.slice(-4) : '••••'
}
function display(name: string) {
  return !name || name === '未知发言者' ? '未署名' : name
}
export function ReadingOptions({
  preset,
  onPreset,
  disabled,
  all,
  batched,
  omitRolls
}: Options & { all?: boolean; batched?: boolean; omitRolls?: boolean }) {
  const hintId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Partial<FilterPreset>>({})
  async function change(key: keyof FilterPreset, checked: boolean) {
    if (!batched) {
      setPending({ [key]: checked })
      setBusy(true)
    }
    setError('')
    try {
      await onPreset({ [key]: checked })
    } catch (e) {
      setError(friendly(e))
    } finally {
      setPending({})
      setBusy(false)
    }
  }
  return (
    <>
      {Object.entries(all ? { ...original, ...added } : added)
        .filter(([key]) => !omitRolls || key !== 'simplifyRolls')
        .map(([key, label]) => (
          <label key={key} className="check lb-check">
            <input
              type="checkbox"
              disabled={busy || disabled}
              aria-describedby={key === 'hideSystem' ? hintId : undefined}
              checked={
                pending[key as keyof FilterPreset] ?? preset[key as keyof FilterPreset] ?? key === 'hideEmpty'
              }
              onChange={(e) => void change(key as keyof FilterPreset, e.target.checked)}
            />
            {label}
          </label>
        ))}
      <small className="lb-reading-hint" id={hintId}>
        {SYSTEM_HINT}
      </small>
      {error && (
        <span role="alert" className="lb-error">
          {error}
        </span>
      )}
    </>
  )
}

export function EditOptions({
  record,
  messageId,
  scope,
  onScope
}: {
  record: SessionRecord
  messageId: string
  scope: Scope
  onScope: (s: Scope) => void
}) {
  const info = useMemo(() => {
    const messages = record.rawContent?.messages
    const target = messages?.find((m) => m.id === messageId)
    const key = target ? memberKey(target) : ''
    return { key, count: key ? messages?.filter((m) => memberKey(m) === key).length : 0 }
  }, [record, messageId])
  if (!info.key) return null
  return (
    <div className="lb-edit">
      <label className="check lb-check">
        <input
          type="checkbox"
          checked={scope !== 'one'}
          onChange={(e) => onScope(e.target.checked ? 'session' : 'one')}
        />
        同步修改其他发言中的称呼
      </label>
      {scope !== 'one' && (
        <>
          <div className="lb-row">
            <label className="check lb-check">
              <input type="radio" checked={scope === 'session'} onChange={() => onScope('session')} />
              当前场次 · {info.count} 条匹配
            </label>
            {info.key.startsWith('qq:') && (
              <label className="check lb-check">
                <input type="radio" checked={scope === 'module'} onChange={() => onScope('module')} />
                整个模组
              </label>
            )}
          </div>
          <small>
            {info.key.startsWith('qq:')
              ? '仅同步同一账号的称呼，正文只修改当前一条。'
              : '没有可靠账号。请先在本场团员中确认同名发言均来自同一人。'}
          </small>
        </>
      )}
    </div>
  )
}

import { organizedNames } from './logbook-manual'

function analyze(text: string, format: ManualFormat, names?: string[]) {
  try {
    return parseManual(text, format, names)
  } catch (e) {
    return { log: undefined, format: 'plain' as const, empty: 0, multiline: 0, warnings: [friendly(e)] }
  }
}
type PreviewProps = {
  names?: string[]
  known?: string[]
  onNames?: (names?: string[]) => void
  text: string
  format: ManualFormat
  onFormat: (f: ManualFormat) => void
}
export function ManualPreview({ text, format, onFormat, names, onNames, known }: PreviewProps) {
  const [stable, setStable] = useState(text)
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  useEffect(() => {
    // On first open the current preview is already valid. Only a change in
    // the source text should schedule a new parse and return to page one.
    if (text === stable) return
    const timer = setTimeout(() => {
      setStable(text)
      setPage(0)
    }, 200)
    return () => clearTimeout(timer)
  }, [text, stable])
  const inferred = useMemo(
    () => (format === 'organized' ? organizedNames(stable, known) : undefined),
    [stable, format, known]
  )
  const chosen = names ?? inferred
  const parsed = useMemo(() => analyze(stable, format, chosen), [stable, format, chosen])
  const count = parsed.log?.messages.length ?? 0
  const from = Math.min(page, Math.max(0, Math.ceil(count / 10) - 1))
  const members = useMemo(() => new Set(parsed.log?.messages.map(memberKey).filter(Boolean)).size, [parsed])
  return (
    <section className="lb-preview" aria-label="手动正文预览">
      <div className="lb-row lb-between">
        <div className="lb-format">
          <SelectField
            label="正文格式"
            value={format}
            options={Object.entries(formats).map(([value, label]) => ({ value, label }))}
            onChange={(value) => {
              setPage(0)
              onFormat(value as ManualFormat)
            }}
          />
        </div>
        {count > 0 && (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '收起预览' : '预览正文'}
          </button>
        )}
      </div>
      {text && (
        <div className="lb-summary" role="status">
          {text !== stable ? (
            '正在识别…'
          ) : parsed.log ? (
            <>
              {formats[parsed.format]} · {count} 条发言 · {members} 位团员
              <br />
              {parsed.multiline} 条多段发言 · {parsed.empty} 条空白消息
            </>
          ) : (
            '保留普通文本及原有换行'
          )}
        </div>
      )}
      {format === 'organized' && onNames && (
        <div className="lb-organized">
          <label>
            团员名单
            <textarea
              aria-label="团员名单"
              rows={3}
              value={chosen?.join('\n') ?? ''}
              onChange={(e) => onNames(e.target.value.split(/\r?\n/))}
            />
          </label>
          <small>
            每行一个团员。识别独占一行的名称和「名称：正文」，多段发言保留在同一条中。请核对名单后预览。
          </small>
          {names && (
            <button type="button" onClick={() => onNames(undefined)}>
              重新识别名单
            </button>
          )}
        </div>
      )}
      {parsed.warnings.map((w, i) => (
        <p key={i} className="lb-warn">
          {w}
        </p>
      ))}
      {open && parsed.log && (
        <>
          <div className="lb-compare" key={from}>
            <div className="lb-sample">
              <b>原文</b>
              <pre>{stable}</pre>
            </div>
            <div className="lb-sample">
              <b>整理后</b>
              {parsed.log.messages.slice(from * 10, from * 10 + 10).map((m) => (
                <div className="lb-speech" key={m.id}>
                  <strong>{display(m.displayName)}</strong>
                  <p>{m.text || '（空白消息）'}</p>
                </div>
              ))}
            </div>
          </div>
          {count > 10 && (
            <div className="lb-row lb-between">
              <button type="button" disabled={!from} onClick={() => setPage(from - 1)}>
                上一页
              </button>
              <span>
                {from + 1} / {Math.ceil(count / 10)}
              </span>
              <button type="button" disabled={(from + 1) * 10 >= count} onClick={() => setPage(from + 1)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

interface ToolsProps extends Options {
  module: ModuleRecord
  records: SessionRecord[]
  recordId?: string
  candidates?: string[]
  onAction: (action: LogAction) => Promise<void>
  onClose: () => void
}
type Tab = 'sync' | 'menu' | 'members' | 'rename' | 'parse' | 'settings' | 'deleted' | 'batch'
type Pending = { summary: string; action: LogAction }

function BatchList({ records, request }: { records: SessionRecord[]; request: (p: Pending) => void }) {
  const rows = useMemo(
    () =>
      records
        .filter((r) => r.sourceType === 'manual' && r.manualContent !== undefined)
        .map((r) => {
          if (r.rawContent || isOrganized(r)) return { r, ok: false, summary: '已整理或编辑，保留现有内容' }
          const parsed = analyze(r.manualContent ?? '', 'auto')
          const ok = !!parsed.log && parsed.warnings.length === 0
          return {
            r,
            ok,
            summary: ok
              ? formats[parsed.format] + ' · ' + parsed.log!.messages.length + ' 条发言'
              : '请在该场次单独核对格式'
          }
        }),
    [records]
  )
  const [ids, select] = useState(() => rows.filter((x) => x.ok).map((x) => x.r.id))
  return (
    <>
      <p className="lb-summary">仅处理已勾选的场次，保留原始文本和已有编辑。</p>
      {!rows.length && <p>没有手动正文。</p>}
      {rows.map(({ r, ok, summary }) => (
        <label key={r.id} className="lb-list-row">
          <input
            type="checkbox"
            disabled={!ok}
            checked={ids.includes(r.id)}
            onChange={(e) => select(e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id))}
          />
          <span>
            {r.name}
            <small>{summary}</small>
          </span>
        </label>
      ))}
      <div className="lb-bottom">
        <button
          type="button"
          className="primary"
          disabled={!ids.length}
          onClick={() =>
            request({
              summary: '整理选中的 ' + ids.length + ' 场手动正文？',
              action: { kind: 'parse', ids, format: 'auto' }
            })
          }
        >
          整理选中场次（{ids.length}）
        </button>
      </div>
    </>
  )
}
function Rename({
  member,
  local,
  names,
  request
}: {
  member: Member
  local: boolean
  names: string[]
  request: (p: Pending) => void
}) {
  const [name, setName] = useState(() => (display(member.name) === '未署名' ? '' : member.name))
  const [role, setRole] = useState(member.role || '')
  const weak = !member.account
  const [scope, setScope] = useState<'session' | 'module'>(local ? 'session' : 'module')
  return (
    <div className="lb-form">
      <div className="lb-summary">
        原始昵称 · {display(member.original)}
        {member.account ? '　QQ ' + mask(member.account) : ''}
      </div>
      {weak && <p className="lb-warn">仅有昵称，请先核对是否为同一人。此处修改只影响本场。</p>}
      <label>
        团内称呼
        <input value={name} placeholder="填写团内称呼" onChange={(e) => setName(e.target.value)} />
      </label>
      {names.length > 0 && (
        <SelectField
          label="从模组或角色卡选择"
          value={name}
          placeholder="选择已有名称"
          options={names.map((value) => ({ value, label: value }))}
          onChange={setName}
        />
      )}
      <SelectField
        label="团内身份"
        value={role}
        options={[{ value: '', label: '暂不设置' }, ...roles.map((value) => ({ value, label: value }))]}
        onChange={setRole}
      />
      {local && !weak && (
        <label className="check lb-check">
          <input
            type="checkbox"
            checked={scope === 'module'}
            onChange={(e) => setScope(e.target.checked ? 'module' : 'session')}
          />
          同时应用到整个模组
        </label>
      )}
      <div className="lb-summary">
        {scope === 'module' ? '后续导入同一账号的发言也会使用此称呼。' : '仅在本场生效。'}
        单条发言已单独设置的称呼优先。
      </div>
      <div className="lb-bottom">
        <button
          type="button"
          className="primary"
          disabled={!name.trim() || !member.key || (weak && !local)}
          onClick={() =>
            request({
              summary:
                '将' +
                (scope === 'module' ? '本模组中该账号' : '本场中' + (weak ? '同名' : '该账号')) +
                '的称呼改为「' +
                name.trim() +
                '」？',
              action: { kind: 'rename', key: member.key, name: name.trim(), role, scope }
            })
          }
        >
          保存称呼
        </button>
      </div>
    </div>
  )
}

function RoleSync({
  records,
  source,
  busy,
  cancel,
  save
}: {
  records: SessionRecord[]
  source: SessionRecord
  busy: boolean
  cancel: () => void
  save: (action: SyncRoles) => void
}) {
  const plan = useMemo(() => manualRolePlan(records, source), [records, source])
  const rows = [...plan.choices.values()]
  const [selection, setSelection] = useState(() => new Set(plan.choices.keys()))
  const [includeUnparsed, setIncludeUnparsed] = useState(false)
  const [overwrite, setOverwrite] = useState(false)
  const [remember, setRemember] = useState<boolean>()
  const chosen = rows.filter(({ member }) => selection.has(member.key))
  const conflicts = chosen.flatMap((item) => item.conflicts)
  const affected = new Set(chosen.flatMap((item) => item.empty))
  const unparsed = new Set(chosen.flatMap((item) => item.unparsed))
  if (includeUnparsed) for (const id of unparsed) affected.add(id)
  if (overwrite) for (const { id } of conflicts) affected.add(id)
  const saved = chosen.filter(({ saved }) => saved !== undefined)
  const saveAll = chosen.length > 0 && saved.length === chosen.length
  const needsUpdate =
    remember === true
      ? chosen.some(({ member, saved }) => saved !== member.role)
      : remember === false && saved.length > 0
  const matchesAll = saveAll && saved.every(({ saved, member }) => saved === member.role)
  return (
    <section className="lb-sync">
      <p className="lb-summary">
        只同步本模组手动场次的身份，保留各场称呼和正文。按 QQ 账号匹配，双方都没有账号时按原始昵称匹配。
      </p>
      {rows.length === 0 && <p>暂无可同步的身份。请先在本场编辑团员，设置团内身份。</p>}
      {rows.map(({ member, empty, conflicts, unparsed, same, ambiguous, saved }) => (
        <label className="lb-list-row" key={member.key}>
          <input
            type="checkbox"
            disabled={busy}
            checked={selection.has(member.key)}
            onChange={(e) => {
              const next = new Set(selection)
              if (e.target.checked) next.add(member.key)
              else next.delete(member.key)
              setSelection(next)
            }}
          />
          <span>
            <strong>{display(member.name)}</strong>
            <small>
              {member.account ? 'QQ ' + mask(member.account) : '原昵称 · ' + member.original}
              {empty.length > 0 && ' · 可补齐 ' + empty.length + ' 场'}
              {conflicts.length > 0 && ' · ' + conflicts.length + ' 场身份不同'}
              {unparsed.length > 0 && ' · ' + unparsed.length + ' 场待整理'}
              {same > 0 && ' · ' + same + ' 场已一致'}
              {ambiguous > 0 && ' · 已跳过 ' + ambiguous + ' 场同名冲突'}
              {!empty.length &&
                !conflicts.length &&
                !unparsed.length &&
                !same &&
                !ambiguous &&
                ' · 暂无其他匹配'}
              {saved !== undefined && ' · 后续沿用' + (saved ? ' ' + saved : '有冲突')}
            </small>
          </span>
          <span className="lb-tag">{member.role}</span>
        </label>
      ))}
      {plan.uncertain > 0 && (
        <p className="lb-warn">已跳过本场 {plan.uncertain} 位身份无法唯一匹配的团员。</p>
      )}
      {plan.skipped > 0 && (
        <p className="lb-summary">另有 {plan.skipped} 场未识别到团员，可先整理手动正文。</p>
      )}
      {!!rows.length && (
        <>
          <div className="lb-sync-options">
            {unparsed.size > 0 && (
              <label className="check lb-check">
                <input
                  type="checkbox"
                  checked={includeUnparsed}
                  disabled={busy}
                  onChange={(e) => setIncludeUnparsed(e.target.checked)}
                />
                同时整理并同步可识别的旧 QQ 正文（{unparsed.size} 场）
              </label>
            )}
            {conflicts.length > 0 && (
              <details>
                <summary>查看身份差异（{conflicts.length} 处）</summary>
                {chosen.map(({ member, conflicts }) =>
                  conflicts.map((entry) => (
                    <small key={JSON.stringify([member.key, entry.id])}>
                      {entry.name} · {display(member.name)}
                      {'\u3000'}
                      {entry.role} → {member.role}
                    </small>
                  ))
                )}
              </details>
            )}
            {conflicts.length > 0 && (
              <label className="check lb-check">
                <input
                  type="checkbox"
                  checked={overwrite}
                  disabled={busy}
                  onChange={(e) => setOverwrite(e.target.checked)}
                />
                覆盖已有的不同身份（{conflicts.length} 处）
              </label>
            )}
            <label className="check lb-check">
              <input
                type="checkbox"
                checked={remember ?? matchesAll}
                disabled={busy}
                ref={(el) => {
                  if (el) el.indeterminate = remember === undefined && !!saved.length && !matchesAll
                }}
                onChange={(e) => setRemember(e.target.checked)}
              />
              后续手动导入也沿用这些身份
            </label>
            {chosen.some(({ member }) => !member.account) && (
              <small>仅有昵称时无法区分同名团员，请取消勾选不确定的人。</small>
            )}
          </div>
          <div className="lb-bottom">
            <span className="lb-summary" role="status">
              {chosen.length} 位已选 · 更新 {affected.size} 场
            </span>
            <button type="button" disabled={busy} onClick={cancel}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !chosen.length || (!affected.size && !needsUpdate)}
              onClick={() =>
                save({
                  kind: 'syncManualRoles',
                  keys: chosen.map(({ member }) => member.key),
                  overwrite: overwrite && !!conflicts.length,
                  remember,
                  includeUnparsed
                })
              }
            >
              {busy ? '同步中…' : '确认同步'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

function RosterList({
  members,
  local,
  choose
}: {
  members: Member[]
  local: boolean
  choose: (m: Member, button: HTMLButtonElement) => void
}) {
  return (
    <>
      {!members.length && <p>暂无可匹配的发言。请先获取正文或整理手动正文。</p>}
      {members.map((member) => (
        <div className="lb-member" key={member.key}>
          <div className="lb-row lb-between">
            <strong>{display(member.name)}</strong>
            {member.role && <span className="lb-tag">{member.role}</span>}
            {display(member.name) === '未署名' && <span className="lb-tag lb-warn">待设置</span>}
          </div>
          <div className="lb-summary">
            {member.account ? 'QQ ' + mask(member.account) : '仅有昵称'} · {member.sessions} 场 ·{' '}
            {member.count} 条发言
          </div>
          <div className="lb-row lb-between">
            <details>
              <summary>查看发言</summary>
              {member.examples.map((t, j) => (
                <p key={j}>{t}</p>
              ))}
            </details>
            {member.key && (member.account || local) ? (
              <button type="button" onClick={(e) => choose(member, e.currentTarget)}>
                编辑
              </button>
            ) : (
              <small>请在本场核对</small>
            )}
          </div>
        </div>
      ))}
    </>
  )
}

export function LogbookTools(props: ToolsProps) {
  const { module, recordId, records, onClose, onAction } = props
  const record = records.find((r) => r.id === recordId)
  const local = !!recordId
  const [tab, setTab] = useState<Tab>(local ? 'menu' : 'members')
  const [selected, choose] = useState<Member>()
  const [pending, request] = useState<Pending>()
  const [format, setFormat] = useState<ManualFormat>('auto')
  const [customNames, setCustomNames] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pane = useRef<HTMLDivElement>(null)
  const rosterPosition = useRef<{ top: number; button: HTMLButtonElement } | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const lock = useRef(false)
  const names = useMemo(
    () =>
      Array.from(
        new Set(
          [...module.kps, ...module.pairs.flatMap((p) => [p.pc, p.pl]), ...(props.candidates ?? [])].filter(
            Boolean
          )
        )
      ),
    [module, props.candidates]
  )
  const organized = useMemo(
    () =>
      format === 'organized'
        ? (customNames ?? organizedNames(record?.manualContent ?? '', names))
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    [customNames, format, record, names]
  )
  const inRoster = tab === 'members' || tab === 'rename' || tab === 'sync'
  const members = useMemo(
    () => (inRoster ? roster(record ? [record] : records) : []),
    [inRoster, records, record]
  )
  const deleted = useMemo(() => (record ? deletedMessages(record) : []), [record])
  const titles = {
    menu: '正文整理',
    members: local ? '本场团员' : '团员名册',
    rename: '编辑团员',
    sync: '同步团员身份',
    parse: '整理手动正文',
    batch: '批量整理手动正文',
    deleted: '已删除的消息',
    settings: '阅读设置'
  }
  const parent =
    tab === 'rename' || tab === 'batch' || tab === 'sync'
      ? 'members'
      : tab !== 'menu' && local
        ? 'menu'
        : undefined
  const back = () => {
    if (busy) return
    if (pending) {
      request(undefined)
      setError('')
    } else if (parent) {
      setTab(parent)
      setError('')
    } else onClose()
  }
  useLayoutEffect(() => {
    const originalFocus = document.activeElement
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const viewport = window.visualViewport
    function resize() {
      if (!viewport || !overlay.current) return
      Object.assign(overlay.current.style, {
        top: viewport.offsetTop + 'px',
        left: viewport.offsetLeft + 'px',
        width: viewport.width + 'px',
        height: viewport.height + 'px'
      })
    }
    resize()
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', resize)
    return () => {
      document.body.style.overflow = before
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', resize)
      if (originalFocus instanceof HTMLElement) originalFocus.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    const position = tab === 'members' ? rosterPosition.current : null
    if (pane.current) pane.current.scrollTop = position?.top ?? 0
    const focus = position?.button.isConnected ? position.button : dialog.current
    focus?.focus({ preventScroll: true })
    if (position) rosterPosition.current = null
  }, [tab, pending])
  async function commit(action = pending?.action) {
    if (!action || lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await onAction(action)
      if (action.kind === 'rename' || action.kind === 'syncManualRoles') {
        request(undefined)
        choose(undefined)
        setTab('members')
      } else onClose()
    } catch (e) {
      setError(friendly(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  function menu(title: string, hint: string, select: () => void, danger = false) {
    return (
      <button
        type="button"
        className={'lb-list-row' + (danger ? ' lb-destructive' : '')}
        onClick={select}
        aria-label={title}
      >
        <span>
          {title}
          <small>{hint}</small>
        </span>
        <span aria-hidden="true">›</span>
      </button>
    )
  }
  return createPortal(
    <div
      className="lb-shade"
      ref={overlay}
      onKeyDownCapture={(e) => {
        // 弹出列表先处理 Esc 和 Tab，不能同时退出团员编辑。
        if ((e.target as HTMLElement).closest('[data-app-dropdown]')) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          back()
        }
        if (e.key === 'Tab') {
          const items = Array.from(
            dialog.current?.querySelectorAll<HTMLElement>(
              'button:not(:disabled),input:not(:disabled),summary'
            ) ?? []
          ).filter((item) => !item.closest('[hidden]'))
          const first = items[0],
            last = items[items.length - 1]
          if (!first || !last) return
          if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
            e.preventDefault()
            last.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first.focus()
          }
        }
      }}
    >
      <div
        className={'lb-dialog' + (tab === 'menu' ? ' lb-menu' : '')}
        role="dialog"
        ref={dialog}
        tabIndex={-1}
        aria-modal="true"
        aria-label={pending ? '确认操作' : titles[tab]}
      >
        <div className="lb-heading">
          {(parent || pending) && (
            <button type="button" aria-label="返回" disabled={busy} onClick={back}>
              ‹
            </button>
          )}
          <div>
            <strong>{pending ? '确认操作' : titles[tab]}</strong>
            <small>{record?.name ?? module.name}</small>
          </div>
          <button type="button" aria-label="关闭" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="lb-body" ref={pane}>
          {error && (
            <p className="lb-error" role="alert">
              {error}
            </p>
          )}
          {/* 编辑和确认时保留名册中已展开的发言，取消确认也保留填写中的称呼和身份。 */}
          {inRoster && (
            <div hidden={tab !== 'members'}>
              {!local &&
                records.some((r) => r.sourceType === 'manual') &&
                menu('批量整理手动正文', '预览可识别的场次', () => setTab('batch'))}
              <div className="lb-row lb-between lb-sync-bar">
                <div className="lb-summary">
                  共 {members.length} 位团员 · {members.filter((m) => display(m.name) === '未署名').length}{' '}
                  位未署名
                </div>
                {record?.sourceType === 'manual' && !!record.rawContent && members.length > 0 && (
                  <button
                    type="button"
                    onClick={(event) => {
                      rosterPosition.current = {
                        top: pane.current?.scrollTop ?? 0,
                        button: event.currentTarget
                      }
                      setTab('sync')
                    }}
                  >
                    同步身份到手动场次
                  </button>
                )}
              </div>
              <RosterList
                members={members}
                local={local}
                choose={(m, button) => {
                  rosterPosition.current = { top: pane.current?.scrollTop ?? 0, button }
                  choose(m)
                  setTab('rename')
                }}
              />
            </div>
          )}
          {tab === 'sync' && record && (
            <RoleSync
              records={records}
              source={record}
              busy={busy}
              cancel={back}
              save={(a) => void commit(a)}
            />
          )}
          {tab === 'rename' && selected && (
            <div hidden={!!pending}>
              <Rename member={selected} local={local} names={names} request={request} />
            </div>
          )}
          {pending ? (
            <>
              <p>{pending.summary}</p>
              <div className="lb-bottom">
                <button type="button" disabled={busy} onClick={back}>
                  取消
                </button>
                <button type="button" className="primary" disabled={busy} onClick={() => void commit()}>
                  {busy ? '保存中…' : '确认应用'}
                </button>
              </div>
            </>
          ) : (
            <>
              {tab === 'menu' && record && (
                <>
                  {menu('本场团员', '查看发言，设置团内称呼与身份', () => setTab('members'))}
                  {record.sourceType === 'manual' &&
                    menu('整理手动正文', '解析 QQ 聊天记录或已整理的团员发言', () => setTab('parse'))}
                  {menu('阅读设置', '调整全局阅读与导出默认选项', () => setTab('settings'))}
                  {menu('已删除的消息', deleted.length + ' 条可恢复', () => setTab('deleted'))}
                  {menu(
                    '恢复原始正文',
                    '撤销这场的本地整理和编辑',
                    () =>
                      request({
                        action: { kind: 'restore' },
                        summary: '恢复本场原始正文？本地称呼、发言编辑和删除操作将被撤销。'
                      }),
                    true
                  )}
                </>
              )}
              {tab === 'settings' && (
                <div className="lb-options">
                  <p className="lb-reading-hint">
                    这里修改全局默认选项。如需只改本模组，请使用正文上方的「排版与阅读」。
                  </p>
                  <ReadingOptions preset={props.preset} onPreset={props.onPreset} all />
                </div>
              )}
              {tab === 'batch' && <BatchList records={records} request={request} />}
              {tab === 'parse' && record && (
                <>
                  <ManualPreview
                    text={record.manualContent ?? ''}
                    format={format}
                    onFormat={setFormat}
                    known={names}
                    names={customNames}
                    onNames={setCustomNames}
                  />
                  {record.rawContent && (
                    <p className="lb-warn">
                      本场已有整理或编辑。重新解析前请核对原文，已有修改不会自动覆盖。
                    </p>
                  )}
                  <div className="lb-bottom">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        const result = analyze(record.manualContent ?? '', format, organized)
                        if (!result.log && format !== 'plain') {
                          setError(result.warnings[0] || '未识别到发言，请检查正文格式。')
                          return
                        }
                        setError('')
                        request({
                          summary: '按「' + formats[result.format] + '」整理本场正文？保留完整原文。',
                          action: { kind: 'parse', ids: [record.id], format, names: organized }
                        })
                      }}
                    >
                      应用整理
                    </button>
                  </div>
                </>
              )}
              {tab === 'deleted' && (
                <>
                  {!deleted.length && <p className="lb-summary">暂无已删除的消息。</p>}
                  {deleted.map((m) => (
                    <div className="lb-member" key={m.id}>
                      <strong>{display(m.displayName)}</strong>
                      <p>{m.text || '（空白消息）'}</p>
                      <button
                        type="button"
                        onClick={() =>
                          request({
                            summary: '恢复此条消息到原来的位置？',
                            action: { kind: 'undelete', id: m.id }
                          })
                        }
                      >
                        恢复此条
                      </button>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
