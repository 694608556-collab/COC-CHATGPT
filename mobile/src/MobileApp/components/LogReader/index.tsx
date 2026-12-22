import { useTapPair } from '../../useTapPair'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useVisibleViewport } from '../../useVisibleViewport'
import { EditOptions } from '../../../../../src/shared/LogbookTools'
import { groupMessages, sourceMessageForEdit } from '../../../../../src/shared/log-filter'
import type { LogAction } from '../../../../../src/shared/logbook'
import type { FilterPreset, SessionRecord } from '../../../../../src/shared/types'
import { useReader, usePagePosition, ReaderToolbar, ReaderSheet } from '../../../../../src/shared/ReaderCompanion'
import { saveTextImage } from '../../../long-image'
import { compileBodyQuery, matchRanges, searchExcerpt } from '../../../data/search'
import { SystemMessage } from '../SystemMessage'
import { SearchInput } from '../SearchInput'

/** @param children 正文编辑弹窗。 @returns 随键盘可见区域定位的遮罩，仅编辑期间监听视口。 */
function BodyEditorFrame({ children }: { children: ReactNode }) {
  const bounds = useVisibleViewport()
  return (
    <div
      className="modal-backdrop body-edit-backdrop"
      style={{
        top: bounds.top,
        left: bounds.left,
        width: bounds.width,
        height: bounds.height,
        right: 'auto',
        bottom: 'auto'
      }}
    >
      {children}
    </div>
  )
}

function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query)
  let previous = 0
  return (
    <>
      {ranges.map(({ start, end }) => {
        const prefix = text.slice(previous, start)
        previous = end
        return (
          <Fragment key={start}>
            {prefix}
            <mark>{text.slice(start, end)}</mark>
          </Fragment>
        )
      })}
      {text.slice(previous)}
    </>
  )
}

