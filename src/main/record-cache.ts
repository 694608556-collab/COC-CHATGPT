import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { SessionRecord } from '../shared/types'
import { AppError } from '../shared/errors'
import type { AppRepository } from './repository'
import { sameSeaLog } from '../shared/sea-source'

const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
function encoded(record: SessionRecord) {
  if (!record.cacheSourceUrl || !record.rawContent?.messages.length) throw new Error('无有效缓存来源')
  return Buffer.from(
    JSON.stringify({ sourceUrl: record.cacheSourceUrl, fetchedAt: record.fetchedAt, log: record.rawContent })
  )
}
export function cachePath(root: string, id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('场次标识无效')
  return path.join(root, 'records', id, 'raw.json')
}
export const cacheDeferred = '正文已保存，磁盘缓存暂未同步，将在下次启动时重试。'

/** Staging never touches raw.json. A failed SQLite commit or stale request discards only its own file. */
export class RecordCache {
  private temp?: string
  private checksum?: string
  constructor(
    private readonly root: string,
    private readonly repo: AppRepository
  ) {}

  /** Only resync an existing, application-owned cache for this same source.
   * The pre-restore snapshot is also the verified ownership reference. Never
   * refill cleared caches, follow a link, or overwrite an unrecognized file. */
  stageRestore(before: SessionRecord | undefined, saved: SessionRecord): string | undefined {
    if (!before || before.id !== saved.id || !/^[a-zA-Z0-9_-]+$/.test(saved.id) ||
        !sameSeaLog(before.link, saved.link)) return
    for (const row of [before, saved]) {
      if (row.sourceType !== 'online' || !row.rawContent?.messages.length ||
          !row.link || row.cacheSourceUrl !== row.link || row.rawContent.sourceUrl !== row.link) return
    }
    const file = cachePath(this.root, saved.id)
    for (const dir of [this.root, path.join(this.root, 'records'), path.dirname(file)]) {
      const st = fs.lstatSync(dir, { throwIfNoEntry: false })
      if (!st?.isDirectory() || st.isSymbolicLink()) return
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return
    const expected = encoded(before)
    if (stat.size !== expected.length || !fs.readFileSync(file).equals(expected) || encoded(saved).equals(expected)) return
    return this.stage(saved)
  }

  stage(saved: SessionRecord) {
    try {
      const bytes = encoded(saved)
      const directory = path.dirname(cachePath(this.root, saved.id))
      fs.mkdirSync(directory, { recursive: true })
      const temp = path.join(directory, 'raw.' + randomUUID() + '.tmp')
      const fd = fs.openSync(temp, 'wx')
      this.temp = temp
      try {
        fs.writeFileSync(fd, bytes)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      if (!fs.readFileSync(temp).equals(bytes)) throw new Error('校验失败')
      this.checksum = digest(bytes)
      return this.checksum
    } catch {
      this.discard()
      throw new AppError(
        'CACHE_STAGE_FAILED',
        'DATA',
        '缓存暂存失败，请检查可用空间与目录权限。已保留原记录。'
      )
    }
  }
  discard() {
    if (!this.temp) return
    try {
      fs.unlinkSync(this.temp)
    } catch {
      /* Uncommitted files are never read. */
    }
    this.temp = undefined
  }
  publish(saved: SessionRecord, revision = saved.updatedAt) {
    try {
      const destination = cachePath(this.root, saved.id)
      if (!this.temp) throw new Error('未暂存')
      fs.renameSync(this.temp, destination)
      this.temp = undefined
      if (digest(fs.readFileSync(destination)) !== this.checksum) throw new Error('缓存回读失败')
      this.repo.finishCache(saved.id, revision)
      return true
    } catch {
      this.discard()
      return false
    }
  }
  /** Only unfinished records, never a full-library scan. SQLite is always authoritative. */
  recover(): number {
    let failed = 0
    for (const job of this.repo.pendingCaches()) {
      try {
        const row = this.repo.findRecord(job.id)
        if (
          !row.rawContent?.messages.length ||
          !row.cacheSourceUrl ||
          row.sourceType !== 'online' ||
          row.link !== row.cacheSourceUrl ||
          row.rawContent.sourceUrl !== row.cacheSourceUrl
        ) {
          this.repo.finishCache(job.id, job.revision)
          continue
        }
        const checksum = this.stage(row)
        if (row.updatedAt === job.revision && checksum !== job.digest) throw new Error('版本不符')
        if (!this.publish(row, job.revision)) failed++
      } catch {
        this.discard()
        failed++
      }
    }
    return failed
  }
}
