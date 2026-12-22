import { mediaChange, isSourceDifference, bodyGuard, type BodyGuard } from '../../../src/shared/record-health'
import { hasLogEdits, moduleAliasSources } from '../../../src/shared/logbook'
import { mergeRecordContent } from '../data/deferred-records'
import type { LogbookPort } from '../data/native'
import type { MobileSnapshot } from '../data/types'
import type { SessionRecord } from '../../../src/shared/types'
import {
  prepareFetchUploadInBackground,
  uploadChunkInBackground,
  uploadTransferInBackground,
  closeUploadInBackground
} from '../data/background'
import { checkFetchActive, fetchRecords, type FetchControl } from './fetch-records'
import type { FetchProgress } from './fetch-records'
import { requestRecord } from '../data/network'
import type { FetchWorkerChannel } from '../data/worker-channel'

type PreviousBodies = {
  deferred: ReadonlySet<string>
  read(ids: string[]): Promise<MobileSnapshot>
}

/**
 * 历史正文不能通过概览判断有无本地改动。逐批核对目标模组，其他模组完全不读，
 * 只保留要刷新的本地编辑记录，以及账号级名称对应关系；不将整库复制给每个线程。
 */
export async function collectFetchChanges(
  snapshot: MobileSnapshot,
  targets: SessionRecord[],
  source?: PreviousBodies
) {
  const modules = new Set(targets.map((row) => row.moduleId))
  const wanted = new Set(targets.map((row) => row.id))
  const edited = new Map<string, SessionRecord>()
  const counts = new Map<string, number>()
  const guards = new Map<string, BodyGuard>()
  const aliases: SessionRecord[] = []
  const pending: string[] = []
  function collect(rows: SessionRecord[]) {
    for (const row of rows) {
      if (!wanted.has(row.id)) continue
      if (row.rawContent) {
        counts.set(row.id, row.rawContent.messages.length)
        guards.set(row.id, bodyGuard(row.rawContent))
      }
      if (hasLogEdits(row)) edited.set(row.id, row)
    }
    aliases.push(...moduleAliasSources(rows))
  }
  const cached = snapshot.records.filter((row) => {
    if (!modules.has(row.moduleId)) return false
    if (!source?.deferred.has(row.id)) return true
    pending.push(row.id)
    return false
  })
  collect(cached)
  if (source) {
    for (let i = 0; i < pending.length; i += 8) {
      const ids = pending.slice(i, i + 8)
      const content = await source.read(ids)
      mergeRecordContent(snapshot, content, ids)
      collect(content.records)
    }
  }
  return { edited, counts, guards, aliases: moduleAliasSources(aliases) }
}

/**
 * Android 十二个在途场次、最多两份展开正文与单通道上传，一次原子提交完整批次。
 * 第三个后台租约仅用于交叠压缩候选上传；未压缩候选一直持有展开名额。
 * 原生网络池最多六路；处理中的两场不会让后续下载空等。
 * @param port - 保留授权、来源、分段摘要及 CAS 校验的原生接口。
 * @param snapshot - 当前版本的完整关联元数据；不上传其他场次的旧正文。
 * @param ids - 需要检测的目标标识，手动场次不请求网络。
 * @param expectedRevision - 用户开始检测时的版本，保存时仍须匹配。
 * @param onResult - 单场成功暂存后的无正文进度回调，不表示最终提交。
 * @param onProgress - 批次进度通知，失败也计入已处理数量。
 * @returns 全部目标元数据及最终提交版本；异常等待在途任务收尾后取消批次。
 */
