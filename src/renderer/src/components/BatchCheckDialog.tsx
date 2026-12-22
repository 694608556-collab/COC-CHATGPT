import { RecordCheck } from './RecordCheck'
import { recordHealth } from '../../../shared/record-health'
import { useMemo, useRef, useState } from 'react'
import type { ModuleRecord, SessionRecord } from '../../../shared/types'
import { DialogShell } from './DialogShell'

type Mode = 'module' | 'record'
type State = 'pending' | 'running' | 'done' | 'failed' | 'manual'

/** 本轮检测结果，不把场次原有状态当作本轮已完成。 */
interface ResultRow {
  /** 场次ID。 */
  id: string
  /** 所属模组ID，用于分组。 */
  moduleId: string
  /** 场次显示名称。 */
  name: string
  /** 在线场次的原始链接。 */
  link?: string
  /** 本轮处理状态，manual表示无需联网。 */
  state: State
  /** 成功状态或失败原因。 */
  message: string
}

/** 判断正文是否由用户手动保存。@param record 场次。@returns 是否无需联网检测。 */
function isManual(record: SessionRecord): boolean {
  return record.sourceType === 'manual' || Boolean(record.manualContent)
}

/** 显示检测状态。@param status 场次状态。@returns 中文状态。 */
function statusText(status: SessionRecord['status']): string {
  return { pending: '待检测', valid: '有效', invalid: '失效', fetch_failed: '检测失败', manual: '手动内容' }[
    status
  ]
}

/** 生成本轮初始结果，不计入旧的成功或失败。@param record 所选场次。@returns 初始行。 */
function initialResult(record: SessionRecord): ResultRow {
  return {
    id: record.id,
    moduleId: record.moduleId,
    name: record.name,
    link: record.link,
    state: isManual(record) ? 'manual' : 'pending',
    message: isManual(record) ? '手动内容，无需检测' : ''
  }
}