/** Search keeps the full filtered context; jumping selects the page containing the original message. */
export function LogReader(props: {
  record: SessionRecord
  initialQuery?: string
  focusMessageId?: string
  preset: FilterPreset
  busy: boolean
  revision: number
  /** 按打开时的版本提交发言相关操作，失败时保留未保存草稿。 */
  onMessage(action: LogAction, revision: number): Promise<void>
  onOrganize(): void
  onConfirm(message: string): Promise<boolean>
  onBack(): void
  onEdit(): void
  onFetch(): void
  onReset(): void
  /** 请求删除当前场次；父级负责确认及事务保护，无返回值。 */
  onDelete(): void
  onExport(filters: FilterPreset): void
  onExportMore(filters: FilterPreset): void
}) {
  const taps = useTapPair()
  const reader = useReader(props.record, props.preset, props.initialQuery, props.focusMessageId)
  const { messages, filters } = reader
  const [bodyDraft, setBodyDraft] = useState<{
    id: string
    text: string
    speaker: string
    scope: 'one' | 'session' | 'module'
    revision: number
  }>()
  const [bodyError, setBodyError] = useState('')
  const [bodySaving, setBodySaving] = useState(false)
  useEffect(() => {
    function cancel() {
      if (!bodySaving) setBodyDraft(undefined)
    }
    window.addEventListener('logbook-body-cancel', cancel)
    return () => window.removeEventListener('logbook-body-cancel', cancel)
  }, [bodySaving])
  /** @param id 原消息ID。  @returns 无返回值，打开独立草稿。 */
  function beginBodyEdit(id: string): void {
    if (props.busy || bodySaving) return
    setBodyError('')
    const original = sourceMessageForEdit(props.record, id)
    if (!original) return
    setBodyDraft({
      id,
      text: original.text,
      speaker: original.displayName === '未知发言者' ? '未署名' : original.displayName,
      scope: 'one',
      revision: props.revision
    })
  }
  /** @returns 保存结束后resolve，无返回值。失败保留草稿及错误。 */
  async function saveBodyDraft(remove = false): Promise<void> {
    if (!bodyDraft || bodySaving) return
    setBodySaving(true)
    setBodyError('')
    try {
      if (remove && !(await props.onConfirm('删除此条发言？可在「正文整理」中恢复。'))) return
      if (!remove && bodyDraft.scope !== 'one') {
        const range = bodyDraft.scope === 'module' ? '整个模组' : '当前场次'
        if (
          !(await props.onConfirm(
            '将' + range + '内匹配的发言同步改称为「' + bodyDraft.speaker + '」？正文只修改当前这条。'
          ))
        )
          return
      }
      await props.onMessage(
        remove
          ? { kind: 'delete', id: bodyDraft.id }
          : {
              kind: 'edit',
              id: bodyDraft.id,
              text: bodyDraft.text,
              name: bodyDraft.speaker,
              scope: bodyDraft.scope
            },
        bodyDraft.revision
      )
      setBodyDraft(undefined)
    } catch (error) {
      setBodyError('正文保存失败，请重试。' + (error instanceof Error ? error.message : ''))
    } finally {
      setBodySaving(false)
    }
  }
  const [query, setQuery] = useState(props.initialQuery ?? '')
  const [submittedQuery, setSubmittedQuery] = useState(props.initialQuery ?? '')
  const initialJump = useRef(!!props.initialQuery)
  const [page, setPage] = useState(0)
  const [selectedHit, setSelectedHit] = useState<number | null>(null)
  const [resultPage, setResultPage] = useState(0)
  const [jumpRequest, setJumpRequest] = useState<{ index: number; serial: number; resume?: boolean }>()
  const messageNodes = useRef(new Map<number, HTMLElement>())
  const needle = submittedQuery.trim()
  const matcher = useMemo(() => compileBodyQuery(needle), [needle])
  const hits = useMemo(
    () =>
      needle
        ? messages.reduce<number[]>((found, message, index) => {
            if (matcher.has(message.header) || matcher.has(message.text)) found.push(index)
            return found
          }, [])
        : [],
    [messages, needle, matcher]
  )
  const pages = Math.max(1, Math.ceil(messages.length / 100))
  const currentPage = Math.min(page, pages - 1)
  // 按原消息分页。合并仅改变卡片排版，搜索定位和编辑仍持有各条消息的原始索引。
  const groups = useMemo(() => {
    let index = currentPage * 100
    const pageRows = messages.slice(index, index + 100)
    return groupMessages(pageRows, filters).map((rows) => {
      const first = index
      index += rows.length
      return { first, rows }
    })
  }, [messages, filters, currentPage])
  // 正文切页提交后回顶；搜索切页由下方命中定位负责，避免覆盖搜索目标。
  // 不依赖输入词/命中请求变化，普通阅读和清空搜索不会触发回顶。
  useLayoutEffect(() => {
    if (!jumpRequest) window.scrollTo(0, 0)
  }, [props.record.id, currentPage])
  const [targetId, setTargetId] = useState<string>()
  usePagePosition(reader, true, currentPage, !!needle, (index, highlight) => {
    initialJump.current = false
    setTargetId(highlight ? messages[index]?.id : undefined)
    setPage(Math.floor(index / 100))
    setJumpRequest((previous) => ({ index, serial: (previous?.serial ?? 0) + 1, resume: !highlight }))
  })
  const resultPages = Math.max(1, Math.ceil(hits.length / 20))
  const hasBody = !!props.record.rawContent || props.record.manualContent !== undefined
  function resetSearchPosition() {
    setSelectedHit(null)
    setResultPage(0)
    setJumpRequest(undefined)
  }
  /** @param value 新输入文本。 @returns 无返回值；取消已提交搜索及定位，等待下一次主动提交。 */
  function editSearch(value: string) {
    setQuery(value)
    setSubmittedQuery('')
    initialJump.current = false
    resetSearchPosition()
  }
  /** @returns 无返回值；提交完整词后由命中更新定位首条，重复提交则回到当前首条。 */
  function submitSearch() {
    if (!query.trim()) return
    if (query.trim() === needle) {
      jump(0)
      return
    }
    initialJump.current = true
    resetSearchPosition()
    setSubmittedQuery(query)
  }
  function jump(hit: number) {
    const index = hits[hit]
    if (index === undefined) return
    setTargetId(undefined)
    setSelectedHit(hit)
    setResultPage(Math.floor(hit / 20))
    setPage(Math.floor(index / 100))
    setJumpRequest((previous) => ({ index, serial: (previous?.serial ?? 0) + 1 }))
  }
  useEffect(() => {
    if (initialJump.current) {
      initialJump.current = false
      jump(0)
    }
  }, [hits, needle])
  useEffect(() => {
    if (!jumpRequest) return
    const node = messageNodes.current.get(jumpRequest.index)
    if (node) {
      node.focus({ preventScroll: true })
      node.scrollIntoView({ block: jumpRequest.resume ? 'start' : 'center', behavior: 'auto' })
    }
  }, [jumpRequest, currentPage])
  return (
    <>
      <div className="reader-actions">
        <button onClick={props.onBack}>返回场次</button>
        <button disabled={props.busy} onClick={props.onEdit}>
          编辑场次
        </button>
        <button disabled={props.busy || !hasBody} onClick={props.onOrganize}>
          正文整理
        </button>
        <button className="primary" disabled={props.busy || !hasBody} onClick={() => props.onExport(reader.active)}>
          导出 TXT
        </button>
        <button disabled={props.busy || !hasBody} onClick={() => props.onExportMore(reader.active)}>
          更多导出格式
        </button>
      </div>
      <div className="entity-actions">
        {props.record.sourceType === 'online' && (
          <>
            <button disabled={props.busy} onClick={props.onFetch}>
              获取/刷新正文
            </button>
            <button disabled={props.busy} onClick={props.onReset}>
              重置链接状态
            </button>
          </>
        )}
        <button className="danger" disabled={props.busy} onClick={props.onDelete}>
          删除场次
        </button>
      </div>
      <section className="panel">
        <h2>{props.record.name}</h2>
        <p>
          {props.record.playDate || '日期未填写'} · {hasBody ? '本机已保存' : '未带正文'}
        </p>
        {props.record.link && <p className="source-link">来源：{props.record.link}</p>}
        {!hasBody && (
          <SystemMessage
            kind="warning"
            message="此场次尚未保存正文。在线场次可获取正文，手动场次可通过编辑填写正文。"
          />
        )}
      </section>
      {bodyDraft && (
        <BodyEditorFrame>
          <section
            className="restore-dialog panel body-editor"
            role="dialog"
            aria-modal="true"
            aria-label="编辑正文"
          >
            <h2>编辑正文</h2>
            <div className="dialog-body">
              <label className="field">
                团内称呼
                <input
                  value={bodyDraft.speaker}
                  disabled={bodySaving}
                  onChange={(event) => setBodyDraft({ ...bodyDraft, speaker: event.target.value })}
                />
              </label>
              <fieldset className="body-edit-options" disabled={bodySaving}>
                <EditOptions
                  record={props.record}
                  messageId={bodyDraft.id}
                  scope={bodyDraft.scope}
                  onScope={(scope) => setBodyDraft({ ...bodyDraft, scope })}
                />
              </fieldset>
              <label className="field">
                正文内容
                <textarea
                  autoFocus
                  value={bodyDraft.text}
                  disabled={bodySaving}
                  onChange={(event) => setBodyDraft({ ...bodyDraft, text: event.target.value })}
                />
              </label>
              {bodyError && <SystemMessage kind="error" message={bodyError} autoHide={false} />}
            </div>
            <div className="dialog-actions">
              <button
                className="danger remove-message"
                disabled={bodySaving}
                onClick={() => void saveBodyDraft(true)}
              >
                删除此条
              </button>
              <button disabled={bodySaving} onClick={() => setBodyDraft(undefined)}>
                取消
              </button>
              <button className="primary" disabled={bodySaving} onClick={() => void saveBodyDraft()}>
                {bodySaving ? '保存中…' : '保存正文'}
              </button>
            </div>
          </section>
        </BodyEditorFrame>
      )}
      {hasBody && (
        <>
          <ReaderToolbar reader={reader} onScope={() => { initialJump.current = !!needle; resetSearchPosition() }} />
          <ReaderSheet reader={reader} saveImage={saveTextImage} onEdit={beginBodyEdit} />
          <form
            className="reader-search"
            onSubmit={(e) => {
              e.preventDefault()
              submitSearch()
            }}
          >
            <label className="field">
              搜索整场正文
              <SearchInput
                value={query}
                submitted={!!needle}
                label="搜索整场正文"
                searchLabel="搜索整场正文"
                clearLabel="清空正文搜索"
                placeholder="团内称呼或正文文字"
                onChange={editSearch}
              />
            </label>
          </form>
          {needle && (
            <section className="panel search-results" aria-label="搜索结果">
              <p role="status">
                匹配 {hits.length} 条{selectedHit !== null ? ' · 当前第 ' + (selectedHit + 1) + ' 条' : ''}
                {reader.complete ? '。已包含隐藏内容。' : '。按当前过滤条件搜索。'}
              </p>
              {!hits.length ? (
                <p>没有找到匹配内容，可修改关键词，或到数据与设置调整隐藏规则。</p>
              ) : (
                <>
                  <div className="edit-actions">
                    <button
                      disabled={selectedHit === null || selectedHit === 0}
                      onClick={() => jump((selectedHit ?? 0) - 1)}
                    >
                      上一处
                    </button>
                    <button
                      disabled={selectedHit !== null && selectedHit >= hits.length - 1}
                      onClick={() => jump(selectedHit === null ? 0 : selectedHit + 1)}
                    >
                      下一处
                    </button>
                  </div>
                  {hits.slice(resultPage * 20, (resultPage + 1) * 20).map((index, offset) => {
                    const hit = resultPage * 20 + offset
                    const message = messages[index]!
                    return (
                      <button
                        className="search-result"
                        key={index}
                        aria-current={selectedHit === hit ? 'location' : undefined}
                        onClick={() => jump(hit)}
                      >
                        <span>
                          结果 {hit + 1} · 正文第 {Math.floor(index / 100) + 1} 页
                        </span>
                        <span>
                          <Highlight
                            text={searchExcerpt(message.header + '\n' + message.text, needle)}
                            query={needle}
                          />
                        </span>
                      </button>
                    )
                  })}
                  {resultPages > 1 && (
                    <div className="pagination">
                      <button disabled={!resultPage} onClick={() => setResultPage(resultPage - 1)}>
                        上一组结果
                      </button>
                      <span>
                        {resultPage + 1} / {resultPages}
                      </span>
                      <button
                        disabled={resultPage + 1 >= resultPages}
                        onClick={() => setResultPage(resultPage + 1)}
                      >
                        下一组结果
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          )}
          <p className="muted">
            正文共 {messages.length} {props.record.rawContent ? '条' : '行'} · 每页最多 100
            条。搜索跳转保留上下文，图片链接未离线下载。
          </p>
          <div className="messages" {...reader.content}>
            {groups.map(({ first, rows }) => {
              const parts = rows.map((message, offset) => {
                const index = first + offset
                return (
                  <article
                    tabIndex={0}
                    aria-label="双击编辑正文"
                    {...taps.track}
                    onClick={(event) => {
                      if (taps.matched(message.id, event)) beginBodyEdit(message.id)
                    }}
                    onDoubleClick={() => beginBodyEdit(message.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        beginBodyEdit(message.id)
                      }
                    }}
                    {...reader.attributes(message.id)}
                    data-message-id={message.id}
                    data-message-index={index}
                    className={
                      (rows.length === 1 ? 'message' : 'message-part') +
                      ((selectedHit !== null && hits[selectedHit] === index) || targetId === message.id ? ' search-target' : '')
                    }
                    key={index}
                    ref={(node) => {
                      if (node) messageNodes.current.set(index, node)
                      else messageNodes.current.delete(index)
                    }}
                  >
                    {message.header && (!offset || (needle && matcher.has(message.header))) && (
                      <header>
                        <Highlight text={message.header} query={needle} />
                      </header>
                    )}
                    <p>
                      <Highlight text={message.text || '\u00a0'} query={needle} />
                    </p>
                    {message.images.map((image, i) => (
                      <p className="source-link" key={i}>
                        [图片链接] {image.url}
                      </p>
                    ))}
                  </article>
                )
              })
              return rows.length === 1 ? (
                parts[0]
              ) : (
                <div key={'group-' + first} className="message message-group">
                  {parts}
                </div>
              )
            })}
          </div>
          <div className="pagination" aria-label="正文分页">
            <button
              disabled={currentPage === 0}
              onClick={() => {
                setPage(currentPage - 1)
                setJumpRequest(undefined)
              }}
            >
              上一页
            </button>
            <span>
              {currentPage + 1} / {pages}
            </span>
            <button
              disabled={currentPage + 1 >= pages}
              onClick={() => {
                setPage(currentPage + 1)
                setJumpRequest(undefined)
              }}
            >
              下一页
            </button>
          </div>
        </>
      )}
    </>
  )
}
