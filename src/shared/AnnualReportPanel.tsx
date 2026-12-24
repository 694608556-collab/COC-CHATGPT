import { useEffect, useMemo, useRef, useState } from 'react'
import { SelectField } from './SelectField'
import { reportForImage, reportScope, reportSessionLabel, type AnnualPreview } from './annual-report'
import {
  createAnnualIndex,
  readPicks,
  savePicks,
  resolvePicks,
  type AnnualIndex,
  type ReportPicks,
  type PickChanges
} from './report-actors'
import {
  reportContent,
  reportDetail,
  reportGrades,
  reportHeading,
  reportPeakLabel,
  reportSummary,
  wordCountLabel,
  wordCountTitle,
  type ReportImage
} from './image-layout'
import { drawReportDivider } from './report-divider'
import { safeExcerpt } from './reading-state'
import type { Library } from './transfer'
import type { SessionRecord } from './types'
import './annual-report.css'

interface Props {
  library: Library
  walk: (input: SessionRecord[], visit: (row: SessionRecord) => void) => Promise<void>
  run: (task: () => Promise<void>) => Promise<void>
  setNotice: (text: string) => void
  image: (title: string, lines: string[], report?: ReportImage) => Promise<string>
}

export function AnnualReportPanel({ library, walk, run, setNotice, image }: Props) {
  const [picked, setPicked] = useState<string[]>()
  const [period, setYear] = useState<string>()
  const [personal, setPersonal] = useState(false)
  const [edits, setEdits] = useState<PickChanges>(new Map())
  const [result, setResult] = useState<AnnualPreview>()
  const { modules, records, characters } = library
  const scope = useMemo(() => reportScope(modules, records, picked), [modules, records, picked])
  const year = period === '' || (period && scope.years.includes(period)) ? period : (scope.years[0] ?? '')
  const target = useMemo(() => ({ scope, year, characters }), [scope, year, characters])
  const [cache, setCache] = useState<{ target: typeof target; index: AnnualIndex; saved: ReportPicks }>()
  const ready = cache?.target === target ? cache.index : undefined
  const actors = useMemo(
    () =>
      cache?.target === target
        ? resolvePicks(cache.index.choices, cache.saved, edits)
        : new Map<string, string[]>(),
    [cache, target, edits]
  )
  const report = ready && result
  const [failed, setFailed] = useState(false)
  const hasPicked = actors.size > 0
  const clear = () => {
    setNotice('')
    setResult(undefined)
    setFailed(false)
  }
  const changeModules = (ids?: string[]) => {
    clear()
    setPicked(ids)
  }
  function choose(mid: string, key: string, checked: boolean) {
    setEdits((current) => new Map(current).set(mid, new Map(current.get(mid)).set(key, checked)))
    clear()
  }
  async function prepare() {
    if (ready) return ready
    setResult(undefined)
    const builder = createAnnualIndex(scope.started, characters, scope.entries, year)
    await walk(builder.entries, builder.add)
    const index = builder.finish()
    const saved = await readPicks(index.choices)
    setCache({ target, index, saved })
    return index
  }
  // Open bodies only on demand. Coalesce quick changes to the year and module checkboxes.
  useEffect(() => {
    if (!personal || ready || !scope.entries.length || failed) return
    const timer = window.setTimeout(
      () =>
        void run(async () => {
          try {
            await prepare()
          } catch (error) {
            setFailed(true)
            throw error
          }
        }),
      130
    )
    return () => window.clearTimeout(timer)
  }, [personal, target, ready, failed])
  function generate() {
    void run(async () => {
      const loaded = await prepare()
      const output = loaded.report(personal ? actors : undefined)
      if (!output.modules.length) {
        setResult(undefined)
        setNotice(
          personal
            ? '本年所选场次没有这些角色的发言或掷骰记录，请核对角色和年份。'
            : '所选范围暂无场次，请选择其他年份或模组。'
        )
        return
      }
      // The user can close or reload immediately after seeing the report.
      // Finish storing the selection before showing a completed preview.
      const remembered = !personal || (await savePicks(loaded.choices, actors))
      setResult(output)
      if (!remembered) setNotice('报告已生成。当前设备无法记住角色选择。')
    })
  }
  return (
    <div className="annual-page">
      <div className="annual-mode" role="group" aria-label="统计范围">
        <span>统计范围</span>
        <button
          type="button"
          aria-pressed={!personal}
          onClick={() => {
            if (personal) {
              clear()
              setPersonal(false)
            }
          }}
        >
          全桌统计
        </button>
        <button
          type="button"
          aria-pressed={personal}
          onClick={() => {
            if (!personal) {
              clear()
              setPersonal(true)
            }
          }}
        >
          个人统计
        </button>
      </div>
      <details className="annual-scope">
        <summary>
          模组范围 ·{' '}
          {picked === undefined
            ? '全部已开团模组'
            : picked.length === 1
              ? scope.started.find((m) => m.id === picked[0])?.name
              : '已选 ' + picked.length + ' 个模组'}
        </summary>
        <div className="jr-bar">
          <button onClick={() => changeModules()}>全部选择</button>
          <button onClick={() => changeModules([])}>清空选择</button>
        </div>
        <div className="annual-modules">
          {scope.started.map((m) => (
            <label key={m.id}>
              <input
                type="checkbox"
                checked={!picked || picked.includes(m.id)}
                onChange={(e) => {
                  const next = new Set(picked ?? scope.started.map((item) => item.id))
                  if (e.target.checked) next.add(m.id)
                  else next.delete(m.id)
                  changeModules(next.size === scope.started.length ? undefined : [...next])
                }}
              />
              {m.name}
            </label>
          ))}
        </div>
      </details>
      {personal && !!scope.entries.length && (
        <div className="annual-actors">
          <p>每个模组可选多个角色，未勾选的模组不统计。</p>
          {!ready &&
            (failed ? (
              <button onClick={() => setFailed(false)}>重新读取角色</button>
            ) : (
              <small role="status">正在从场次中识别角色…</small>
            ))}
          {ready &&
            scope.started.map((m) => {
              const pcs = ready.choices.get(m.id)
              if (!pcs) return null
              return (
                <fieldset className="annual-pcs" key={m.id}>
                  <legend>{m.name}</legend>
                  {pcs.length ? (
                    <div className="annual-options">
                      {pcs.map((pc) => {
                        const checked = !!actors.get(m.id)?.includes(pc.key)
                        return (
                          <label key={pc.key} className={checked ? 'is-selected' : ''}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => choose(m.id, pc.key, e.target.checked)}
                            />
                            <span>{safeExcerpt(pc.name)}</span>
                          </label>
                        )
                      })}
                    </div>
                  ) : (
                    <small>未识别到角色，请核对模组的 PC 名单或整理本场团员。</small>
                  )}
                </fieldset>
              )
            })}
        </div>
      )}
      <div className="jr-picks">
        <SelectField
          label="年份"
          value={year}
          options={[
            { label: '历年合计', value: '' },
            ...scope.years.map((value) => ({ label: value, value }))
          ]}
          onChange={(v) => {
            clear()
            setYear(v)
          }}
        />
        <button
          className="jr-primary"
          disabled={!scope.entries.length || (personal && !hasPicked)}
          onClick={generate}
        >
          生成报告
        </button>
      </div>
      <p>
        {!scope.entries.length
          ? '请先选择已有跑团场次的模组。'
          : personal
            ? '个人场次按所选角色的发言或掷骰记录计算，同一场只计一次。全桌场次为该模组同期总数。成败占比只看能判断结果的 D100。'
            : '统计团员的所有明骰。成败占比只看能判断结果的 D100。'}
      </p>
      {report && (
        <ReportPreview
          report={report}
          onSave={() =>
            void run(async () =>
              setNotice(await image(reportContent(report).title, [], reportForImage(report)))
            )
          }
        />
      )}
    </div>
  )
}

