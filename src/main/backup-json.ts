import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isPathInside } from '../shared/safe-path'
import { AppError } from '../shared/errors'
import type { AppSnapshot } from '../shared/types'
import type { BackupPayload, BackupResult } from './backup-service'

/** Identical JSON content for manual, automatic and pre-restore snapshots. */
export function backupPayload(snapshot: AppSnapshot, includeArchives: boolean): BackupPayload {
  const root = path.resolve(snapshot.settings.archiveDirectory)
  const archiveEntries = snapshot.archiveEntries.map((entry) => {
    const relative = isPathInside(root, path.resolve(entry.path)) ? path.relative(root, entry.path) : ''
    return { ...entry, path: relative, exists: includeArchives && entry.exists && Boolean(relative) }
  })
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    modules: snapshot.modules,
    messageContent: 'normalized-v1',
    records: snapshot.records,
    resources: snapshot.resources,
    characters: snapshot.characters,
    settings: snapshot.settings,
    importMappings: snapshot.importMappings,
    archiveEntries,
    notes: snapshot.notes
  }
}

/** Publish only a complete file, in the same directory as its private staging file. */
export async function writeBackupFile(
  destination: string,
  payload: BackupPayload,
  zip?: (temporary: string) => Promise<void>
): Promise<BackupResult> {
  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    if (zip) await zip(temporary)
    else fs.writeFileSync(temporary, JSON.stringify(payload, null, 2), { encoding: 'utf8', flag: 'wx' })
    const size = fs.statSync(temporary).size
    if (!size) throw new Error('备份文件为空')
    fs.renameSync(temporary, destination)
    return { path: destination, format: zip ? 'zip' : 'json', size }
  } catch (error) {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    throw new AppError('BACKUP_FAILED', 'BACKUP', '备份生成失败。', true, error)
  }
}
