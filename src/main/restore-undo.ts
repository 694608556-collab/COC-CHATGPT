import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isPathInside } from '../shared/safe-path'
import type { AppRepository } from './repository'

// Retain exact identity, not just a path or a filename pattern. No directory scans.
type Content = { size: number; sha256: string; mtime?: string }
interface Entry {
  root: string
  relative: string
  identity?: string
  tagged?: Content
  final?: Content
}

const identity = (stat: fs.BigIntStats) => [stat.dev, stat.ino, stat.birthtimeNs].join('/')
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// Use positional reads so the same descriptor can be verified before and after truncation.
function matches(fd: number, expected: Content): boolean {
  const info = fs.fstatSync(fd, { bigint: true })
  if (Number(info.size) !== expected.size || (expected.mtime && String(info.mtimeNs) !== expected.mtime))
    return false
  const digest = createHash('sha256')
  const chunk = Buffer.allocUnsafe(65536)
  for (let offset = 0; offset < expected.size;) {
    const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, expected.size - offset), offset)
    if (!count) return false
    digest.update(chunk.subarray(0, count))
    offset += count
  }
  return digest.digest('hex') === expected.sha256
}

function unchangedParents(file: string): boolean {
  const parent = path.dirname(file)
  if (parent === file) return true
  if (!unchangedParents(parent)) return false
  const info = fs.lstatSync(parent, { throwIfNoEntry: false })
  return !info || (info.isDirectory() && !info.isSymbolicLink())
}

const pathKey = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file

function undo(entry: Entry, registered?: ReadonlySet<string>): boolean {
  const { root, relative, tagged, final } = entry
  if (!path.isAbsolute(root) || path.resolve(root) !== root || path.isAbsolute(relative) ||
      relative.includes(':') || relative.split(/[\\/]/).some(part => part === '..' || part === '.')) return false
  const file = path.resolve(root, relative)
  if (((tagged || final) && file === root) || !isPathInside(root, file) || !unchangedParents(file)) return false
  if (registered?.has(pathKey(file))) return false
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat) return true
  if (stat.isSymbolicLink() || stat.ino === 0n || (entry.identity && identity(stat) !== entry.identity)) return false
  if (!entry.identity && !tagged) return false
  if (!tagged && !final) {
    if (!stat.isDirectory()) return false
    try {
      fs.rmdirSync(file) // Empty, operation-created directories only.
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
    return true
  }
  if (!stat.isFile() || stat.nlink !== 1n) return false
  const fd = fs.openSync(file, 'r')
  try {
    if (identity(fs.fstatSync(fd, { bigint: true })) !== identity(stat)) return false
    // Before file identity is known, only the unpredictable 256-bit tagged copy is ours.
    if (!(tagged && matches(fd, tagged)) && !(entry.identity && final && matches(fd, final))) return false
  } finally {
    fs.closeSync(fd)
  }
  if (!unchangedParents(file) || identity(fs.lstatSync(file, { bigint: true })) !== identity(stat)) return false
  fs.unlinkSync(file)
  return true
}

function rollback(
  repository: AppRepository, operation: string | undefined, entries: readonly string[], registered?: ReadonlySet<string>
): boolean {
  let complete = true
  let retry = false
  for (const row of entries) {
    try {
      // A changed file belongs to the user now. Do not revisit it on later starts.
      if (!undo(JSON.parse(row) as Entry, registered)) complete = false
    } catch (error) {
      complete = false
      if ((error as NodeJS.ErrnoException).code) retry = true
    }
  }
  if (operation && !retry) {
    try {
      repository.finishRestoreFiles(operation)
    } catch {
      complete = false
    }
  }
  return complete
}

/** SQLite is FULL synchronous. Once published, the undo list is retired in the
 * very same commit as archive_entries and notes. A killed writer leaves either
 * that commit or the old snapshot with the list, never a commit plus the list. */
export class RestoreUndo {
  private readonly id = randomUUID()
  private readonly rows: Entry[] = []
  private readonly dirty = new Set<number>()
  private saved = false

