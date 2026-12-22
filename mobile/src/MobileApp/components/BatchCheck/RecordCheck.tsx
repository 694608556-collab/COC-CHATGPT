import { useMemo, useRef, useState } from 'react'
import { recordGaps, recordHealth } from '../../../../../src/shared/record-health'
import type { SessionRecord } from '../../../../../src/shared/types'
import './record-check.css'

type Review = '' | '确认缺失' | '无需记录' | '已补录'
const key = (row: SessionRecord) =>
  'coc.record-review.120:' + encodeURIComponent(row.moduleId) + ':' + encodeURIComponent(row.id)
const choices: Review[] = ['确认缺失', '无需记录', '已补录']

function getReview(row: SessionRecord, saved: boolean): Review {
  try {
    const value = localStorage.getItem(key(row)) as Review
    if (choices.includes(value) && (value === '无需记录' || (value === '已补录') === saved)) return value
  } catch {
    // A private browser may disallow device preferences. Reading and fetching must remain available.
  }
  return ''
}

/** The overview reads only the latest committed snapshot. In-flight HTTP successes are progress, not saves. */
export function RecordCheck({
  records,
  moduleId,
  name,
  deferred,
  onClose,
  onRun
}: {
  records: SessionRecord[]
  moduleId: string
  name: string
  deferred?: ReadonlySet<string>
  onClose(): void
  onRun(
    ids: string[],
    progress: (record: SessionRecord) => void,
    control?: { signal?: AbortSignal; onCommitting?: () => void }
  ): Promise<void>
}) {
  const [revision, updateReviews] = useState(0)
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [menu, setMenu] = useState('')
  const [progress, setProgress] = useState('')
  const [notice, setNotice] = useState('')
  const lock = useRef(false)
  const active = useRef<AbortController | null>(null)
  const [stopping, setStopping] = useState('')
  function stop() {
    if (!lock.current) return onClose()
    if (!active.current || stopping) return
    active.current.abort()
    setStopping('正在停止')
  }
  const group = useMemo(() => records.filter((r) => r.moduleId === moduleId), [records, moduleId])
  const gaps = useMemo(() => recordGaps(group), [group])
  const rows = useMemo(
    () =>
      group.map((row) => {
        const health = recordHealth(row, deferred)
        return { row, ...health, review: getReview(row, health.saved) }
      }),
    [group, deferred, revision]
  )
  const saved = rows.filter((r) => r.saved).length
  const missing = rows.filter((r) => !r.saved && !r.manual && r.row.link && !r.review)
  const unresolved = rows.filter((r) => r.issue && !r.review)
  const available = rows.filter((r) => !r.manual && r.row.link && r.review !== '无需记录')
  const heading = name + ' · 共 ' + rows.length + ' 场 · 本机已保存 ' + saved + ' 场'
  const summary = [
    '手动 ' + rows.filter((r) => r.saved && r.manual).length + ' 场',
    '待补存 ' + missing.length + ' 场',
    '待核对 ' + unresolved.length + ' 场'
  ].join(' · ')
  const gapHint = gaps.length ? '编号不连续，请核对第 ' + gaps.join('、') + ' 场。' : ''
  function mark(row: SessionRecord, value: Review) {
    try {
      if (value) localStorage.setItem(key(row), value)
      else localStorage.removeItem(key(row))
      updateReviews((v) => v + 1)
      setMenu('')
      setNotice('已更新本机标记，正文未改动。')
    } catch {
      setNotice('本机标记未保存，请检查可用空间。')
    }
  }
  async function check(ids: string[]) {
    if (!ids.length || lock.current) return
    lock.current = true
    const controller = new AbortController()
    active.current = controller
    setStopping('')
    setMenu('')
    setNotice('')
    let done = 0
    let failed = 0
    setProgress('正在检测 0/' + ids.length)
    try {
      await onRun(
        ids,
        (record) => {
          if (record.status !== 'valid') failed++
          setProgress('正在检测 ' + ++done + '/' + ids.length)
        },
        { signal: controller.signal, onCommitting: () => setStopping('正在保存') }
      )
      setNotice('检测完成 · 成功 ' + (done - failed) + ' 场 · 未成功 ' + failed + ' 场')
    } catch (error) {
      if (controller.signal.aborted && error instanceof DOMException && error.name === 'AbortError')
        setNotice('已取消，已检测 ' + done + ' 场，未处理 ' + (ids.length - done) + ' 场。本批未保存。')
      else setNotice(error instanceof Error ? error.message : '保存失败，请重新检查。')
    } finally {
      lock.current = false
      active.current = null
      setStopping('')
      setProgress('')
    }
  }
  async function copySummary() {
    try {
      const lines = rows.map(
        ({ row, label, review }) => row.name + ' · ' + label + (review ? ' · ' + review : '')
      )
      const clean = [heading, summary, gapHint, ...lines]
        .filter(Boolean)
        .join('\n')
        .replace(/https?:\/\/[^\s]+/gi, '[链接已省略]')
      await navigator.clipboard.writeText(clean)
      setNotice('已复制场次和状态，不含正文与链接。')
    } catch {
      setNotice('无法复制，请检查剪贴板权限。')
    }
  }
  const content = (
    <>
      <div className="dialog-body record-check">
        <div className="review-summary">
          <strong>{heading}</strong>
          <small>{summary}</small>
          {!!gapHint && <small className="review-hint">{gapHint}</small>}
        </div>
        <div className="review-options">
          <button className="secondary" disabled={!!progress} onClick={() => void copySummary()}>
            复制报告
          </button>
          <button className="secondary" aria-pressed={issuesOnly} onClick={() => setIssuesOnly(!issuesOnly)}>
            {issuesOnly ? '显示全部' : '仅看待核对'}
          </button>
        </div>
        <section className="review-rows">
          {issuesOnly && !unresolved.length && <p>没有待核对的场次。</p>}
          {(issuesOnly ? unresolved : rows).map(({ row, issue, label, saved, review }) => (
            <div className="review-row" key={row.id}>
              <div className="review-head">
                <div>
                  <strong>{row.name}</strong>
                  <small className={issue && !review ? 'review-hint' : ''}>{label}</small>
                  {issue && row.lastError && <small>{row.lastError}</small>}
                </div>
                <button
                  className="secondary"
                  disabled={!!progress}
                  aria-expanded={menu === row.id}
                  aria-label={'标记' + row.name}
                  onClick={() => setMenu(menu === row.id ? '' : row.id)}
                >
                  {review || '标记'}
                </button>
              </div>
              {menu === row.id && (
                <div className="review-mark">
                  {choices
                    .filter((c) => c === '无需记录' || (c === '已补录') === saved)
                    .map((choice) => (
                      <button
                        key={choice}
                        className="secondary"
                        disabled={!!progress}
                        onClick={() => mark(row, choice)}
                      >
                        {choice}
                      </button>
                    ))}
                  {!!review && (
                    <button className="secondary" onClick={() => mark(row, '')}>
                      清除标记
                    </button>
                  )}
                  <small>标记只在本机生效，补存时跳过已确认项。</small>
                </div>
              )}
            </div>
          ))}
        </section>
      </div>
      <footer className="modal-actions review-actions">
        {(notice || progress) && <span role="status">{progress || notice}</span>}
        <button className="secondary" disabled={!!stopping} onClick={stop}>
          {stopping || (progress ? '取消检测' : '返回')}
        </button>
        <button
          className="secondary"
          disabled={!!progress || !available.length}
          onClick={() => void check(available.map((r) => r.row.id))}
        >
          重新检测
        </button>
        <button
          className="primary"
          disabled={!!progress || !missing.length}
          onClick={() => void check(missing.map((r) => r.row.id))}
        >
          {missing.length ? '补存正文 (' + missing.length + ')' : '无需补存'}
        </button>
      </footer>
    </>
  )
  return (
    <div className="modal-backdrop batch-backdrop">
      <section className="panel batch-check" role="dialog" aria-modal="true" aria-label="补存缺失正文">
        <h2>补存缺失正文</h2>
        {content}
      </section>
    </div>
  )
}
