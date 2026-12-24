import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, HTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { applyLogFilters, plainMessages } from './log-filter'
import { ReadingOptions } from './LogbookTools'
import { SelectField } from './SelectField'
import {
  visibleCategories,
  visibleMark,
  journalId,
  listMarks,
  saveMark,
  removeMark,
  type Mark
} from './journal'
import { readingPreset } from './reading-preset'
import { markFocus, markLocator } from './mark-location'
import {
  DEFAULT_STYLE,
  expandedPreset,
  readModulePreset,
  readProgress,
  readStyle,
  readingProfile,
  safeExcerpt,
  saveModulePreset,
  saveProgress,
  saveStyle,
  type ReaderStyle
} from './reading-state'
import type { FilterPreset, SessionRecord } from './types'
import { shareRows } from './share-rows'
import './reader-companion.css'
import './compact-controls.css'

type Sheet = '排版与阅读' | '本场标记' | '发言操作' | '标记发言' | '分享片段' | '目录'
type Reader = ReturnType<typeof useReader>
type WindowFocus = { id: string; highlight?: boolean }

function visible(record: SessionRecord, filter: FilterPreset) {
  return record.rawContent
    ? applyLogFilters(record.rawContent, filter)
    : plainMessages(record.manualContent ?? '', filter)
}

