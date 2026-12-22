import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ZipArchive } from 'archiver'
import * as unzipper from 'unzipper'
import { z } from 'zod'
import { AppError } from '../shared/errors'
import { isPathInside, nextAvailableName, sanitizeWindowsName } from '../shared/safe-path'
import type { AppSnapshot, ArchiveEntry, NoteRecord } from '../shared/types'
import type { AppRepository } from './repository'
import { RecordCache } from './record-cache'
import { RestoreUndo } from './restore-undo'
import { backupPayload, writeBackupFile } from './backup-json'

export interface BackupManifestEntry {
  archivePath: string
  zipPath: string
  size: number
  hash: string
}

export interface BackupPayload {
  schemaVersion: 1 | 2
  messageContent?: 'normalized-v1'
  resources?: AppSnapshot['resources']
  exportedAt: string
  modules: AppSnapshot['modules']
  records: AppSnapshot['records']
  characters: AppSnapshot['characters']
  settings: AppSnapshot['settings']
  importMappings: AppSnapshot['importMappings']
  archiveEntries: ArchiveEntry[]
  notes?: NoteRecord[]
  manifest?: BackupManifestEntry[]
  noteImages?: BackupManifestEntry[]
}

export interface BackupResult {
  path: string
  format: 'json' | 'zip'
  size: number
}

export interface BackupPreview {
  token: string
  format: 'json' | 'zip'
  exportedAt: string
  modules: number
  records: number
  characters: number
  archiveFiles: number
  archiveBytes: number
  warnings: string[]
}

interface PendingRestore {
  payload: BackupPayload
  archiveFiles: Map<string, Buffer>
}

// 旧版仅存可重建缓存，1.1 起校订、删除和模组称呼也属于正文，恢复前检查结构。
const savedLog = z.object({
  parserVersion: z.number(),
  sourceUrl: z.string().optional(),
  title: z.string().optional(),
  responseHash: z.string().optional(),
  messages: z.array(z.object({
    id: z.string(),
    order: z.number(),
    timestamp: z.string().optional(),
    displayName: z.string(),
    platformAccount: z.string().optional(),
    text: z.string(),
    type: z.string(),
    isDiceCommand: z.boolean(),
    isOffTopic: z.boolean(),
    images: z.array(z.object({ url: z.string(), alt: z.string().optional() })),
    raw: z.unknown().optional()
  }))
})