function ModuleName({ name, characters }: { name: string; characters?: string[] }) {
  return (
    <strong className="annual-name">
      {name}
      {characters?.length ? (
        <small>
          {characters.map((pc, j) => (
            <span key={j}>
              {j === 0 ? ' · ' : ''}
              {pc}
              {j < characters.length - 1 ? '、' : ''}
            </span>
          ))}
        </small>
      ) : null}
    </strong>
  )
}

function ReportDivider() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect()
      if (!width || !height) return
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.scale(canvas.width / width, canvas.height / height)
      drawReportDivider(ctx, width, height, 0.4)
    }
    // 标题和次数在窄屏上可能换行，按两排卡片的实际尺寸重新定位星标。
    if (typeof ResizeObserver === 'undefined') {
      draw()
      window.addEventListener('resize', draw)
      return () => window.removeEventListener('resize', draw)
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])
  return <canvas ref={ref} className="annual-divider" aria-hidden="true" />
}

function ReportPreview({ report, onSave }: { report: AnnualPreview; onSave: () => void }) {
  const grades = reportGrades(report)
  const { name, period } = reportHeading(report)
  return (
    <article className="annual-preview" aria-live="polite">
      <h3>
        {name} <span style={{ whiteSpace: 'nowrap' }}>· {period}</span>
      </h3>
      {report.modules.map((m, i) => (
        <div
          key={i}
          className={m.tableSessions === undefined ? 'annual-row' : 'annual-row annual-participation'}
        >
          <ModuleName name={m.name} characters={report.personal ? m.characters : undefined} />
          <span className={m.status === '已结团' ? 'finished' : 'running'}>{m.status}</span>
          <span className="annual-sessions">{reportSessionLabel(m)}</span>
        </div>
      ))}
      <p className="annual-rule">
        本桌规则&emsp;<span>1–5 大成功 · 96–100 大失败</span>
      </p>
      <p className="annual-count">{reportSummary(report)}</p>
      <p className="annual-detail">
        {reportDetail(report)
          .split('，')
          .map((part, i, parts) => (
            <span key={i}>
              {part}
              {i < parts.length - 1 ? '，' : ''}
            </span>
          ))}
      </p>
      <div className="annual-grades">
        <ReportDivider />
        {[0, 2].map((offset) => (
          <div key={offset} className={'annual-pair ' + (offset ? 'annual-score' : 'annual-normal')}>
            {grades.slice(offset, offset + 2).map((grade) => (
              <div className="annual-grade" key={grade.label}>
                <b>
                  {grade.label} <data value={grade.count}>{grade.count} 次</data>
                </b>
                <span>{grade.percent}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      {report.words !== undefined && (
        <section className="annual-words" aria-label={wordCountTitle}>
          <h4>{wordCountTitle}</h4>
          {report.modules.map((m, i) => (
            <div className="annual-word-row" key={i}>
              <ModuleName name={m.name} characters={report.personal ? m.characters : undefined} />
              <span className="annual-word-value">{wordCountLabel(m.words)}</span>
            </div>
          ))}
          <div className="annual-word-total">
            <b>{report.personal ? '个人合计' : '全桌合计'}</b>
            <span className="annual-word-value">{wordCountLabel(report.words)}</span>
          </div>
        </section>
      )}
      {report.peak && (
        <p className="annual-stat-row annual-peak">
          <b>最活跃月份</b>
          <span className="annual-stat-value">{reportPeakLabel(report.peak)}</span>
        </p>
      )}
      {report.person && !report.personal && (
        <p className="annual-stat-row">
          <b>发言最多的人员</b>
          <span className="annual-stat-value">{report.person}</span>
        </p>
      )}
      <button className="jr-primary" onClick={onSave}>
        保存报告长图
      </button>
    </article>
  )
}