/** 记录窗口复用原有正文/分组/编辑标识，不在滚动时重建庞大的发言数组。 */
export function useReader(
  record: SessionRecord,
  global: FilterPreset,
  initialQuery?: string,
  focusMessageId?: string
) {
  const [style, setStyle] = useState(readStyle)
  const [overrides, setOverrides] = useState(() => readModulePreset(record.moduleId))
  const [temporary, setTemporary] = useState<FilterPreset>()
  const edited = useRef<Partial<FilterPreset>>({})
  function changeFilters(patch: Partial<FilterPreset>) {
    setComplete(false)
    const next = readingPreset(active, patch)
    const touched = { ...patch }
    if (patch.hideImages !== undefined || patch.hideStickers !== undefined) {
      touched.hideStickers = touched.hideImages = next.hideImages
    }
    edited.current = { ...edited.current, ...touched }
    setTemporary(next)
  }
  const base = useMemo(() => (overrides ? readingPreset(global, overrides) : global), [global, overrides])
  // 模组搜索使用全局预设，其入口不能套用另一套筛选后的下标。
  const active = temporary ?? (initialQuery ? global : base)
  const [complete, setComplete] = useState(false)
  const [immersed, setImmersed] = useState(false)
  const [sheet, setSheet] = useState<Sheet>()
  const [chosen, setChosen] = useState('')
  const [editing, setEditing] = useState<Mark>()
  const [saved, setMarks] = useState<Mark[]>([])
  const locator = useMemo(() => saved.length ? markLocator(record) : undefined, [record, !!saved.length])
  const marks = useMemo(() => locator
    ? saved.filter(m => m.moduleId === record.moduleId && m.recordId === record.id).map(locator.resolve)
    : [], [locator, saved, record])
  const [alert, setAlert] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [resume] = useState(() => readProgress(record.id))
  const [location, setLocation] = useState<WindowFocus | undefined>(() => {
    if (focusMessageId && !focusMessageId.startsWith(markFocus))
      return { id: focusMessageId, highlight: true }
  })
  const previousFocus = useRef(focusMessageId?.startsWith(markFocus) ? undefined : focusMessageId)
  useEffect(() => {
    if (focusMessageId && previousFocus.current !== focusMessageId) {
      if (focusMessageId.startsWith(markFocus)) {
        if (!loaded || (!record.rawContent && record.manualContent === undefined)) return
        const target = marks.find(m => m.id === focusMessageId.slice(markFocus.length))
        if (target?.messageId) setLocation({ id: target.messageId, highlight: true })
        else setAlert('原句待定位。请在本场标记中查看原引文，长按或右键发言可手动重连。')
      } else setLocation({ id: focusMessageId, highlight: true })
    }
    previousFocus.current = focusMessageId
  }, [focusMessageId, loaded, marks, record])
  const filters = useMemo(() => (complete ? expandedPreset(active) : active), [complete, active])
  const messages = useMemo(() => visible(record, filters), [record, filters])
  const indicators = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of marks) if (m.messageId && !map.has(m.messageId)) map.set(m.messageId, m.kind)
    return map
  }, [marks])
  const pending = useRef<number | undefined>(undefined)
  const origin = useRef({ x: 0, y: 0 })
  const wrap = useRef<HTMLDivElement>(null)
  function cancel() {
    clearTimeout(pending.current)
    pending.current = undefined
  }
  useEffect(() => {
    let alive = true
    setLoaded(false)
    listMarks(record.id).then(
      (values) => {
        if (alive) {
          setMarks((old) => !old.length && !values.length ? old : values.map(visibleMark))
          setLoaded(true)
        }
      },
      () => {
        if (alive) setAlert('本场标记暂时无法读取，请重新打开场次。')
      }
    )
    return () => {
      alive = false
      cancel()
    }
  }, [record.id])
  useLayoutEffect(() => {
    if (!immersed) return
    document.documentElement.classList.add('rc-focused')
    return () => document.documentElement.classList.remove('rc-focused')
  }, [immersed])
  function open(id: string) {
    cancel()
    setChosen(id)
    setSheet('发言操作')
  }
  const attributes = useCallback((id: string): HTMLAttributes<HTMLElement> & { 'data-marker'?: string } => {
    return {
      'data-marker': indicators.get(id),
      onContextMenu: (event) => {
        event.preventDefault()
        open(id)
      },
      onPointerDown: (event) => {
        if (event.pointerType === 'mouse') return
        cancel()
        if (!event.isPrimary) return
        origin.current = { x: event.clientX, y: event.clientY }
        pending.current = window.setTimeout(() => open(id), 520)
      },
      onPointerMove: (event) => {
        if (
          pending.current !== undefined &&
          Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 9
        )
          cancel()
      },
      onPointerCancel: cancel,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onKeyDownCapture: (event) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault()
          open(id)
        }
      }
    }
  }, [indicators])
  function changeStyle(value: Partial<ReaderStyle>) {
    const next = { ...style, ...value }
    setStyle(next)
    try {
      saveStyle(next)
    } catch {
      setAlert('本机无法保存排版，当前更改仅在本次有效。')
    }
  }
  function applyModule(value?: FilterPreset) {
    try {
      const patch = value ? { ...overrides, ...edited.current } : undefined
      saveModulePreset(record.moduleId, patch)
      setOverrides(readModulePreset(record.moduleId))
      edited.current = {}
      setTemporary(initialQuery ? (value ?? global) : undefined)
      setComplete(false)
    } catch {
      setAlert('本模组的偏好保存失败。')
    }
  }
  const css = {
    '--rc-size': style.size / 100 + 'rem',
    '--rc-line': style.line / 100,
    '--rc-pad': style.padding + 'px',
    '--rc-gap': style.gap + 'px',
    '--rc-width': style.width + 'px',
    '--rc-name':
      style.names === '墨色'
        ? 'currentColor'
        : style.names === '茶色'
          ? 'var(--rc-brown)'
          : 'var(--rc-accent)'
  } as CSSProperties
  const content = { ref: wrap, style: css, 'data-layout': style.layout, 'data-paper': style.paper }
  function go(id: string) {
    setSheet(undefined)
    setLocation({ id, highlight: true })
  }
  function mark(id: string, kind: Mark['kind'], existing?: Mark) {
    setChosen(id)
    const now = new Date().toISOString()
    setEditing(
      existing ?? {
        id: '',
        recordId: record.id,
        moduleId: record.moduleId,
        messageId: id,
        kind,
        text: '',
        quote: messages.find((x) => x.id === id)?.text ?? '',
        createdAt: now,
        updatedAt: now
      }
    )
    setSheet('标记发言')
  }
  return {
    record,
    style,
    changeStyle,
    overrides,
    temporary,
    changeFilters,
    applyModule,
    active,
    complete,
    setComplete,
    immersed,
    setImmersed,
    sheet,
    setSheet,
    chosen,
    editing,
    setEditing,
    marks,
    setMarks,
    bind: (mark: Mark, id: string) => (locator ?? markLocator(record)).bind(mark, id),
    alert,
    setAlert,
    loaded,
    location,
    resume,
    setLocation,
    filters,
    messages,
    attributes,
    content,
    wrap,
    go,
    mark
  }
}

