import { useEffect, useRef, useState } from 'react'
import { SelectField } from './SelectField'
import type { SessionRecord, FilterPreset, CharacterData } from './types'
import { readProgress, readModulePreset } from './reading-state'
import { markFocus, markLocator } from './mark-location'
import {
  listMarks,
  listLife,
  removeMark,
  removeLife,
  saveMark,
  saveLife,
  discardExtras,
  pendingExtras,
  type PendingExtras,
  visibleCategories,
  visibleMark,
  journalId,
  summarizeCard,
  diffMessages,
  listHistory,
  type Mark,
  type Milestone,
  type History
} from './journal'
import {
  pickExtras,
  mergeWithExtras,
  resumeExtras,
  exportRoster,
  checkLinks,
  compare,
  readTravel,
  undoPack,
  mergeLibrary,
  revisions,
  type Library,
  type Travel,
  type Change
} from './transfer'
import { playDay, searchRecord, type SearchOptions, type Match } from './insights'
import './journal.css'
import './compact-controls.css'
import { AnnualReportPanel } from './AnnualReportPanel'
import type { ReportImage } from './image-layout'

type Props = {
  suspended?: boolean
  onBusyChange?: (busy: boolean) => void
  library: Library
  filters: FilterPreset
  initialCard?: string
  initialTransfer?: boolean
  load: (ids: string[]) => Promise<SessionRecord[]>
  commit: (pack: Travel, keys: string[], expected: string) => Promise<void>
  share?: () => Promise<string>
  send: (data: string) => Promise<string>
  receive: () => Promise<string | undefined>
  image: (title: string, lines: string[], report?: ReportImage) => Promise<string>
  read: (id: string, messageId?: string) => Promise<void>
  close: () => void
}
const tabs = [
  '前情回顾',
  '全库搜索',
  '线索簿',
  '调查员生涯',
  '跑团日历',
  '年度报告',
  '修改历史',
  '跨端合并'
] as const
type Tab = (typeof tabs)[number]
function fields(values: readonly string[]) {
  return values.map((v) => ({ label: v, value: v }))
}
function today() {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
const initial: SearchOptions = {
  name: '',
  role: '',
  keyword: '',
  start: '',
  end: '',
  only: '',
  manual: false,
  excludeDice: false,
  visible: false
}
function stamp(t: string) {
  return t.slice(0, 16).replace('T', ' ')
}
function entryDate(r: SessionRecord) {
  return playDay(r) || '未填写日期'
}
// A participant can remain in the original roster after the card is detached.
function isLinked(card: CharacterData, mid: string) {
  return card.moduleId === mid || card.moduleIds.includes(mid)
}
export function JournalPanel(p: Props) {
  const { library } = p
  const [canShare, setCanShare] = useState(false)
  const [tab, setTab] = useState<Tab>(
    p.initialTransfer ? '跨端合并' : p.initialCard ? '调查员生涯' : '前情回顾'
  )
  const [mid, setMid] = useState('')
  const [cardId, setCard] = useState(p.initialCard ?? library.characters[0]?.id ?? '')
  const [marks, setMarks] = useState<Mark[]>([]),
    [life, setLife] = useState<Milestone[]>([]),
    [history, setHistory] = useState<History[]>([])
  const [query, setQuery] = useState(initial),
    [results, setResults] = useState<Match[]>()
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('')
  const [limit, setLimit] = useState(50),
    [day, setDay] = useState(''),
    [month, setMonth] = useState(
      () => library.records.map(playDay).sort().pop()?.slice(0, 7) || today().slice(0, 7)
    )
  const [kind, setKind] = useState(''),
    [term, setTerm] = useState('')
  const [draft, setDraft] = useState<Mark>(),
    [memory, setMemory] = useState<Milestone>()
  const [confirm, setConfirm] = useState(''),
    [since, setSince] = useState('')
  const [plan, setPlan] = useState<{
    pack: Travel
    changes: Change[]
    keys: string[]
    expected: string
    before: Library
  }>()
  const lock = useRef(false),
    cancel = useRef(false),
    scroll = useRef<HTMLDivElement>(null)
  const reading = useRef(0)
  const [receipts, setReceipts] = useState<PendingExtras[]>([])
  const names = new Map(library.modules.map((m) => [m.id, m.name]))
  const rows = new Map(library.records.map((r) => [r.id, r]))
  const records = library.records.filter((r) => !mid || r.moduleId === mid)
  const visibleMarks = marks
    .filter((m) => rows.get(m.recordId)?.moduleId === m.moduleId && (!mid || mid === m.moduleId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const card = library.characters.find((c) => c.id === cardId)
  const linkedModules = new Set(library.modules.filter((m) => card && isLinked(card, m.id)).map((m) => m.id))
  const linked = card
    ? library.records
        .filter((r) => linkedModules.has(r.moduleId))
        .sort((a, b) => entryDate(a).localeCompare(entryDate(b)))
    : []
  const dated = records.filter((r) => !!playDay(r)).sort((a, b) => playDay(b).localeCompare(playDay(a)))
  const current = dated[0] ?? records[records.length - 1]
  const last = records
    .map((r) => ({ r, pos: readProgress(r.id) }))
    .filter((v) => v.pos)
    .sort((a, b) => b.pos!.updatedAt - a.pos!.updatedAt)[0]
  const desc = (r: SessionRecord) => [names.get(r.moduleId), r.name].filter(Boolean).join(' · ')
  const refresh = async (loaded?: Library) => {
    const token = ++reading.current
    const [a, b, waiting] = await Promise.all([listMarks(), listLife(), pendingExtras()])
    const grouped = new Map<string, Mark[]>()
    for (const mark of a) {
      if (!mark.messageId && !mark.anchor && !mark.pending && !mark.quote) continue
      const same = grouped.get(mark.recordId)
      if (same) same.push(mark)
      else grouped.set(mark.recordId, [mark])
    }
    const marked = (loaded ?? library).records.filter(r => grouped.has(r.id))
    const located = new Map<string, Mark>()
    // Mobile records may only hold metadata. Read the marked sessions in batches,
    // without caching a second copy of all message bodies in the archive panel.
    for (let i = 0; i < marked.length; i += 12) {
      if (token !== reading.current) return
      const batch = marked.slice(i, i + 12)
      const full = loaded ? batch : await p.load(batch.map(r => r.id))
      for (const row of full) {
        const lookup = markLocator(row)
        for (const mark of grouped.get(row.id) ?? []) located.set(mark.id, lookup.resolve(mark))
      }
    }
    if (token !== reading.current) return
    setMarks(a.map(m => visibleMark(located.get(m.id) ?? m)))
    setLife(b)
    setReceipts(waiting)
  }
  async function run(task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    cancel.current = false
    setBusy(true)
    p.onBusyChange?.(true)
    setNotice('')
    try {
      await task()
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '操作未完成，请重试。')
    } finally {
      lock.current = false
      setBusy(false)
      p.onBusyChange?.(false)
    }
  }
  useEffect(() => {
    if (p.suspended) return
    void refresh().catch(() => setNotice('无法读取本机标记，请检查存储空间。'))
    const back = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[data-app-dropdown]') && !lock.current) {
        e.preventDefault()
        p.close()
      }
    }
    window.addEventListener('keydown', back)
    return () => {
      window.removeEventListener('keydown', back)
      reading.current++
      cancel.current = true
    }
  }, [p.suspended])
  function go(t: Tab) {
    setTab(t)
    setConfirm('')
    setDraft(undefined)
    setMemory(undefined)
    setLimit(50)
    setNotice('')
    scroll.current?.scrollTo(0, 0)
    if (scroll.current?.closest('.mobile-shell')) window.scrollTo(0, 0)
    if (t === '修改历史') void run(async () => setHistory(await listHistory()))
  }
  function read(id: string, msg?: string) {
    void run(() => p.read(id, msg))
  }
  function openMark(mark: Mark) {
    void run(async () => {
      const [current] = await p.load([mark.recordId])
      if (!current || current.moduleId !== mark.moduleId)
        throw new Error('关联的场次已变化，请重新打开档案。')
      const confirmed = mark.messageId || mark.pending || mark.anchor || mark.quote
        ? markLocator(current).resolve(mark)
        : mark
      setMarks(values => values.map(m => m.id === mark.id ? confirmed : m))
      if (confirmed.pending && !mark.pending) {
        setNotice('原句待定位。已保留原引文和备注，可在本场手动重连。')
        return
      }
      await p.read(mark.recordId, confirmed.messageId ? markFocus + mark.id : undefined)
    })
  }
  function more(n: number) {
    return n > limit ? (
      <button onClick={() => setLimit((v) => v + 100)}>显示更多 · 还有 {n - limit} 项</button>
    ) : null
  }
  function source(r: SessionRecord) {
    return (
      <button className="jr-row" key={r.id} onClick={() => read(r.id)}>
        <strong>{desc(r)}</strong>
        <small>{entryDate(r)} ›</small>
      </button>
    )
  }
  function scope() {
    return (
      <SelectField
        disabled={busy}
        label="模组范围"
        value={mid}
        options={[
          { label: '全部模组', value: '' },
          ...library.modules.map((m) => ({ label: m.name, value: m.id }))
        ]}
        onChange={(v) => {
          setMid(v)
          setResults(undefined)
          setLimit(50)
          setPlan(undefined)
          setDay('')
          setCanShare(false)
          setDraft(undefined)
        }}
      />
    )
  }
  async function walk(input: SessionRecord[], visit: (row: SessionRecord) => void) {
    // Let the progress indicator paint and keep controls responsive while
    // scanning even a single batch of very long sessions.
    let start = performance.now()
    for (let i = 0; i < input.length; i += 12) {
      if (cancel.current) throw new Error('已取消。')
      const batch = input.slice(i, i + 12)
      const loaded = await p.load(batch.map((r) => r.id))
      if (loaded.length !== batch.length) throw new Error('场次发生变化，请重新打开档案。')
      for (const row of loaded) {
        if (performance.now() - start > 24) {
          await new Promise((resolve) => setTimeout(resolve, 0))
          start = performance.now()
        }
        if (cancel.current) throw new Error('已取消。')
        visit(row)
      }
    }
  }
  function search(q: SearchOptions) {
    void run(async () => {
      if (!q.keyword.trim() && !q.name.trim() && !q.only && !q.role && !q.start && !q.end && !q.manual)
        throw new Error('请输入关键词或选择筛选条件。')
      if (q.start && q.end && q.start > q.end) throw new Error('开始日期不能晚于结束日期。')
      const hits: Match[] = []
      await walk(records, (r) => {
        for (const m of searchRecord(r, q, { ...p.filters, ...readModulePreset(r.moduleId) })) hits.push(m)
      })
      setLimit(50)
      setResults(hits)
    })
  }
  function markView(m: Mark) {
    const row = rows.get(m.recordId)!
    return (
      <article key={m.id} className="jr-mark">
        <div className="jr-bar">
          <strong>
            {m.kind}
            {m.done ? ' · 已完成' : ''}
          </strong>
          <small>{desc(row)}</small>
        </div>
        {m.text && <p>{m.text}</p>}
        {m.aliases && <small>别称 · {m.aliases}</small>}
        {m.quote && <blockquote>{m.quote}</blockquote>}
        {m.pending && <small>原句待定位。进入本场后，右键或长按正确的发言即可重连。</small>}
        <div className="jr-bar jr-mark-actions">
          <button onClick={() => openMark(m)}>{m.pending ? '手动重连' : '查看原文'}</button>
          <button
            onClick={() => {
              go('线索簿')
              setDraft(m)
            }}
          >
            编辑
          </button>
          {['待办', '线索', '推测'].includes(m.kind) && (
            <button
              onClick={() =>
                void run(async () => {
                  await saveMark({ ...m, done: !m.done, updatedAt: new Date().toISOString() })
                  await refresh()
                })
              }
            >
              {m.done ? '重新打开' : '标为完成'}
            </button>
          )}
        </div>
      </article>
    )
  }
  const filtered = visibleMarks.filter(
    (m) =>
      (!kind || m.kind === kind) &&
      [m.text, m.quote, m.aliases].some((s) => s?.toLowerCase().includes(term.trim().toLowerCase()))
  )
  const monthRows = dated.filter((r) => playDay(r).startsWith(month)),
    days = new Set(monthRows.map(playDay))
  const monthKey = new Date(month + '-01T12:00:00'),
    first = (monthKey.getDay() + 6) % 7
  const amount = new Date(monthKey.getFullYear(), monthKey.getMonth() + 1, 0).getDate()
  const changeMonth = (n: number) => {
    monthKey.setMonth(monthKey.getMonth() + n)
    setMonth(monthKey.getFullYear() + '-' + String(monthKey.getMonth() + 1).padStart(2, '0'))
    setDay('')
  }
  const changeQuery = (patch: Partial<SearchOptions>) => {
    setResults(undefined)
    setQuery({ ...query, ...patch })
  }
  const allRows = async (): Promise<Library> => ({
    ...library,
    records: await p.load(library.records.map((r) => r.id))
  })
  async function prepare() {
    setPlan(undefined)
    const input = await p.receive()
    if (!input) return
    const pack = readTravel(JSON.parse(input))
    const before = await allRows()
    const changes = compare(before, pack)
    setPlan({
      pack,
      before,
      changes,
      expected: revisions(before),
      keys: changes.filter((c) => !c.conflict && !c.blocked).map((c) => c.key)
    })
  }
  async function send() {
    const slice = since ? records.filter((r) => r.updatedAt.slice(0, 10) >= since) : records
    const ids = new Set(slice.map((r) => r.id))
    // 只携带选中模组的资料，其他模组的私人经历不跨界。
    const { modules, characters } = exportRoster(library, mid)
    const cardIds = new Set(characters.map((c) => c.id))
    const pack: Travel = {
      format: 'coc-journal-1',
      exportedAt: new Date().toISOString(),
      modules,
      characters,
      records: await p.load([...ids]),
      marks: visibleMarks.filter((m) => !since || m.updatedAt.slice(0, 10) >= since || ids.has(m.recordId)),
      life: life.filter(
        (m) =>
          cardIds.has(m.characterId) && (!mid || (!!m.recordId && rows.get(m.recordId)?.moduleId === mid))
      )
    }
    checkLinks(readTravel(pack))
    setCanShare(false)
    setNotice(await p.send(JSON.stringify(pack)))
    setCanShare(true)
  }
  async function apply() {
    if (!plan) return
    if (revisions(library) !== plan.expected) throw new Error('本机数据已变化，请重新选择文件。')
    const next = mergeLibrary(plan.before, plan.pack, plan.keys)
    const extras = pickExtras(plan.pack, next, { marks: await listMarks(), life: await listLife() })
    try {
      await mergeWithExtras(next, plan.keys, extras, async () => {
        if (plan.keys.length) await p.commit(plan.pack, plan.keys, plan.expected)
        setPlan(undefined)
      })
    } finally {
      setReceipts(await pendingExtras())
    }
    await refresh(next)
    setNotice(
      '已合并 ' +
        plan.keys.length +
        ' 项，新增 ' +
        extras.marks.length +
        ' 条标记和 ' +
        extras.life.length +
        ' 条经历。'
    )
  }
  async function undo(h: History) {
    const before = await allRows(),
      pack = undoPack(before, h.before, h.after)
    await p.commit(
      pack,
      h.before.map((r) => 'records:' + r.id),
      revisions(before)
    )
    setConfirm('')
    await refresh(mergeLibrary(before, pack, h.before.map((r) => 'records:' + r.id)))
    setNotice('已撤销，保留操作前安全备份。')
  }

  return (
    <section aria-label="跑团档案" className="jr-panel" style={p.suspended ? { display: 'none' } : undefined}>
      <div className="jr-head">
        <div className="jr-picks">
          <SelectField
            label="档案栏目"
            value={tab}
            options={fields(tabs)}
            disabled={busy}
            onChange={(v) => go(v as Tab)}
          />
          {!['调查员生涯', '修改历史', '年度报告'].includes(tab) && scope()}
        </div>
        <button
          type="button"
          className="jr-close"
          disabled={busy}
          aria-label="关闭跑团档案"
          title="返回上一页"
          onClick={p.close}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 4l12 12M16 4L4 16" />
          </svg>
        </button>
      </div>
      {(notice || busy) && (
        <p className="jr-feedback" role="status">
          {busy ? '正在处理，请稍候…' : notice}
        </p>
      )}
      <div className="jr-scroll" ref={scroll}>
        <fieldset disabled={busy}>
          {tab === '前情回顾' && (
            <>
              {last?.pos && (
                <button className="jr-row jr-resume" onClick={() => read(last.r.id, last.pos?.id)}>
                  <strong>继续阅读 · {desc(last.r)}</strong>
                  <small>
                    第 {last.pos.index + 1} / {last.pos.total} 条 ›
                  </small>
                </button>
              )}
              <div className="jr-grid">
                {tabs.slice(1).map((t) => (
                  <button key={t} onClick={() => go(t)}>
                    {t}
                  </button>
                ))}
              </div>
              {current ? (
                <>
                  <h3>最近一场</h3>
                  {source(current)}
                  {visibleMarks
                    .filter((m) => m.recordId === current.id && m.kind !== '待办')
                    .slice(0, limit)
                    .map(markView)}
                  {!visibleMarks.some((m) => m.recordId === current.id) && (
                    <p>阅读时标记感兴趣的发言，就能在这里回顾。</p>
                  )}
                  <h3>待办与未解线索</h3>
                  {visibleMarks
                    .filter((m) => ['待办', '线索', '推测'].includes(m.kind) && !m.done)
                    .slice(0, limit)
                    .map(markView)}
                  <button onClick={() => go('线索簿')}>查看全部标记 · {visibleMarks.length}</button>
                </>
              ) : (
                <p>添加场次后即可从这里回顾团情。</p>
              )}
            </>
          )}
          {tab === '全库搜索' && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  search(query)
                }}
              >
                <div className="jr-bar">
                  <input
                    type="search"
                    aria-label="全库关键词"
                    placeholder="搜索正文或团内称呼"
                    value={query.keyword}
                    onChange={(e) => changeQuery({ keyword: e.target.value })}
                  />
                  <button className="jr-primary" type="submit">
                    搜索
                  </button>
                </div>
                <details>
                  <summary>筛选条件 · {query.visible ? '当前可见' : '含隐藏内容'}</summary>
                  <div className="jr-picks">
                    <input
                      aria-label="指定团员"
                      placeholder="团内称呼"
                      value={query.name}
                      onChange={(e) => changeQuery({ name: e.target.value })}
                    />
                    <SelectField
                      label="身份"
                      options={[
                        { label: '全部身份', value: '' },
                        ...fields(['KP', 'PL', 'PC', 'KPC', 'NPC', '骰子', '观众'])
                      ]}
                      value={query.role}
                      onChange={(role) => changeQuery({ role })}
                    />
                    <label>
                      起始日期
                      <input
                        type="date"
                        value={query.start}
                        onChange={(e) => changeQuery({ start: e.target.value })}
                      />
                    </label>
                    <label>
                      截止日期
                      <input
                        type="date"
                        value={query.end}
                        onChange={(e) => changeQuery({ end: e.target.value })}
                      />
                    </label>
                    <SelectField
                      label="检定结果"
                      options={[{ label: '全部发言', value: '' }, ...fields(['检定', '大成功', '大失败'])]}
                      value={query.only}
                      onChange={(only) => changeQuery({ only })}
                    />
                    {(['manual', 'excludeDice', 'visible'] as const).map((k, i) => (
                      <label key={k} className="check-line">
                        <input
                          type="checkbox"
                          checked={query[k]}
                          onChange={(e) => changeQuery({ [k]: e.target.checked })}
                        />
                        {['仅手动场次', '排除骰子身份', '只搜可见正文'][i]}
                      </label>
                    ))}
                  </div>
                </details>
              </form>
              {results && (
                <>
                  <h3>找到 {results.length} 条发言</h3>
                  {results.slice(0, limit).map((m, i) => (
                    <button className="jr-row" key={i} onClick={() => read(m.recordId, m.messageId)}>
                      <small>
                        {desc(rows.get(m.recordId)!)} {m.speaker}
                      </small>
                      {m.quote}
                    </button>
                  ))}
                  {more(results.length)}
                </>
              )}
            </>
          )}
          {tab === '线索簿' &&
            (draft ? (
              <article>
                <h3>{marks.some((m) => m.id === draft.id) ? '编辑标记' : '新增标记'}</h3>
                <SelectField
                  label="标记类型"
                  value={draft.kind}
                  options={fields(visibleCategories)}
                  onChange={(kind) => setDraft({ ...draft, kind: kind as Mark['kind'] })}
                />
                {draft.messageId || draft.pending || draft.anchor ? (
                  <blockquote>{draft.quote}</blockquote>
                ) : (
                  <SelectField
                    label="关联场次"
                    value={draft.recordId}
                    options={records.map((r) => ({ value: r.id, label: desc(r) }))}
                    onChange={(id) => setDraft({ ...draft, recordId: id, moduleId: rows.get(id)!.moduleId })}
                  />
                )}
                <textarea
                  aria-label="标记内容"
                  placeholder="记下想法、人物或下次行动"
                  value={draft.text}
                  onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                />
                <input
                  placeholder="别称（可选）"
                  value={draft.aliases ?? ''}
                  onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                />
                <div className="jr-bar">
                  <button
                    disabled={!draft.text.trim() && !draft.quote}
                    className="jr-primary"
                    onClick={() =>
                      void run(async () => {
                        await saveMark({ ...draft, updatedAt: new Date().toISOString() })
                        setDraft(undefined)
                        setKind('')
                        setTerm('')
                        await refresh()
                      })
                    }
                  >
                    保存
                  </button>
                  <button onClick={() => setDraft(undefined)}>取消</button>
                  {marks.some((m) => m.id === draft.id) && (
                    <button
                      onClick={() =>
                        confirm !== draft.id
                          ? setConfirm(draft.id)
                          : void run(async () => {
                              await removeMark(draft.id)
                              setDraft(undefined)
                              await refresh()
                            })
                      }
                    >
                      {confirm === draft.id ? '确认移除' : '移除'}
                    </button>
                  )}
                </div>
              </article>
            ) : (
              <>
                <div className="jr-picks">
                  <SelectField
                    label="标记类型"
                    options={[{ label: '全部标记', value: '' }, ...fields(visibleCategories)]}
                    value={kind}
                    onChange={setKind}
                  />
                  <button
                    disabled={!current}
                    onClick={() => {
                      if (current) {
                        const now = new Date().toISOString()
                        setDraft({
                          id: journalId(),
                          recordId: current.id,
                          moduleId: current.moduleId,
                          messageId: '',
                          kind: (kind || '线索') as Mark['kind'],
                          createdAt: now,
                          updatedAt: now,
                          quote: '',
                          text: ''
                        })
                        setConfirm('')
                      }
                    }}
                  >
                    ＋ 新增标记
                  </button>
                </div>
                <input
                  type="search"
                  placeholder="搜索线索、别称、收藏或书签"
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                />
                {!filtered.length && <p>暂无匹配的标记。也可以在阅读时直接标记原文。</p>}
                {filtered.slice(0, limit).map(markView)}
                {more(filtered.length)}
              </>
            ))}
          {tab === '调查员生涯' &&
            (card ? (
              <>
                <SelectField
                  label="调查员"
                  options={library.characters.map((c) => ({
                    value: c.id,
                    label: c.basic.name || '未命名调查员'
                  }))}
                  value={cardId}
                  onChange={(v) => {
                    setCard(v)
                    setMemory(undefined)
                    setConfirm('')
                  }}
                />
                <article>
                  <strong>
                    {card.basic.name} · {card.edition} 版
                  </strong>
                  <p>{summarizeCard(card)}</p>
                  <p>记录成长会保存当前属性与技能摘要，完整资料仍在角色卡中。</p>
                  <small>
                    关联 {linkedModules.size} 个模组 · {linked.length} 场记录
                  </small>
                </article>
                <div className="jr-bar">
                  {['记录成长', '新增经历'].map((t) => (
                    <button
                      key={t}
                      onClick={() =>
                        setMemory({
                          id: journalId(),
                          characterId: card.id,
                          date: today(),
                          title: t === '记录成长' ? '角色卡快照' : '',
                          detail: t === '记录成长' ? summarizeCard(card) : '',
                          updatedAt: new Date().toISOString()
                        })
                      }
                    >
                      {t}
                    </button>
                  ))}
                </div>
                {memory && (
                  <article>
                    <input
                      type="date"
                      value={memory.date}
                      onChange={(e) => setMemory({ ...memory, date: e.target.value })}
                    />
                    <input
                      aria-label="经历标题"
                      placeholder="事件、创伤、退役或结局"
                      value={memory.title}
                      onChange={(e) => setMemory({ ...memory, title: e.target.value })}
                    />
                    <textarea
                      aria-label="经历详情"
                      value={memory.detail}
                      onChange={(e) => setMemory({ ...memory, detail: e.target.value })}
                    />
                    <SelectField
                      label="关联场次"
                      options={[
                        { label: '不关联场次', value: '' },
                        ...linked.map((r) => ({ value: r.id, label: desc(r) }))
                      ]}
                      value={memory.recordId ?? ''}
                      onChange={(recordId) => setMemory({ ...memory, recordId })}
                    />
                    <div className="jr-bar">
                      <button
                        disabled={!memory.title.trim() || !memory.date}
                        className="jr-primary"
                        onClick={() =>
                          void run(async () => {
                            await saveLife({ ...memory, updatedAt: new Date().toISOString() })
                            setMemory(undefined)
                            await refresh()
                          })
                        }
                      >
                        保存经历
                      </button>
                      <button onClick={() => setMemory(undefined)}>取消</button>
                    </div>
                  </article>
                )}
                {life
                  .filter((l) => l.characterId === card.id)
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((l) => (
                    <article key={l.id}>
                      <strong>
                        {l.date} · {l.title}
                      </strong>
                      <p>{l.detail}</p>
                      <div className="jr-bar">
                        {l.recordId && rows.has(l.recordId) && (
                          <button onClick={() => read(l.recordId!)}>查看原文</button>
                        )}
                        <button onClick={() => setMemory(l)}>编辑</button>
                        <button
                          onClick={() =>
                            confirm !== l.id
                              ? setConfirm(l.id)
                              : void run(async () => {
                                  await removeLife(l.id)
                                  setMemory(undefined)
                                  await refresh()
                                })
                          }
                        >
                          {confirm === l.id ? '确认移除' : '移除'}
                        </button>
                      </div>
                    </article>
                  ))}
                <h3>关联模组的场次</h3>
                {linked.slice(0, limit).map(source)}
                {more(linked.length)}
              </>
            ) : (
              <p>创建角色卡，关联模组后即可回看调查员的经历。</p>
            ))}
          {tab === '跑团日历' && (
            <>
              <div className="jr-month">
                <button aria-label="上个月" onClick={() => changeMonth(-1)}>
                  ‹
                </button>
                <SelectField
                  label="有记录的月份"
                  options={fields(
                    [...new Set([month, ...dated.map((r) => playDay(r).slice(0, 7))])].sort().reverse()
                  )}
                  value={month}
                  onChange={(v) => {
                    setMonth(v)
                    setDay('')
                  }}
                />
                <button aria-label="下个月" onClick={() => changeMonth(1)}>
                  ›
                </button>
              </div>
              <div className="jr-days">
                {[...'一二三四五六日'].map((label) => (
                  <small key={label}>{label}</small>
                ))}
                {Array.from({ length: first }, (_, i) => (
                  <span key={'s' + i} />
                ))}
                {Array.from({ length: amount }, (_, i) => {
                  const key = month + '-' + String(i + 1).padStart(2, '0')
                  return (
                    <button
                      key={key}
                      aria-label={key}
                      className={day === key ? 'jr-day jr-primary' : 'jr-day'}
                      disabled={!days.has(key)}
                      onClick={() => setDay(day === key ? '' : key)}
                    >
                      {i + 1}
                    </button>
                  )
                })}
              </div>
              <h3>
                {day || month} · {monthRows.filter((r) => !day || playDay(r) === day).length} 场
              </h3>
              {monthRows.filter((r) => !day || playDay(r) === day).map(source)}
              {records.length !== dated.length && (
                <details>
                  <summary>未填写完整日期 · {records.length - dated.length} 场</summary>
                  {records.filter((r) => !playDay(r)).map(source)}
                </details>
              )}
            </>
          )}
          {tab === '年度报告' && (
            <AnnualReportPanel
              library={library}
              walk={walk}
              run={run}
              image={p.image}
              setNotice={setNotice}
            />
          )}

          {tab === '修改历史' && (
            <>
              <p>
                本机自 1.2.0 起保存的正文整理操作。整批撤销前会核对所有涉及的场次，若有后续修改则保留现状。
              </p>
              {!history.length && <p>还没有整理记录。</p>}
              {history.slice(0, limit).map((h) => (
                <article key={h.id}>
                  <div className="jr-bar">
                    <strong>
                      {h.title} · {h.before.length} 场
                    </strong>
                    <small>{new Date(h.date).toLocaleString()}</small>
                  </div>
                  <details
                    onToggle={(e) => {
                      if (e.currentTarget.open) setConfirm(h.id)
                      else if (confirm === h.id) setConfirm('')
                    }}
                  >
                    <summary>查看修改与撤销</summary>
                    {confirm === h.id &&
                      h.before.map((r, i) => <HistoryView key={r.id} a={r} b={h.after[i]!} />)}
                    <button disabled={confirm !== h.id} onClick={() => void run(() => undo(h))}>
                      确认撤销这次操作
                    </button>
                  </details>
                </article>
              ))}
              {more(history.length)}
            </>
          )}
          {tab === '跨端合并' && (
            <>
              <article>
                <strong>发送给自己的其他设备</strong>
                <p>
                  文件含所选模组的完整正文、日志链接、关联角色卡、私人标记与经历。仅交给可信设备。不会传输修改历史、阅读进度和本机附件。
                </p>
                <details>
                  <summary>仅发送近期修改的场次</summary>
                  <label>
                    起始日期
                    <input type="date" value={since} onChange={(e) => setSince(e.target.value)} />
                  </label>
                </details>
                <button onClick={() => void run(send)}>
                  {since ? '导出 ' + since + ' 起的更新' : '导出合并文件'}
                </button>
                {p.share && canShare && (
                  <button onClick={() => void run(async () => setNotice(await p.share!()))}>
                    分享合并文件
                  </button>
                )}
              </article>
              <article>
                <strong>接收并合并</strong>
                {receipts.map(item => (
                  <div key={item.id}>
                    <p>上次合并有 {item.values.marks.length} 条标记、{item.values.life.length} 条经历待写入。重试前将核对主记录。</p>
                    <div className="jr-bar">
                      <button onClick={() => void run(async () => {
                        const current = await allRows()
                        await resumeExtras(item, current)
                        await refresh(current)
                        setNotice('已补写标记与经历，同编号内容保留本机版本。')
                      })}>重试写入</button>
                      <button onClick={() => confirm !== item.id ? setConfirm(item.id) : void run(async () => {
                        await discardExtras(item.id)
                        setReceipts(await pendingExtras())
                        setConfirm('')
                      })}>{confirm === item.id ? '确认放弃重试' : '放弃重试'}</button>
                    </div>
                  </div>
                ))}
                <p>
                  导出后的 JSON
                  文件可传给另一台设备，在此选择文件。仅新增内容默认勾选，同编号标记和经历保留本机版本。
                </p>
                <button onClick={() => void run(prepare)}>选择合并文件</button>
                {plan && (
                  <>
                    <h3>
                      {plan.changes.length} 项差异 · {plan.keys.length} 项已选
                    </h3>
                    <p>
                      来源含 {plan.pack.marks.length} 条标记、{plan.pack.life.length}{' '}
                      条经历。仅补充可以关联的新增项。
                    </p>
                    {plan.changes.map((c) => (
                      <div key={c.key}>
                        <label className="check-line">
                          <input
                            type="checkbox"
                            checked={plan.keys.includes(c.key)}
                            disabled={!!c.blocked}
                            onChange={(e) =>
                              setPlan({
                                ...plan,
                                keys: e.target.checked
                                  ? [...plan.keys, c.key]
                                  : plan.keys.filter((k) => k !== c.key)
                              })
                            }
                          />
                          {c.title}
                        </label>
                        {c.blocked ? (
                          <small>{c.blocked}</small>
                        ) : c.conflict ? (
                          <details>
                            <summary>存在差异 · 勾选将采用文件版本</summary>
                            <p>
                              本机 {stamp(c.left)} / 文件 {stamp(c.right)}
                            </p>
                            <TransferDifference a={plan.before} b={plan.pack} change={c} />
                          </details>
                        ) : (
                          <small>新增</small>
                        )}
                      </div>
                    ))}
                    <p>写入主记录之前会先创建安全备份。请确认已核对所选差异。</p>
                    <button className="jr-primary" onClick={() => void run(apply)}>
                      确认合并
                    </button>
                    <button onClick={() => setPlan(undefined)}>取消</button>
                  </>
                )}
              </article>
            </>
          )}
        </fieldset>
      </div>
    </section>
  )
}
function TransferDifference({ a, b, change }: { a: Library; b: Library; change: Change }) {
  const key = change.key
  const id = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('records:'))
    return <HistoryView a={a.records.find((r) => r.id === id)!} b={b.records.find((r) => r.id === id)!} />
  function describe(data: Library) {
    if (key.startsWith('characters:')) {
      const c = data.characters.find((c) => c.id === id)!
      return c.basic.name + ' · ' + summarizeCard(c)
    }
    const m = data.modules.find((m) => m.id === id)!
    return m.name + ' · ' + [...m.kps, ...m.pairs.map((p) => p.pc + ' / ' + p.pl)].join('、')
  }
  return (
    <>
      <p>本机 {describe(a)}</p>
      <p>文件 {describe(b)}</p>
    </>
  )
}
function HistoryView({ a, b }: { a: SessionRecord; b: SessionRecord }) {
  const [n, setN] = useState(8)
  const diffs = diffMessages(a, b)
  return (
    <div>
      <h3>
        {a.name} → {b.name} · {diffs.length} 条发言变化
      </h3>
      {diffs.slice(0, n).map((d, i) => (
        <div className="jr-diff" key={i}>
          <p>原 {d.left}</p>
          <p>新 {d.right}</p>
        </div>
      ))}
      {diffs.length > n && <button onClick={() => setN(n + 40)}>查看更多变化</button>}
    </div>
  )
}