  constructor(private readonly repository: AppRepository, private readonly roots: readonly string[]) {}

  get operation(): string | undefined {
    return this.saved ? this.id : undefined
  }

  private add(row: Entry): number {
    const slot = this.rows.push(row) - 1
    this.dirty.add(slot)
    return slot
  }

  trackDirectory(file: string): void {
    const root = this.roots.find(candidate => isPathInside(candidate, file))
    if (!root) return // Never remove ancestor directories above the selected root.
    const stat = fs.lstatSync(file, { bigint: true })
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('附件目录已变化。')
    this.add({ root, relative: path.relative(root, file), identity: identity(stat) })
  }

  // COPYFILE_EXCL supports volumes without hard links. Before the target can
  // appear, persist a digest including a fresh random suffix unique to this copy.
  planCopy(temporary: string, target: string, bytes: Buffer, tag: Buffer): number {
    const root = this.roots.find(candidate => isPathInside(candidate, target))
    if (!root || !isPathInside(root, temporary)) throw new Error('附件不在恢复目录内。')
    const stat = fs.lstatSync(temporary, { bigint: true })
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('暂存附件已变化。')
    const tagged = {
      size: bytes.length + tag.length,
      sha256: createHash('sha256').update(bytes).update(tag).digest('hex')
    }
    this.add({ root, relative: path.relative(root, temporary), identity: identity(stat), tagged })
    return this.add({
      root, relative: path.relative(root, target), tagged, final: { size: bytes.length, sha256: hash(bytes) }
    })
  }

  sealCopy(slot: number): void {
    const row = this.rows[slot]!
    const target = path.resolve(row.root, row.relative)
    if (!row.tagged || !row.final || !unchangedParents(target)) throw new Error('恢复附件目录已变化。')
    const stat = fs.lstatSync(target, { bigint: true })
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw new Error('恢复附件已变化。')
    const fd = fs.openSync(target, 'r+')
    try {
      if (identity(fs.fstatSync(fd, { bigint: true })) !== identity(stat) || !matches(fd, row.tagged))
        throw new Error('恢复附件校验失败。')
      // Both forms are recoverable across the truncate, including its mtime change.
      row.identity = identity(stat)
      this.dirty.add(slot)
      this.flush()
      fs.ftruncateSync(fd, row.final.size)
      fs.fsyncSync(fd)
      if (!matches(fd, row.final) || !unchangedParents(target) ||
          identity(fs.lstatSync(target, { bigint: true })) !== row.identity)
        throw new Error('最终附件校验失败。')
      row.final.mtime = String(fs.fstatSync(fd, { bigint: true }).mtimeNs)
      delete row.tagged
      this.dirty.add(slot)
    } finally {
      fs.closeSync(fd)
    }
  }

  flush(): void {
    if (!this.dirty.size) return
    this.repository.journalRestoreFiles(this.id,
      [...this.dirty].map(slot => ({ slot, entry: JSON.stringify(this.rows[slot]) })))
    this.saved = true
    this.dirty.clear()
  }

  rollback(): boolean {
    return rollback(this.repository, this.operation, this.rows.map(row => JSON.stringify(row)).reverse())
  }

  static recover(repository: AppRepository, dataDirectory: string): void {
    const jobs = new Map<string, string[]>()
    for (const { operation, entry } of repository.pendingRestoreFiles()) {
      const entries = jobs.get(operation) ?? []
      entries.push(entry)
      jobs.set(operation, entries)
    }
    if (!jobs.size) return
    // A locked item may have been adopted by a later operation while awaiting retry.
    const paths = repository.registeredRestorePaths()
    const registered = new Set([
      ...paths.archives.map(file => pathKey(path.resolve(file))),
      ...paths.notes.map(file => pathKey(path.resolve(dataDirectory, file)))
    ])
    for (const [operation, entries] of jobs) {
      if (!rollback(repository, operation, entries, registered))
        console.warn('中断恢复留下的附件已变化或被占用，已保留，未强制清理。')
    }
  }
}