/** 用二分查找确定可见起点。分页、过滤、合并都不改变保存的稳定发言 ID。 */
export function usePagePosition(
  reader: Reader,
  mobile: boolean,
  page: number,
  searching: boolean,
  jump: (index: number, highlight: boolean) => void
) {
  const { record, messages, wrap, complete, location, setLocation, setComplete, setAlert } = reader
  const hasSource = !!record.rawContent || record.manualContent !== undefined
  useLayoutEffect(() => {
    if (!location || !hasSource) return
    const index = messages.findIndex((m) => m.id === location.id)
    if (index >= 0) jump(index, !!location.highlight)
    else if (location.highlight && !complete) {
      setAlert('原句被阅读设置隐藏，已临时展开原文。')
      setComplete(true)
      return
    } else if (location.highlight) setAlert('这条发言已经移除或发生变化，可在本场标记中查看原摘录。')
    setLocation(undefined)
  }, [location, hasSource, messages, complete])
  const warned = useRef(false)
  useLayoutEffect(() => {
    const box = wrap.current
    if (searching || complete || !box || !messages.length || location) return
    const target = mobile ? window : box
    const nodes = box.querySelectorAll<HTMLElement>('[data-message-index]')
    let timer: number | undefined
    let moved = false
    let seenBody = false
    function store() {
      clearTimeout(timer)
      if (!moved || !box || !box.isConnected || !nodes.length) return
      moved = false
      const start = mobile
        ? (document.querySelector('.app-header')?.getBoundingClientRect().bottom ?? 0)
        : box.getBoundingClientRect().top
      // 上滑回工具栏、点击「返回场次」时不把上一条读到的位置覆盖为页首。
      if (mobile && box.getBoundingClientRect().top > start + 2) {
        if (page === 0 || seenBody) return
      } else seenBody = true
      let lo = 0,
        hi = nodes.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (nodes[mid]!.getBoundingClientRect().bottom > start + 2) hi = mid
        else lo = mid + 1
      }
      const index = Number(nodes[lo]?.dataset.messageIndex)
      const message = messages[index]
      if (!message) return
      try {
        saveProgress(record.id, message.id, index, messages.length)
      } catch {
        if (!warned.current) {
          warned.current = true
          setAlert('此设备无法保存阅读进度。')
        }
      }
    }
    function track() {
      moved = true
      clearTimeout(timer)
      timer = window.setTimeout(store, 140)
    }
    if (mobile && page > 0) track()
    target.addEventListener('scroll', track, { passive: true })
    document.addEventListener('visibilitychange', store)
    window.addEventListener('pagehide', store)
    return () => {
      store()
      target.removeEventListener('scroll', track)
      document.removeEventListener('visibilitychange', store)
      window.removeEventListener('pagehide', store)
    }
  }, [wrap, mobile, record.id, page, messages, searching, complete, location])
}