function timestamp(): string {
  const date = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function safeZipPath(value: string): boolean {
  return Boolean(value) && !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..')
}

/** The database has its own transaction. Each file is prepared beside its destination,
 * published exclusively, and kept on this operation's rollback list until SQL commits. */
class RestoreFiles {
  private readonly files: { target: string; temporary: string; bytes: Buffer }[] = []
  private readonly existing = new Map<string, string[]>()
  private readonly directories = new Set<string>()

  constructor(private readonly undo: RestoreUndo) {}

  private checkDirectory(directory: string): void {
    if (this.directories.has(directory)) return
    const parent = path.dirname(directory)
    if (parent !== directory) this.checkDirectory(parent)
    const item = fs.lstatSync(directory, { throwIfNoEntry: false })
    if (item && (!item.isDirectory() || item.isSymbolicLink()))
      throw new Error('附件目录被其他文件或链接占用。')
    this.directories.add(directory)
  }

  plan(directory: string, name: string, bytes: Buffer): string {
    this.checkDirectory(directory)
    const key = directory.toLocaleLowerCase()
    let taken = this.existing.get(key)
    if (!taken) {
      taken = fs.existsSync(directory) ? fs.readdirSync(directory) : []
      this.existing.set(key, taken)
    }
    const ext = path.extname(name)
    if (ext && sanitizeWindowsName(ext) !== ext)
      throw new Error('附件扩展名无效。')
    const filename = nextAvailableName(taken, sanitizeWindowsName(path.basename(name, ext)) + ext)
    taken.push(filename)
    const target = path.join(directory, filename)
    const temporary = path.join(directory, '.coc-restore-' + randomUUID() + '.tmp')
    this.files.push({ target, temporary, bytes })
    return target
  }

  publish(): void {
    // Validate every parent before staging; never recursively remove a directory.
    for (const directory of this.directories) {
      const item = fs.lstatSync(directory, { throwIfNoEntry: false })
      if (!item) {
        fs.mkdirSync(directory)
        this.undo.trackDirectory(directory)
      } else if (!item.isDirectory() || item.isSymbolicLink()) {
        throw new Error('附件目录已变化，请重新选择。')
      }
    }
    const copies = []
    for (const { temporary, target, bytes } of this.files) {
      const tag = randomBytes(32)
      const fd = fs.openSync(temporary, 'wx')
      try {
        fs.writeFileSync(fd, bytes)
        fs.writeFileSync(fd, tag)
        fs.fsyncSync(fd)
      } catch (error) {
        fs.closeSync(fd)
        fs.unlinkSync(temporary)
        throw error
      }
      fs.closeSync(fd)
      copies.push({ temporary, target, slot: this.undo.planCopy(temporary, target, bytes, tag) })
    }
    this.undo.flush()
    for (const { temporary, target, slot } of copies) {
      // A file can appear after preflight. rename() would replace it on some platforms.
      fs.copyFileSync(temporary, target, fs.constants.COPYFILE_EXCL)
      this.undo.sealCopy(slot)
      fs.unlinkSync(temporary)
    }
    this.undo.flush()
  }
}

export class BackupService {
  private readonly pending = new Map<string, PendingRestore>()
  private automaticTimer: NodeJS.Timeout | undefined
  private idlePending = false
  private automaticBackupRunning?: Promise<BackupResult>
  private automaticBackupQueued = false

  constructor(
    private readonly repository: AppRepository,
    private readonly dataDirectory: string,
    private readonly cacheDirectory: string,
    private readonly writeAutomatic?: (target: string) => Promise<BackupResult>
  ) {
    RestoreUndo.recover(repository, dataDirectory)
  }

  startAutomaticBackups(): void {
    this.stopAutomaticBackups()
    const settings = this.repository.getSettings().autoBackup
    if (!settings.enabled || settings.interval === 'idle') return
    const dayMs = 24 * 60 * 60 * 1000
    const intervalMs = settings.interval === 'daily' ? dayMs : 7 * dayMs
    this.automaticTimer = setInterval(() => {
      void this.createAutomaticBackup().catch(() => undefined)
    }, intervalMs)
    this.automaticTimer.unref()
  }

  refreshAutomaticBackups(): void {
    this.startAutomaticBackups()
  }

  stopAutomaticBackups(): void {
    this.idlePending = false
    if (this.automaticTimer) clearTimeout(this.automaticTimer)
    this.automaticTimer = undefined
  }

  queueAutomaticBackup(delayMs = 1500): void {
    const settings = this.repository.getSettings().autoBackup
    if (!settings.enabled) {
      this.stopAutomaticBackups()
      return
    }
    if (settings.interval !== 'idle') return
    if (this.automaticTimer) clearTimeout(this.automaticTimer)
    this.idlePending = true
    this.automaticTimer = setTimeout(() => {
      this.idlePending = false
      this.automaticTimer = undefined
      void this.createAutomaticBackup().catch(() => undefined)
    }, delayMs)
    this.automaticTimer.unref()
  }

  /** Concurrent edits during a long write must make it into a subsequent backup. */
  async createAutomaticBackup(): Promise<BackupResult | undefined> {
    if (!this.repository.getSettings().autoBackup.enabled) return undefined
    if (this.automaticBackupRunning) {
      this.automaticBackupQueued = true
      return this.automaticBackupRunning
    }
    const run = async (): Promise<BackupResult> => {
      const destination = path.join(this.dataDirectory, 'auto-backups')
      fs.mkdirSync(destination, { recursive: true })
      let result: BackupResult
      do {
        this.automaticBackupQueued = false
        result = await (this.writeAutomatic
          ? this.writeAutomatic(this.nextFile(destination, `coc-backup-${timestamp()}.json`))
          : this.createBackup(false, destination))
        const settings = this.repository.getSettings().autoBackup
        this.pruneAutomaticBackups(settings.retention)
        if (!settings.enabled) break
      } while (this.automaticBackupQueued)
      return result
    }
    this.automaticBackupRunning = run()
    try {
      return await this.automaticBackupRunning
    } finally {
      this.automaticBackupRunning = undefined
    }
  }

  /** Flush the last edit on quit, without firing periodic timers early.
   * createAutomaticBackup coalesces edits made while a previous snapshot is writing. */
  finishAutomaticBackups(): Promise<BackupResult | undefined> | undefined {
    const flush = this.idlePending
    this.stopAutomaticBackups()
    return flush ? this.createAutomaticBackup() : this.automaticBackupRunning
  }

  /** Wait for the atomic file rename before the main process exits. */
  pendingAutomaticBackup(): Promise<BackupResult> | undefined {
    return this.automaticBackupRunning
  }

  async createBackup(
    includeArchives: boolean,
    destinationDirectory = path.join(this.dataDirectory, 'backups')
  ): Promise<BackupResult> {
    fs.mkdirSync(destinationDirectory, { recursive: true })
    const payload = this.createPayload(includeArchives)
    const extension = includeArchives ? 'zip' : 'json'
    const destination = this.nextFile(destinationDirectory, `coc-backup-${timestamp()}.${extension}`)
    return writeBackupFile(destination, payload, includeArchives
      ? (temporary) => this.writeZip(temporary, payload)
      : undefined)
  }

  async previewBackup(filePath: string): Promise<BackupPreview> {
    const extension = path.extname(filePath).toLowerCase()
    const prepared =
      extension === '.json'
        ? this.readJson(filePath)
        : extension === '.zip'
          ? await this.readZip(filePath)
          : undefined
    if (!prepared) throw new AppError('BACKUP_TYPE_INVALID', 'BACKUP', '只支持 JSON 或 ZIP 备份文件。')
    const { payload, archiveFiles } = prepared
    this.validatePayload(payload)
    const token = randomUUID()
    this.pending.set(token, prepared)
    const warnings: string[] = []
    if (!payload.messageContent && payload.records.some((record) => record.rawContent))
      warnings.push('备份包含可重建缓存；恢复时会忽略缓存正文。')
    if (!archiveFiles.size && payload.archiveEntries.length)
      warnings.push('此备份未包含归档文件，仅恢复数据登记。')
    return {
      token,
      format: extension === '.zip' ? 'zip' : 'json',
      exportedAt: payload.exportedAt,
      modules: payload.modules.length,
      records: payload.records.length,
      characters: payload.characters.length,
      archiveFiles: archiveFiles.size,
      archiveBytes: Array.from(archiveFiles.values()).reduce((sum, value) => sum + value.length, 0),
      warnings
    }
  }

  restore(token: string, options: { restoreSettings: boolean; archiveDirectory?: string }): void {
    const prepared = this.pending.get(token)
    if (!prepared) throw new AppError('RESTORE_EXPIRED', 'BACKUP', '恢复预览已过期，请重新选择备份。')
    const targetArchive = path.resolve(
      options.archiveDirectory ?? this.repository.getSettings().archiveDirectory
    )
    const previous = this.createPayload(false)
    const currentSafety = this.createSafetyBackup(previous)
    const undo = new RestoreUndo(this.repository, [targetArchive, path.resolve(this.dataDirectory, 'notes')])
    const files = new RestoreFiles(undo)
    let submitted: string | undefined
    const pending: { cache: RecordCache; record: AppSnapshot['records'][number] }[] = []
    try {
      const snapshot = structuredClone(prepared.payload) as AppSnapshot
      if (!prepared.payload.messageContent) {
        snapshot.records = snapshot.records.map((record) => ({
          ...record, rawContent: undefined, fetchedAt: undefined, cacheSourceUrl: undefined
        }))
      }
      snapshot.archiveEntries = this.restoreArchives(prepared.payload, prepared.archiveFiles, targetArchive, files)
      this.restoreNoteImages(snapshot.notes ?? [], prepared, files)
      const prior = new Map(previous.records.map((record) => [record.id, record]))
      const cacheDigests = new Map<string, string>()
      for (const record of snapshot.records) {
        const cache = new RecordCache(this.cacheDirectory, this.repository)
        const digest = cache.stageRestore(prior.get(record.id), record)
        if (digest) {
          pending.push({ cache, record })
          cacheDigests.set(record.id, digest)
        }
      }
      files.publish()
      submitted = undo.operation
      this.repository.replaceFromBackup(snapshot, {
        restoreSettings: options.restoreSettings,
        archiveDirectory: targetArchive,
        cacheDigests,
        restoreOperation: submitted
      })
    } catch (error) {
      // Even if the caller observes an exception after COMMIT, never delete
      // committed attachments. If SQLite is unreachable defer cleanup to startup.
      if (!submitted || this.repository.pendingRestoreFiles().some(row => row.operation === submitted)) {
        for (const job of pending) job.cache.discard()
        const cleaned = undo.rollback()
        throw new AppError(
          'RESTORE_FAILED',
          'BACKUP',
          `恢复失败。${cleaned ? '' : '部分新附件已变化或被占用，请核对归档目录。'}安全副本位于 ${currentSafety}`,
          false,
          error
        )
      }
    }
    this.pending.delete(token)
    // The DB and repair queue are durable. A locked destination can be
    // retried at startup and must not roll back the restored attachments.
    for (const job of pending) job.cache.publish(job.record)
  }

  cacheStats(): { bytes: number; files: number } {
    if (!fs.existsSync(this.cacheDirectory)) return { bytes: 0, files: 0 }
    const entries = this.walk(this.cacheDirectory)
    return { bytes: entries.reduce((sum, file) => sum + fs.statSync(file).size, 0), files: entries.length }
  }

  clearCache(): { bytes: number; files: number } {
    const stats = this.cacheStats()
    if (fs.existsSync(this.cacheDirectory)) fs.rmSync(this.cacheDirectory, { recursive: true, force: true })
    return stats
  }

  clearBusinessData(options: {
    resetSettings: boolean
    clearMappings: boolean
    deleteRegisteredArchives: boolean
  }): number {
    const snapshot = this.repository.snapshot()
    let deleted = 0
    if (options.deleteRegisteredArchives) {
      const root = path.resolve(snapshot.settings.archiveDirectory)
      for (const entry of snapshot.archiveEntries) {
        const candidate = path.resolve(entry.path)
        if (!isPathInside(root, candidate) || !fs.existsSync(candidate)) continue
        fs.unlinkSync(candidate)
        deleted += 1
      }
    }
    this.repository.clearBusinessData(options)
    return deleted
  }

  private createPayload(includeArchives: boolean): BackupPayload {
    const snapshot = this.repository.snapshot()
    const payload = backupPayload(snapshot, includeArchives)
    if (includeArchives) {
      payload.manifest = this.manifestFor(path.resolve(snapshot.settings.archiveDirectory), snapshot.archiveEntries)
      payload.noteImages = this.noteImageManifest(snapshot.notes)
    }
    return payload
  }

  private manifestFor(root: string, entries: ArchiveEntry[]): BackupManifestEntry[] {
    return entries.flatMap((entry) => {
      const candidate = path.resolve(entry.path)
      if (!isPathInside(root, candidate) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile())
        return []
      const bytes = fs.readFileSync(candidate)
      const relative = path.relative(root, candidate)
      return [
        {
          archivePath: relative,
          zipPath: `archives/${relative.replaceAll('\\', '/')}`,
          size: bytes.length,
          hash: sha256(bytes)
        }
      ]
    })
  }

  private noteImageManifest(notes: NoteRecord[]): BackupManifestEntry[] {
    const seen = new Set<string>()
    return notes.flatMap((note) =>
      note.images.flatMap((image) => {
        if (seen.has(image.path)) return []
        const candidate = path.resolve(this.dataDirectory, image.path)
        if (!isPathInside(this.dataDirectory, candidate) || !fs.existsSync(candidate)) return []
        seen.add(image.path)
        const bytes = fs.readFileSync(candidate)
        return [
          {
            archivePath: image.path,
            zipPath: image.path.replaceAll('\\', '/'),
            size: bytes.length,
            hash: sha256(bytes)
          }
        ]
      })
    )
  }

  private writeZip(destination: string, payload: BackupPayload): Promise<void> {
    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(destination)
      const archive = new ZipArchive({ zlib: { level: 9 } })
      output.once('close', resolve)
      output.once('error', reject)
      archive.once('error', reject)
      archive.pipe(output)
      archive.append(JSON.stringify(payload, null, 2), { name: 'backup.json' })
      const root = path.resolve(this.repository.getSettings().archiveDirectory)
      for (const item of payload.manifest ?? []) {
        const candidate = path.resolve(root, item.archivePath)
        if (isPathInside(root, candidate) && fs.existsSync(candidate))
          archive.file(candidate, { name: item.zipPath })
      }
      for (const item of payload.noteImages ?? []) {
        const candidate = path.resolve(this.dataDirectory, item.archivePath)
        if (isPathInside(this.dataDirectory, candidate) && fs.existsSync(candidate))
          archive.file(candidate, { name: item.zipPath })
      }
      void archive.finalize()
    })
  }

  private readJson(filePath: string): PendingRestore {
    const payload = JSON.parse(fs.readFileSync(filePath, 'utf8')) as BackupPayload
    return { payload, archiveFiles: new Map() }
  }

  private async readZip(filePath: string): Promise<PendingRestore> {
    const directory = await unzipper.Open.buffer(fs.readFileSync(filePath))
    const backup = directory.files.find((file) => file.path === 'backup.json')
    if (!backup) throw new AppError('BACKUP_ZIP_DATA_MISSING', 'BACKUP', 'ZIP 备份中缺少 backup.json。')
    const payload = JSON.parse((await backup.buffer()).toString('utf8')) as BackupPayload
    const archiveFiles = new Map<string, Buffer>()
    for (const file of directory.files) {
      if (file.type !== 'File') continue
      if (!file.path.startsWith('archives/') && !file.path.startsWith('notes/')) continue
      if (!safeZipPath(file.path))
        throw new AppError('BACKUP_ZIP_PATH_INVALID', 'BACKUP', 'ZIP 内含不安全路径。')
      archiveFiles.set(file.path, await file.buffer())
    }
    return { payload, archiveFiles }
  }

  private restoreArchives(
    payload: BackupPayload,
    files: Map<string, Buffer>,
    target: string,
    plan: RestoreFiles
  ): ArchiveEntry[] {
    const manifest = new Map((payload.manifest ?? []).map((item) => [item.archivePath, item]))
    return payload.archiveEntries.map((entry) => {
      const manifestItem = manifest.get(entry.path)
      const bytes = manifestItem ? files.get(manifestItem.zipPath) : undefined
      if (!manifestItem || !safeZipPath(entry.path)) {
        return { ...entry, path: entry.path, exists: false }
      }
      if (!bytes || bytes.length !== manifestItem.size || sha256(bytes) !== manifestItem.hash)
        throw new Error('备份包含缺失或校验失败的归档附件。')
      const requested = path.resolve(target, entry.path)
      if (requested === target || !isPathInside(target, requested)) return { ...entry, exists: false }
      const destination = plan.plan(path.dirname(requested), path.basename(requested), bytes)
      return { ...entry, path: destination, size: bytes.length, hash: manifestItem.hash, exists: true }
    })
  }

  private restoreNoteImages(notes: NoteRecord[], prepared: PendingRestore, plan: RestoreFiles): void {
    const directory = path.join(this.dataDirectory, 'notes')
    const manifest = new Map((prepared.payload.noteImages ?? []).map((item) => [item.zipPath, item]))
    const mapped = new Map<string, string>()
    for (const note of notes) {
      for (const image of note.images ?? []) {
        const zipPath = image.path.replaceAll('\\', '/')
        if (!zipPath.startsWith('notes/') || !safeZipPath(zipPath)) continue
        const bytes = prepared.archiveFiles.get(zipPath)
        const item = manifest.get(zipPath)
        if (item && (!bytes || item.size !== bytes.length || item.hash !== sha256(bytes)))
          throw new Error('备份包含缺失或校验失败的闲记图片。')
        if (!bytes) continue
        let saved = mapped.get(zipPath)
        if (!saved) {
          saved = plan.plan(directory, path.basename(zipPath), bytes)
          mapped.set(zipPath, saved)
        }
        image.path = 'notes/' + path.basename(saved)
      }
    }
  }

  /** Use the normal restore format and re-read the exact old body before replacing it.
   * Keep this copy outside automatic backup rotation. */
  async preserveBeforeRefresh(record: AppSnapshot['records'][number]): Promise<string> {
    if (!record.rawContent) throw new AppError('LOG_NO_BODY', 'BACKUP', '请先恢复磁盘正文。')
    const result = await this.createBackup(false, path.join(this.dataDirectory, 'safety-backups'))
    const { payload } = this.readJson(result.path)
    this.validatePayload(payload)
    const prior = payload.records.find((item) => item.id === record.id)
    if (!prior || prior.updatedAt !== record.updatedAt ||
        JSON.stringify(prior.rawContent) !== JSON.stringify(record.rawContent))
      throw new AppError('LOG_BACKUP_CHANGED', 'BACKUP', '备份与原来的正文不一致。')
    return result.path
  }

  createSafetyBackup(payload = this.createPayload(false)): string {
    const directory = path.join(this.dataDirectory, 'safety-backups')
    fs.mkdirSync(directory, { recursive: true })
    const destination = this.nextFile(directory, `before-restore-${timestamp()}.json`)
    fs.writeFileSync(destination, JSON.stringify(payload, null, 2), 'utf8')
    return destination
  }

  private pruneAutomaticBackups(retention: number): void {
    const directory = path.join(this.dataDirectory, 'auto-backups')
    if (!fs.existsSync(directory)) return
    const keep = Math.max(1, Math.floor(retention))
    const files = fs
      .readdirSync(directory)
      .filter((file) => /^coc-backup-.*\.(json|zip)$/i.test(file))
      .map((file) => {
        const filePath = path.join(directory, file)
        return { path: filePath, modifiedAt: fs.statSync(filePath).mtimeMs }
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt)
    for (const file of files.slice(keep)) fs.unlinkSync(file.path)
  }
  private nextFile(directory: string, requested: string): string {
    const safe =
      sanitizeWindowsName(requested.slice(0, -path.extname(requested).length)) + path.extname(requested)
    return path.join(directory, nextAvailableName(fs.readdirSync(directory), safe))
  }

  private walk(directory: string): string[] {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const item = path.join(directory, entry.name)
      return entry.isDirectory() ? this.walk(item) : entry.isFile() ? [item] : []
    })
  }

  private validatePayload(payload: BackupPayload): void {
    if (
      !payload ||
      (payload.schemaVersion !== 1 && payload.schemaVersion !== 2) ||
      !Array.isArray(payload.modules) ||
      !Array.isArray(payload.records) ||
      !Array.isArray(payload.characters)
    )
      throw new AppError('BACKUP_INVALID', 'BACKUP', '备份文件结构无效或版本不兼容。')
    if (payload.messageContent !== undefined) {
      if (payload.messageContent !== 'normalized-v1' || payload.records.some((r) =>
        !r || (r.manualContent !== undefined && typeof r.manualContent !== 'string') ||
        (r.rawContent !== undefined && !savedLog.safeParse(r.rawContent).success) ||
        (r.fetchedAt !== undefined && typeof r.fetchedAt !== 'string') ||
        (r.cacheSourceUrl !== undefined && typeof r.cacheSourceUrl !== 'string')
      )) throw new AppError('BACKUP_BODY_INVALID', 'BACKUP', '备份正文结构无效或版本不兼容，未恢复。')
    }
  }
}
