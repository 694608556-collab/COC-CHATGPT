import fs from 'node:fs'
import { cacheDeferred, cachePath, RecordCache } from './record-cache'
import zlib from 'node:zlib'
import { readSeaMessages } from '../shared/sea-message'
import { hasLogEdits } from '../shared/logbook-identity'
import { bodyGuard, refreshWarning, mediaChange, isSourceDifference } from '../shared/record-health'
import { AppError } from '../shared/errors'
import {
  buildSeaApiUrl,
  classifyProbe,
  checkSeaEncoding,
  seaParseFailure,
  isAllowedSeaRedirect,
  normalizeSeaResponse,
  parsePlayDate,
  parseSeaLogUrl,
  sameSeaLog
} from '../shared/sea-log'
import type { SessionRecord } from '../shared/types'
import { recordConflict, type AppRepository } from './repository'

function inflateSeaPayload(payload: unknown): unknown {
  checkSeaEncoding(payload)
  if (!payload || typeof payload !== 'object') return payload
  const source = payload as Record<string, unknown>
  if (typeof source.data !== 'string') return payload
  const inflated = zlib.inflateSync(Buffer.from(source.data, 'base64'))
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(inflated)) as unknown
  if (!parsed || typeof parsed !== 'object') throw new Error('日志压缩包中没有正文')
  return { ...source, data: parsed }
}
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export class SeaLogService {
  constructor(
    private readonly repository: AppRepository,
    private readonly cacheRoot: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly confirmMedia?: (name: string) => Promise<boolean>,
    private readonly changes?: {
      confirm(name: string, warning: string): Promise<boolean>
      preserve(record: SessionRecord): Promise<void>
    }
  ) {
    this.pendingCacheFailures = new RecordCache(cacheRoot, repository).recover()
  }
  readonly pendingCacheFailures: number

  /** Only the explicit, confirmed edit action may switch the owner of a saved log. */
  async changeSource(
    id: string,
    patch: Pick<SessionRecord, 'link'> &
      Partial<Pick<SessionRecord, 'name' | 'playDate' | 'dateSource' | 'updatedAt'>> & {
        expectedUpdatedAt?: string
      }
  ): Promise<SessionRecord> {
    const old = this.repository.findRecord(id)
    if (
      !patch.link ||
      !old.rawContent ||
      old.sourceType !== 'online' ||
      old.updatedAt !== patch.expectedUpdatedAt
    )
      throw recordConflict()
    if (hasLogEdits(old))
      throw new AppError('LOG_HAS_EDITS', 'DATA', '本场有本地整理记录，请先备份并处理修改后再更换来源。')
    const checked = await this.probe(id, 15_000, patch)
    if (checked.status !== 'valid')
      throw new AppError('SOURCE_REJECTED', 'DATA', checked.lastError || '未替换原来源及正文。')
    return checked
  }

  // Validate the next provider before sending another request. Post-hoc response checks alone
  // are insufficient because the source link contains a read password in the fragment.
  private async request(endpoint: string, signal: AbortSignal): Promise<Response> {
    let url = endpoint
    for (let hops = 0; hops <= 3; hops++) {
      if (!isAllowedSeaRedirect(url, endpoint)) break
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
        credentials: 'omit',
        redirect: 'manual'
      })
      if (response.url && !isAllowedSeaRedirect(response.url, endpoint)) break
      if (![301, 302, 303, 307, 308].includes(response.status)) return response
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) break
      url = new URL(location, url).toString()
    }
    throw new AppError('SEA_REDIRECT_REJECTED', 'NETWORK', '拒绝跨来源或过多的日志跳转。')
  }

  async probe(
    recordId: string,
    timeoutMs = 15_000,
    edit?: Partial<Pick<SessionRecord, 'link' | 'name' | 'playDate' | 'dateSource'>> & {
      expectedUpdatedAt?: string
    },
    cancellation?: AbortSignal
  ): Promise<SessionRecord> {
    function ensureActive() {
      if (cancellation?.aborted) throw new AppError('CHECK_CANCELLED', 'NETWORK', '本场检测已取消，未写入。')
    }
    ensureActive()
    const record = this.repository.findRecord(recordId)
    if (record.sourceType === 'manual' || record.manualContent) return record
    // Older installations can have only a cache file. Treat it as an existing body
    // for validation, without writing it back to the database on an unsuccessful check.
    const existing = record.rawContent ?? this.diskBody(record)
    if (!record.rawContent && existing && hasLogEdits({ ...record, rawContent: existing }))
      throw new AppError(
        'LOG_HAS_EDITS',
        'DATA',
        '磁盘缓存中有本地整理记录。请先备份并恢复正文，未替换原记录。'
      )
    const sourceUrl = edit?.link ?? record.link
    if (edit && (edit.expectedUpdatedAt !== record.updatedAt || hasLogEdits(record))) throw recordConflict()
    if (!sourceUrl) throw new AppError('SEA_URL_MISSING', 'VALIDATION', '请先填写海豹完整网址。')
    const parsed = parseSeaLogUrl(sourceUrl)
    const prior = record.cacheSourceUrl || record.rawContent?.sourceUrl || record.link
    const replacesSource = !!prior && !sameSeaLog(prior, sourceUrl)
    if (replacesSource && !edit && hasLogEdits(record)) throw recordConflict()
    // A failed check is a result of this attempt, not a replacement for a known-good record.
    const failed = (status: SessionRecord['status'], lastError: string): SessionRecord => {
      ensureActive()
      if (existing?.messages.length) {
        const latest = this.repository.findRecord(recordId)
        if (latest.updatedAt !== record.updatedAt) throw recordConflict()
        return {
          ...latest,
          rawContent: latest.rawContent ?? existing,
          status,
          previousStatus: latest.status,
          lastError
        }
      }
      return this.repository.updateRecord(recordId, {
        expectedUpdatedAt: record.updatedAt,
        status,
        lastError
      })
    }
    const controller = new AbortController()
    const stop = () => controller.abort()
    cancellation?.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(stop, timeoutMs)
    let parsing = false
    try {
      const response = await this.request(buildSeaApiUrl(parsed), controller.signal)
      ensureActive()
      if (!response.ok) {
        const status = classifyProbe({ httpStatus: response.status })
        return failed(
          status,
          status === 'invalid' ? '链接不存在或无权访问' : '海豹服务暂时不可用（' + response.status + '）'
        )
      }
      parsing = true
      const json: unknown =
        typeof response.arrayBuffer === 'function'
          ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer()))
          : await response.json()
      const payload = inflateSeaPayload(json)
      const log = normalizeSeaResponse(payload, sourceUrl)
      const warning = replacesSource
        ? undefined
        : refreshWarning(existing?.messages.length ?? 0, log, existing && bodyGuard(existing))
      if (warning) {
        if (hasLogEdits(record)) throw new AppError('LOG_SOURCE_CHANGED', 'DATA', warning)
        // Never publish an altered online copy as an automatic background success.
        // Cache-only records cannot yet be covered by a full library backup.
        const approved = warning === mediaChange
          ? await this.confirmMedia?.(record.name)
          : !cancellation && !edit && record.rawContent && isSourceDifference(warning) &&
            await this.changes?.confirm(record.name, warning)
        if (!approved) return failed('fetch_failed', warning)
        ensureActive()
        if (this.changes) {
          try {
            await this.changes.preserve(record)
          } catch {
            throw new AppError('LOG_BACKUP_FAILED', 'BACKUP', '替换前备份未通过校验，已保留本机正文。')
          }
        }
      }
      ensureActive()
      const parsedDate = parsePlayDate(log)
      const manual = (edit?.dateSource ?? record.dateSource) === 'manual'
      const cache = new RecordCache(this.cacheRoot, this.repository)
      try {
        const saved = this.repository.commitFetchedLog(
          recordId,
          {
            expectedUpdatedAt: record.updatedAt,
            name: edit?.name,
            link: sourceUrl,
            status: 'valid',
            rawContent: log,
            fetchedAt: new Date().toISOString(),
            cacheSourceUrl: sourceUrl,
            playDate: manual ? (edit?.playDate ?? record.playDate) : (parsedDate ?? ''),
            dateSource: manual ? 'manual' : parsedDate ? 'parsed' : 'none'
          },
          (row) => cache.stage(row)
        )
        return cache.publish(saved) ? saved : { ...saved, lastError: cacheDeferred }
      } catch (error) {
        cache.discard()
        if (error instanceof AppError) throw error
        throw new AppError(
          'LOG_COMMIT_FAILED',
          'DATA',
          '保存正文失败，已保留原记录。请检查可用空间和目录权限。'
        )
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      const reason =
        error instanceof Error && error.name === 'AbortError'
          ? '连接超时'
          : parsing
            ? seaParseFailure(error)
            : '网络连接失败'
      return failed('fetch_failed', reason)
    } finally {
      cancellation?.removeEventListener('abort', stop)
      clearTimeout(timer)
    }
  }

  readValidCache(recordId: string): SessionRecord['rawContent'] | undefined {
    const record = this.repository.findRecord(recordId)
    if (!record.link || record.cacheSourceUrl !== record.link) return undefined
    return record.rawContent ?? this.diskBody(record)
  }

  private diskBody(record: SessionRecord): SessionRecord['rawContent'] {
    if (!record.link || record.cacheSourceUrl !== record.link || record.sourceType !== 'online') return
    try {
      const file = cachePath(this.cacheRoot, record.id)
      if (!fs.existsSync(file)) return
      const cache = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        sourceUrl?: string
        fetchedAt?: string
        log?: SessionRecord['rawContent']
      }
      if (
        cache.sourceUrl !== record.link ||
        (cache.log?.sourceUrl && cache.log.sourceUrl !== record.link) ||
        (record.fetchedAt && cache.fetchedAt && record.fetchedAt !== cache.fetchedAt) ||
        !Array.isArray(cache.log?.messages)
      )
        return
      readSeaMessages(cache.log.messages, (row, index, _text, images) => {
        if (
          typeof row.id !== 'string' ||
          row.order !== index ||
          typeof row.text !== 'string' ||
          !Array.isArray(row.images) ||
          row.images.length !== images.length
        )
          throw new Error('磁盘缓存无效')
      })
      return cache.log
    } catch {
      return undefined
    }
  }
}