export function ReaderToolbar({ reader: r, onScope }: { reader: Reader; onScope: () => void }) {
  return (
    <>
      <div className="rc-bar">
        {r.resume && r.resume.index > 0 && (
          <button type="button" onClick={() => r.go(r.resume!.id)}>
            继续阅读 · 第 {r.resume.index + 1} 条
          </button>
        )}
        <button type="button" aria-label="排版与阅读" onClick={() => r.setSheet('排版与阅读')}>
          Aa · {r.style.layout}
        </button>
        <button type="button" onClick={() => r.setSheet('本场标记')}>
          本场标记{r.marks.length ? ' ' + r.marks.length : ''}
        </button>
        <button type="button" onClick={() => r.setImmersed(true)}>
          沉浸
        </button>
        <button
          type="button"
          aria-pressed={r.complete}
          title="临时显示被过滤的内容，保留账号隐私设置"
          onClick={() => {
            r.setComplete(!r.complete)
            onScope()
          }}
        >
          含隐藏内容
        </button>
        {r.complete && <small>临时展开过滤内容</small>}
      </div>
      {r.alert && (
        <button type="button" className="rc-warning" role="alert" onClick={() => r.setAlert('')}>
          {r.alert} ×
        </button>
      )}
      {r.immersed && (
        <>
          <aside className="rc-index" aria-label="本场目录">
            <strong>{r.record.name}</strong>
            <small>{r.messages.length} 条发言</small>
            <button type="button" onClick={() => r.setSheet('排版与阅读')}>
              排版与阅读
            </button>
            {Array.from({ length: Math.ceil(r.messages.length / 100) }, (_, n) => {
              const m = r.messages[n * 100]!
              return (
                <button type="button" key={n} onClick={() => r.go(m.id)}>
                  第 {n * 100 + 1} 至 {Math.min((n + 1) * 100, r.messages.length)} 条
                  <small>{m.text.slice(0, 26)}</small>
                </button>
              )
            })}
            {r.marks.length > 0 && (
              <button type="button" onClick={() => r.setSheet('本场标记')}>
                本场标记 {r.marks.length}
              </button>
            )}
          </aside>
          <div className="rc-exit">
            <button type="button" onClick={() => r.setSheet('目录')}>
              目录
            </button>
            <button type="button" onClick={() => r.setImmersed(false)}>
              退出沉浸
            </button>
          </div>
        </>
      )}
    </>
  )
}

function Appearance({ reader: r }: { reader: Reader }) {
  const sliders = [
    ['size', '字号', 85, 145, 5],
    ['line', '行距', 120, 240, 5],
    ['gap', '段距', 0, 28, 2],
    ['padding', '留白', 0, 48, 2],
    ['width', '宽度', 360, 980, 10]
  ] as const
  function patch(newValues: Partial<FilterPreset>) {
    r.changeFilters(newValues)
  }
  return (
    <>
      <div className="rc-appearance">
        <div className="rc-row" role="group" aria-label="正文排版">
          {(['卡片', '紧凑', '小说'] as const).map((layout) => (
            <button
              key={layout}
              aria-pressed={r.style.layout === layout}
              onClick={() => r.changeStyle({ layout })}
            >
              {layout}
            </button>
          ))}
        </div>
        <div className="rc-row" role="group" aria-label="阅读配色">
          {(['跟随应用', '暖纸', '夜读'] as const).map((paper) => (
            <button
              key={paper}
              aria-pressed={r.style.paper === paper}
              onClick={() => r.changeStyle({ paper })}
            >
              {paper}
            </button>
          ))}
        </div>
      </div>
      <details>
        <summary>字号、间距与配色</summary>
        {sliders.map(([key, label, min, max, step]) => (
          <label key={key} className="rc-slider">
            {label}
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={r.style[key]}
              onChange={(e) => r.changeStyle({ [key]: Number(e.target.value) })}
            />
            <small>
              {r.style[key]}
              {key === 'size' || key === 'line' ? '%' : 'px'}
            </small>
          </label>
        ))}
        <div className="rc-row">
          团员名称
          {(['主题色', '墨色', '茶色'] as const).map((names) => (
            <button
              key={names}
              aria-pressed={r.style.names === names}
              onClick={() => r.changeStyle({ names })}
            >
              {names}
            </button>
          ))}
        </div>
        <button onClick={() => r.changeStyle(DEFAULT_STYLE)}>恢复默认排版</button>
      </details>
      <h3>阅读过滤 · {r.temporary ? '本场临时' : r.overrides ? '本模组' : '跟随全局'}</h3>
      <div className="rc-row">
        {(['原始记录', '跑团阅读', '沉浸阅读'] as const).map((name) => (
          <button key={name} onClick={() => patch(readingProfile(r.active, name))}>
            {name}
          </button>
        ))}
      </div>
      <label className="rc-roll-choice">
        <input
          type="checkbox"
          checked={!!r.active.simplifyRolls}
          onChange={(e) => patch({ simplifyRolls: e.target.checked })}
        />
        简化判定描述
      </label>
      <details>
        <summary>自定义过滤</summary>
        <div className="rc-checks">
          <ReadingOptions all omitRolls preset={r.active} onPreset={patch} />
        </div>
      </details>
      <small>排版保存在本机。过滤只改本次阅读，点「本模组沿用」后也用于这个模组的导出。</small>
      <div className="rc-row">
        <button onClick={() => r.applyModule(undefined)}>跟随全局</button>
        <button onClick={() => r.applyModule(r.active)}>本模组沿用</button>
        <button className="rc-accept" onClick={() => r.setSheet(undefined)}>
          完成
        </button>
      </div>
    </>
  )
}