export function BatchCheckDialog({
  modules,
  records,
  deferred,
  onClose,
  onRefresh
}: {
  deferred?: ReadonlySet<string>
  modules: ModuleRecord[]
  records: SessionRecord[]
  onClose(): void
  onRefresh(): Promise<void>
}): React.JSX.Element {
  const [mode, setMode] = useState<Mode>('module')
  const [moduleIds, setModuleIds] = useState<Set<string>>(new Set())
  const [recordIds, setRecordIds] = useState<Set<string>>(new Set())
  const [running, setRunning] = useState(false)
  const active = useRef<{ id: string; cancelled: boolean } | null>(null)
  const [stopping, setStopping] = useState(false)
  const stop = () => {
    if (!running) return onClose()
    const batch = active.current
    if (!batch || batch.cancelled) return
    batch.cancelled = true
    setStopping(true)
    void window.coc.records
      .cancelProbes(batch.id)
      .catch(() => setRefreshError('已停止领取新场次，正在等待在途检测结束。'))
  }
  const [completed, setCompleted] = useState(false)
  const [results, setResults] = useState<ResultRow[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [refreshError, setRefreshError] = useState('')

  const selectable = useMemo(() => records.filter((record) => record.link || isManual(record)), [records])
  const selected = useMemo(
    () =>
      selectable.filter((record) =>
        mode === 'record' ? recordIds.has(record.id) : moduleIds.has(record.moduleId)
      ),
    [selectable, mode, moduleIds, recordIds]
  )
  const targets = selected.filter((record) => !isManual(record))
  const displayed = results.length ? results : selected.map(initialResult)
  const manualCount = displayed.filter((item) => item.state === 'manual').length
  const succeeded = results.filter((item) => item.state === 'done').length
  const failed = results.filter((item) => item.state === 'failed').length
  const finished = succeeded + failed

  /** 更改选择时开始一个新批次，不保留旧统计。@returns 无返回值。 */
  const resetResults = (): void => {
    setResults([])
    setCompleted(false)
    setRefreshError('')
  }

  /** 执行四路并发检测，手动场次只展示；返回失败状态也计入失败。@returns 全部完成并刷新后的空值。 */
  const runChecks = async (): Promise<void> => {
    if (running || active.current || !selected.length) return
    const batch = { id: crypto.randomUUID(), cancelled: false }
    active.current = batch
    let settled = 0
    setRunning(true)
    setCompleted(false)
    setRefreshError('')
    setResults(selected.map(initialResult))
    let cursor = 0
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (!batch.cancelled && cursor < targets.length) {
        const record = targets[cursor++]
        if (!record) return
        setResults((current) =>
          current.map((item) => (item.id === record.id ? { ...item, state: 'running' } : item))
        )
        try {
          const updated = await window.coc.records.probe(record.id, batch.id)
          settled++
          const valid = updated.status === 'valid'
          setResults((current) =>
            current.map((item) =>
              item.id === record.id
                ? {
                    ...item,
                    state: isManual(updated) ? 'manual' : valid ? 'done' : 'failed',
                    message: isManual(updated)
                      ? '手动内容，无需检测'
                      : updated.lastError || statusText(updated.status)
                  }
                : item
            )
          )
        } catch (error) {
          if (batch.cancelled && error instanceof Error && error.message.includes('取消')) {
            setResults((current) =>
              current.map((item) =>
                item.id === record.id ? { ...item, state: 'pending', message: '已取消，未保存' } : item
              )
            )
            return
          }
          settled++
          setResults((current) =>
            current.map((item) =>
              item.id === record.id
                ? { ...item, state: 'failed', message: error instanceof Error ? error.message : '检测失败' }
                : item
            )
          )
        }
      }
    })
    await Promise.all(workers)
    if (batch.cancelled) {
      setResults((current) =>
        current.map((item) =>
          item.state === 'pending' && !item.message ? { ...item, message: '未处理' } : item
        )
      )
      setRefreshError(
        '已停止检测，已完成 ' +
          settled +
          ' 场，未处理 ' +
          (targets.length - settled) +
          ' 场。已完成的结果保留。'
      )
    }
    try {
      await onRefresh()
    } catch {
      setRefreshError('检测已完成，列表刷新失败；关闭后可重新打开查看。')
    } finally {
      active.current = null
      setStopping(false)
      setRunning(false)
      setCompleted(!batch.cancelled)
    }
  }

  const saved = useMemo(
    () => new Set(records.filter((r) => recordHealth(r, deferred).saved).map((r) => r.id)),
    [records, deferred]
  )

  const [supplementId, setSupplementId] = useState<string>()
  if (supplementId) {
    return (
      <RecordCheck
        records={records}
        moduleId={supplementId}
        name={modules.find((m) => m.id === supplementId)?.name ?? '当前模组'}
        deferred={deferred}
        onClose={() => setSupplementId(undefined)}
        onRun={async (ids, progress, control) => {
          const batchId = crypto.randomUUID()
          const stopRequests = () => {
            void window.coc.records.cancelProbes(batchId).catch(() => {})
          }
          const signal = control?.signal
          signal?.addEventListener('abort', stopRequests, { once: true })
          try {
            const previous = new Map(records.filter((r) => r.moduleId === supplementId).map((r) => [r.id, r]))
            let cursor = 0
            await Promise.all(
              Array.from({ length: Math.min(4, ids.length) }, async () => {
                while (!signal?.aborted && cursor < ids.length) {
                  const id = ids[cursor++]!
                  const original = previous.get(id)
                  if (!original || isManual(original)) throw new Error('场次已变化，请重新检查。')
                  try {
                    progress(await window.coc.records.probe(id, batchId))
                  } catch (error) {
                    if (signal?.aborted && error instanceof Error && error.message.includes('取消')) return
                    progress({ ...original, status: 'fetch_failed' })
                  }
                }
              })
            )
            await onRefresh()
            if (signal?.aborted) throw new DOMException('检测已取消', 'AbortError')
          } finally {
            signal?.removeEventListener('abort', stopRequests)
          }
        }}
      />
    )
  }
  return (
    <DialogShell
      title="批量检测"
      onClose={() => {
        if (!running) onClose()
      }}
      wide
    >
      <div className="dialog-body">
        <div className="dialog-tabs">
          <button
            disabled={running}
            className={mode === 'module' ? 'active' : ''}
            onClick={() => {
              resetResults()
              setMode('module')
            }}
          >
            按模组合集检测
          </button>
          <button
            disabled={running}
            className={mode === 'record' ? 'active' : ''}
            onClick={() => {
              resetResults()
              setMode('record')
            }}
          >
            单链接检测
          </button>
        </div>
        <div className="check-selector">
          {mode === 'module'
            ? modules.map((module) => {
                const group = selectable.filter((record) => record.moduleId === module.id)
                const manual = group.filter(isManual).length
                return (
                  <label key={module.id}>
                    <input
                      type="checkbox"
                      checked={moduleIds.has(module.id)}
                      disabled={running || !group.length}
                      onChange={(event) => {
                        resetResults()
                        setModuleIds((current) => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(module.id)
                          else next.delete(module.id)
                          return next
                        })
                      }}
                    />
                    <span>{module.name}</span>
                    <small>
                      {group.length - manual} 条链接 · {manual} 场手动内容
                    </small>
                  </label>
                )
              })
            : selectable.map((record) => (
                <label key={record.id}>
                  <input
                    type="checkbox"
                    checked={recordIds.has(record.id)}
                    disabled={running}
                    onChange={(event) => {
                      resetResults()
                      setRecordIds((current) => {
                        const next = new Set(current)
                        if (event.target.checked) next.add(record.id)
                        else next.delete(record.id)
                        return next
                      })
                    }}
                  />
                  <span>
                    {modules.find((module) => module.id === record.moduleId)?.name} · {record.name}
                  </span>
                  <small>{recordHealth(record, deferred).label}</small>
                </label>
              ))}
        </div>
        {displayed.length > 0 && (
          <div className="check-results check-grouped-results">
            {modules.map((module) => {
              const rows = displayed.filter((item) => item.moduleId === module.id)
              if (!rows.length) return null
              const open = expanded.has(module.id)
              return (
                <section className="check-module" key={module.id}>
                  <button
                    className="check-module-toggle"
                    aria-label={`${open ? '折叠' : '展开'}${module.name}`}
                    aria-expanded={open}
                    onClick={() =>
                      setExpanded((current) => {
                        const next = new Set(current)
                        if (open) next.delete(module.id)
                        else next.add(module.id)
                        return next
                      })
                    }
                  >
                    <span aria-hidden="true" className="check-fold-icon">
                      {open ? '▾' : '▸'}
                    </span>
                    <strong>{module.name}</strong>
                    <small>{rows.length} 场</small>
                  </button>
                  {open && (
                    <section className="check-module-records">
                      {mode === 'module' && !running && (
                        <button
                          type="button"
                          className="secondary batch-supplement"
                          onClick={() => setSupplementId(module.id)}
                        >
                          补存缺失正文
                        </button>
                      )}
                      {rows.map((item) => (
                        <div key={item.id} className="check-result-row" data-state={item.state}>
                          <strong title={item.name}>
                            {item.name}
                            <small className="check-local">
                              {saved.has(item.id) ? ' · 本机可读' : ' · 本机未保存'}
                            </small>
                          </strong>
                          <span>{item.state === 'running' ? '检测中' : item.message || '等待检测'}</span>
                        </div>
                      ))}
                    </section>
                  )}
                </section>
              )
            })}
          </div>
        )}
        {refreshError && <p className="warning-text">{refreshError}</p>}
      </div>
      <footer className="modal-actions">
        <span className="dialog-count check-progress" role="status" aria-live="polite">
          共 {selected.length} 场 · 链接 {targets.length} 条 · 成功 {succeeded} · 失败 {failed} · 手动保存内容{' '}
          {manualCount} 场{running ? ` · 已检测 ${finished}/${targets.length}` : ''}
        </span>
        <button className="secondary" disabled={stopping} onClick={stop}>
          {stopping ? '正在停止' : running ? '取消检测' : '取消'}
        </button>
        <button
          className="primary"
          disabled={running || (!completed && !selected.length)}
          onClick={() => (completed ? onClose() : void runChecks())}
        >
          {completed ? '检测完毕' : running ? '检测中' : '开始检测'}
        </button>
      </footer>
    </DialogShell>
  )
}