export async function stagedFetch(
  port: LogbookPort,
  snapshot: MobileSnapshot,
  ids: string[],
  expectedRevision: number,
  onResult: (record: SessionRecord) => void,
  onProgress: (progress: FetchProgress) => void,
  previous?: PreviousBodies,
  control: FetchControl = {}
) {
  const preserved = new Set<string>()
  const active = () => checkFetchActive(control.signal)
  active()
  const wanted = new Set(ids)
  const targets = snapshot.records
    .filter((r) => wanted.has(r.id) && r.sourceType === 'online')
    .map(({ rawContent, manualContent, ...metadata }) => metadata)
  if (!targets.length) return { fetched: [], saved: undefined, preserved }
  if (
    !port.beginFetchBatch ||
    !port.stageFetchResult ||
    !port.finishFetchBatch ||
    !port.cancelFetchBatch ||
    !port.beginSnapshotEdit ||
    !port.appendSnapshotEdit ||
    !port.cancelSnapshotEdit
  )
    throw new Error('批量暂存接口不可用。')
  const { edited, aliases, counts, guards } = await collectFetchChanges(snapshot, targets, previous)
  active()
  const batch = await port.beginFetchBatch({ ids: targets.map((r) => r.id), expectedRevision })
  const losslessTransfer = typeof port.appendSnapshotEditEncoded === 'function'
  const available: FetchWorkerChannel[] = losslessTransfer
    ? ['fetch-0', 'fetch-1', 'fetch-2']
    : ['fetch-0', 'fetch-1']
  const waiting: Array<(channel: FetchWorkerChannel) => void> = []
  let expandedSlots = 2
  const waitingExpansion: Array<() => void> = []
  /** @returns 展开正文名额；上传中的未压缩字节仍占用此名额。 */
  async function acquireExpansion(): Promise<void> {
    if (expandedSlots > 0) {
      expandedSlots--
      return
    }
    await new Promise<void>((resolve) => waitingExpansion.push(resolve))
  }
  /** @returns 无；只有压缩字节已独立保留或整个租约释放后才交还展开名额。 */
  function releaseExpansion(): void {
    const next = waitingExpansion.shift()
    if (next) next()
    else expandedSlots++
  }
  /** @returns 空闲租约通道；持有到完整上传和清理结束，不与其他租约混用。 */
  async function acquireChannel(): Promise<FetchWorkerChannel> {
    return available.shift() ?? new Promise((resolve) => waiting.push(resolve))
  }
  /** @param channel - 已完成清理的正文槽位。 @returns 无；按等待顺序交给下一场。 */
  function releaseChannel(channel: FetchWorkerChannel): void {
    const next = waiting.shift()
    if (next) next(channel)
    else available.push(channel)
  }
  let queue = Promise.resolve()
  let committed = false
  let unsupported = false
  try {
    const fetched = await fetchRecords(port, targets, {
      concurrency: control.signal && targets.length <= 6 ? 4 : 12,
      signal: control.signal,
      onResult,
      onProgress,
      releaseBodies: true,
      async fetchAndStage(record) {
        const response = await requestRecord(port, record)
        active()
        const channel = await acquireChannel()
        let prepared: Awaited<ReturnType<typeof prepareFetchUploadInBackground>> | undefined
        let expansionHeld = false
        try {
          await acquireExpansion()
          expansionHeld = true
          active()
          const prepare = (allowMedia = false, approvedDifference?: string) =>
            prepareFetchUploadInBackground(
              snapshot,
              response.record,
              response.text,
              channel,
              losslessTransfer,
              edited.get(record.id),
              aliases.filter((source) => source.moduleId === record.moduleId),
              counts.get(record.id),
              guards.get(record.id),
              allowMedia, approvedDifference
            )
          prepared = await prepare()
          active()
          const warning = prepared.record.lastError
          const accepted = warning === mediaChange
            ? await control.confirmMedia?.(record.name)
            : targets.length === 1 && !control.signal && isSourceDifference(warning) &&
              await control.confirmDifference?.(record.name, warning)
          if (accepted) {
            active()
            await closeUploadInBackground(prepared.id, channel)
            prepared = undefined
            // Revalidate the very same response. A new fetch needs its own decision.
            prepared = await prepare(warning === mediaChange, warning)
          }
          active()
          const ready = prepared
          if (losslessTransfer && ready.keepsOriginalBytes === false) {
            releaseExpansion()
            expansionHeld = false
          }
          // 原生仍只有一份活动上传；后台下一场的完整校验不必等待磁盘暂存完成。
          const task = queue.then(async () => {
            let upload: { id: string } | undefined
            try {
              active()
              upload = await port.beginSnapshotEdit!({
                expectedRevision,
                bytes: ready.bytes,
                sha256: ready.sha256
              })
              for (let index = 0; index < ready.count; index++) {
                active()
                if (losslessTransfer) {
                  const part = await uploadTransferInBackground(ready.id, index, channel)
                  await port.appendSnapshotEditEncoded!({ id: upload.id, index, ...part })
                } else {
                  const base64 = await uploadChunkInBackground(ready.id, index, channel)
                  await port.appendSnapshotEdit!({ id: upload.id, index, base64 })
                }
              }
              active()
              const preserveRecord = ready.record.status !== 'valid' && !!counts.get(record.id)
              const receipt = await port.stageFetchResult!({
                batchId: batch.id,
                id: upload.id,
                preserveRecord
              })
              if (preserveRecord) {
                preserved.add(record.id)
                if (!receipt?.preserved) unsupported = true
              }
              return ready.record
            } finally {
              if (upload) await port.cancelSnapshotEdit!({ id: upload.id })
            }
          })
          queue = task.then(
            () => {},
            () => {}
          )
          return await task
        } finally {
          try {
            if (prepared) await closeUploadInBackground(prepared.id, channel)
          } finally {
            if (expansionHeld) releaseExpansion()
            releaseChannel(channel)
          }
        }
      }
    })
    active()
    if (preserved.size === targets.length) return { fetched, saved: undefined, preserved }
    if (unsupported) throw new Error('当前原生版本无法安全跳过失败项，本批未保存。请单独重试成功场次。')
    control.onCommitting?.()
    const saved = await port.finishFetchBatch({ id: batch.id })
    committed = true
    return { fetched, saved, preserved }
  } finally {
    // 原生完成提交已释放批次；不要让额外清理请求掩盖已保存的revision。
    if (!committed) await port.cancelFetchBatch({ id: batch.id })
  }
}