type SaveImage = (title: string, lines: { name?: string; text: string }[]) => Promise<string>

function Share({
  reader: r,
  send,
  busy,
  run
}: {
  reader: Reader
  send: SaveImage
  busy: boolean
  run: (action: () => Promise<void>) => void
}) {
  // 选择窗口只滚动自己的发言列表，关闭时还原 WebKit 软键盘可能推动的阅读位置。
  useLayoutEffect(() => {
    const reader = r.wrap.current
    const top = reader?.scrollTop
    const y = window.scrollY
    return () => {
      if (!reader?.isConnected) return
      if (top !== undefined && reader.scrollTop !== top) reader.scrollTop = top
      if (window.scrollY !== y) window.scrollTo(window.scrollX, y)
    }
  }, [r.wrap])
  const [names, setNames] = useState(true)
  const [title, setTitle] = useState(false)
  const [result, setResult] = useState('')
  const [preview, setPreview] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const start = useMemo(() => r.messages.findIndex(m => m.id === r.chosen), [r.messages, r.chosen])
  const max = r.messages.length - start
  const [source] = useState(() => r.messages)
  const [amount, setAmount] = useState('1')
  const [selected, setSelected] = useState(() => new Set<number>())
  const [excluded, setExcluded] = useState(() => new Set<number>())
  const n = Number(amount)
  const valid = start >= 0 && Number.isInteger(n) && n > 0 && n <= max
  const [first, setFirst] = useState(() => Math.max(0, start - 48))
  const [end, setEnd] = useState(() => Math.min(r.messages.length, start + 49))
  const before = useRef<number | null>(null)
  const rows = useMemo(() => shareRows(r.record, r.messages), [r.record, r.messages])
  const chosen = useMemo(() => {
    const picks = new Set(selected)
    if (valid) for (let i = start; i < start + n; i++) if (!excluded.has(i)) picks.add(i)
    return [...picks].filter(i => rows[i]?.text).sort((a,b) => a-b)
  }, [selected, excluded, valid, n, start, rows])
  const texts = useMemo(() => chosen.map(i => {
    const {name,text} = rows[i]!
    return names && name ? {name,text} : {text}
  }), [chosen, rows, names])
  const picked = useMemo(() => new Set(chosen), [chosen])
  const heading = title ? safeExcerpt(r.record.name) : '精彩片段'
  const initial = useRef(true)
  useLayoutEffect(() => {
    const box = list.current
    if (!box) return
    if (initial.current) {
      const row = box.querySelector<HTMLElement>('[data-share-index="' + start + '"]')
      if (row) box.scrollTop = row.offsetTop - Math.max(0, (box.clientHeight - row.offsetHeight) / 2)
      initial.current = false
    } else if (before.current !== null) {
      box.scrollTop += box.scrollHeight - before.current
      before.current = null
    }
  }, [first, start])
  if (source !== r.messages || start < 0)
    return <p role="alert">发言内容已更新，请关闭面板后重新选择。</p>
  function moreAbove() {
    if (!first || !list.current) return
    before.current = list.current.scrollHeight
    setFirst(Math.max(0, first - 48))
  }
  function moreBelow() {
    setEnd(Math.min(rows.length, end + 48))
  }
  function toggle(i: number) {
    setResult('')
    if (valid && i >= start && i < start + n) {
      const next = new Set(excluded)
      if (picked.has(i)) next.add(i)
      else next.delete(i)
      setExcluded(next)
      if (selected.has(i)) {
        const rest = new Set(selected)
        rest.delete(i)
        setSelected(rest)
      }
    } else {
      const next = new Set(selected)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      setSelected(next)
    }
  }
  return (
    <>
      <div className="rc-share-settings">
        <label>
          从起点连选{' '}
          <input
            aria-label="连续发言数"
            inputMode="numeric"
            type="number"
            min={1}
            max={max}
            disabled={busy}
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value)
              setExcluded(new Set())
              setResult('')
            }}
          /> 条
        </label>
        <label className="check-line">
          <input type="checkbox" disabled={busy} checked={names} onChange={(e) => {setNames(e.target.checked); setResult('')}} />
          团内称呼
        </label>
        <label className="check-line">
          <input type="checkbox" disabled={busy} checked={title} onChange={(e) => {setTitle(e.target.checked); setResult('')}} />
          场次名称
        </label>
      </div>
      <small className="rc-share-tip">
        {!valid ? '请输入 1 至 ' + max + ' 之间的条数。' : r.filters.simplifyRolls
          ? '已简化判定描述。'
          : '当前保留原始掷骰描述，可能含团员或群信息。'}
        {chosen.some(i => r.messages[i]?.reviewRoll)
          ? '部分回执归属不明，已隐藏可能的暗骰信息。'
          : '已隐藏常见链接、长号码和私人备注。'}
      </small>
      <div className="rc-share-list" ref={list} hidden={preview}
        onScroll={e => {
          const box = e.currentTarget
          if (box.scrollTop < 120) moreAbove()
          if (box.scrollHeight - box.scrollTop - box.clientHeight < 120) moreBelow()
        }}>
        {first > 0 && <button onClick={moreAbove}>更早的发言</button>}
        {rows.slice(first,end).map(({name,text}, j) => {
          const i = first + j
          return (
            <label key={i} className="rc-share-row" data-share-index={i} data-picked={picked.has(i)}>
              <input type="checkbox" checked={picked.has(i)} disabled={busy || !text}
                aria-label={'选择第 ' + (i+1) + ' 条发言'} onChange={() => toggle(i)} />
              <span>
                {i === start && <small>起点</small>}
                {names && name && <b>{name}</b>}
                <span>{text || '（无可分享的文字）'}</span>
              </span>
            </label>
          )
        })}
        {end < rows.length && <button onClick={moreBelow}>更多发言</button>}
      </div>
      {preview && <div className="rc-share-preview">
        <strong>{heading}</strong>
        {texts.map(({name,text}, i) => <p key={i}>{name && <b>{name}</b>}{text}</p>)}
      </div>}
      <div className="rc-row rc-share-actions">
        <button disabled={busy} onClick={() => r.setSheet(undefined)}>取消</button>
        <button className="rc-share-count" disabled={!preview && !texts.length} aria-pressed={preview} onClick={() => setPreview(!preview)}>
          {preview ? '返回选择' : '预览已选 ' + texts.length + ' 条'}
        </button>
        <button disabled={!valid || !texts.length || busy} className="rc-accept"
          onClick={() => run(async () => setResult(await send(heading, texts)))}>
          {busy ? '正在生成…' : '保存片段长图'}
        </button>
      </div>
      {result && <p role="status">{result}</p>}
    </>
  )
}
function BookmarkList({ reader: r, marks }: { reader: Reader; marks: Mark[] }) {
  return (
    <>
      {marks.map((m) => (
        <div key={m.id} className="rc-item">
          <button disabled={!m.messageId} onClick={() => r.go(m.messageId)}>
            <b>{m.kind}</b> {m.pending && '原句待定位 · '}{m.text || m.quote || '查看原文'}
          </button>
          <button onClick={() => r.mark(m.messageId, m.kind, m)}>编辑</button>
        </div>
      ))}
    </>
  )
}

export function ReaderSheet({
  reader: r,
  saveImage,
  onEdit
}: {
  reader: Reader
  saveImage: SaveImage
  onEdit: (id: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [relink, setRelink] = useState('')
  const pressedInside = useRef(false)
  const labelControl = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLElement>(null)
  const draft = r.editing
  const open = r.sheet
  const selected = r.messages.find((m) => m.id === r.chosen)
  function close() {
    if (!busy) r.setSheet(undefined)
  }
  useLayoutEffect(() => {
    setError('')
    setDeleting(false)
    setRelink('')
    pressedInside.current = false
    labelControl.current = null
    if (!open) return
    const previous = document.activeElement
    const box = panel.current
    if (box) {
      box.scrollTop = 0
      box.focus({ preventScroll: true })
      const viewport = window.visualViewport
      const place = () => {
        if (!viewport || !box.parentElement) return
        box.parentElement.style.top = viewport.offsetTop + 'px'
        box.parentElement.style.height = viewport.height + 'px'
      }
      place()
      viewport?.addEventListener('resize', place)
      viewport?.addEventListener('scroll', place)
      return () => {
        viewport?.removeEventListener('resize', place)
        viewport?.removeEventListener('scroll', place)
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
      }
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    function key(e: KeyboardEvent) {
      if (document.querySelector('[data-app-dropdown]')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
      if (e.key === 'Tab' && panel.current) {
        const all = panel.current.querySelectorAll<HTMLElement>(
          'button:enabled,input:enabled,summary,textarea:enabled'
        )
        const first = all[0],
          last = all[all.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
          e.preventDefault()
          last?.focus()
        }
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first?.focus()
        }
      }
    }
    window.addEventListener('keydown', key)
    window.addEventListener('logbook-body-cancel', close)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('logbook-body-cancel', close)
    }
  }, [open, busy])
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  function persist(value: Mark, remove = false) {
    void run(async () => {
      const updatedAt = new Date().toISOString()
      const saved = value.id ? value : r.bind(value, value.messageId)
      const mark = { ...saved, id: value.id || journalId(), updatedAt }
      if (remove) await removeMark(mark.id)
      else await saveMark(mark)
      r.setMarks((old) => {
        const rest = old.filter((item) => item.id !== mark.id)
        return remove ? rest : [mark, ...rest]
      })
      close()
    })
  }
  function quick(kind: '书签' | '收藏') {
    if (!selected) return
    const createdAt = new Date().toISOString()
    persist({
      id: '',
      recordId: r.record.id,
      moduleId: r.record.moduleId,
      messageId: selected.id,
      createdAt,
      updatedAt: createdAt,
      text: '',
      quote: selected.text,
      kind
    })
  }
  if (!open) return null
  const attached = r.marks.filter((m) => m.messageId && m.messageId === r.chosen)
  const unresolved = r.marks.filter((m) => m.pending)
  const bookmark = attached.find((m) => m.kind === '书签')
  const sorted = r.marks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return createPortal(
    <div
      className={'rc-shade body-edit-backdrop' + (open === '排版与阅读' ? ' rc-options' : '')}
      onPointerDownCapture={() => {
        labelControl.current = null
        pressedInside.current = true
      }}
      onClickCapture={(e) => {
        // A touch held on a message can synthesize a mouse click over the new sheet
        // after the finger lifts. Only a new press or keyboard action belongs to it.
        // A real tap on a label forwards a second click to that label's control.
        const target = e.target
        const forwarded = labelControl.current === target
        labelControl.current = null
        if (e.detail && !pressedInside.current && !forwarded) {
          e.preventDefault()
          e.stopPropagation()
        } else if (pressedInside.current && target instanceof Element) {
          const control = target.closest('label')?.control
          if (control && control !== target) labelControl.current = control
        }
        pressedInside.current = false
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && open !== '标记发言') close()
      }}
    >
      <section
        className={'rc-sheet' + (open === '分享片段' ? ' rc-share' : open === '标记发言' ? ' rc-mark' : '')}
        style={r.content.style}
        role="dialog"
        aria-modal="true"
        aria-label={open}
        ref={panel}
        tabIndex={-1}
      >
        <header>
          <h2>{open}</h2>
          <button aria-label="关闭面板" disabled={busy} onClick={close}>
            ×
          </button>
        </header>
        {open === '排版与阅读' && <Appearance reader={r} />}
        {open === '本场标记' && (
          <>
            <small>右键或长按发言可添加书签、收藏和线索。编辑书签可写备注，点标记回到原文。</small>
            {!!unresolved.length && <p>原句待定位。长按或右键正确的发言，可手动重连并保留原引文。</p>}
            {!sorted.length && <p>{r.loaded ? '本场还没有标记。' : '暂未读取到标记。'}</p>}
            <BookmarkList reader={r} marks={sorted} />
          </>
        )}
        {open === '目录' && (
          <>
            <button onClick={() => r.setSheet('排版与阅读')}>排版与阅读</button>
            {r.messages.map(
              (m, i) =>
                i % 100 === 0 && (
                  <div className="rc-item" key={i}>
                    <button onClick={() => r.go(m.id)}>
                      第 {i + 1} 条 · {m.text.slice(0, 24)}
                    </button>
                  </div>
                )
            )}
            <BookmarkList reader={r} marks={sorted} />
          </>
        )}
        {open === '发言操作' && selected && (
          <>
            <div className="rc-quote">{selected.text || selected.header}</div>
            <fieldset disabled={busy} className="rc-grid">
              <button
                disabled={!r.loaded}
                onClick={() => (bookmark ? r.mark(r.chosen, '书签', bookmark) : quick('书签'))}
              >
                {bookmark ? '编辑书签' : '添加书签'}
              </button>
              <button
                disabled={!r.loaded || attached.some((m) => m.kind === '收藏')}
                onClick={() => quick('收藏')}
              >
                收藏片段
              </button>
              <button disabled={!r.loaded} onClick={() => r.mark(r.chosen, '线索')}>
                记为线索
              </button>
              <button onClick={() => r.setSheet('分享片段')}>分享片段</button>
              <button
                onClick={() => {
                  close()
                  onEdit(r.chosen)
                }}
              >
                编辑发言
              </button>
              <button
                onClick={() =>
                  void run(async () => {
                    await navigator.clipboard.writeText(selected.text)
                    close()
                  })
                }
              >
                复制正文
              </button>
            </fieldset>
            <BookmarkList reader={r} marks={attached} />
            {!!unresolved.length && (
              <details>
                <summary>手动重连 · {unresolved.length} 条原句待定位</summary>
                {unresolved.map(m => (
                  <div key={m.id} className="rc-item">
                    <div>
                      <b>{m.kind}</b> {m.text}
                      <div className="rc-quote">{m.quote || '（原引文为空）'}</div>
                    </div>
                    <button disabled={busy} onClick={() => {
                      if (relink !== m.id) return setRelink(m.id)
                      const next = r.bind(m, selected.id)
                      if (next.pending) setError('当前发言无法唯一识别，请选择其他发言。')
                      else persist(next)
                    }}>
                      {relink === m.id ? '确认重连到此句' : '重连到此句'}
                    </button>
                  </div>
                ))}
              </details>
            )}
          </>
        )}
        {open === '标记发言' && draft && (
          <>
            <div className="rc-quote">{draft.quote}</div>
            <SelectField
              label="标记类型"
              menuFontSize={r.style.size / 100 + 'rem'}
              value={draft.kind}
              disabled={busy}
              options={visibleCategories.map((kind) => ({ value: kind, label: kind }))}
              onChange={(value) => r.setEditing({ ...draft, kind: value as Mark['kind'] })}
            />
            <textarea
              aria-label="私人备注"
              placeholder="写下想法，默认不随正文导出"
              rows={4}
              disabled={busy}
              value={draft.text}
              onChange={(e) => r.setEditing({ ...draft, text: e.target.value })}
            />
            <div className="rc-row">
              {draft.id && (
                <button disabled={busy} onClick={() => (deleting ? persist(draft, true) : setDeleting(true))}>
                  {deleting ? '确认移除' : '移除标记'}
                </button>
              )}
              <button disabled={busy} onClick={close}>
                取消
              </button>
              <button className="rc-accept" disabled={busy} onClick={() => persist(draft)}>
                保存标记
              </button>
            </div>
          </>
        )}
        {open === '分享片段' && <Share reader={r} busy={busy} send={saveImage} run={run} />}
        {(error || r.alert) && <p role="alert">{error || r.alert}</p>}
      </section>
    </div>,
    document.body
  )
}
