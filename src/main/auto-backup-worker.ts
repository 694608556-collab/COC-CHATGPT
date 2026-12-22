import { parentPort, workerData } from 'node:worker_threads'
import { AppDatabase } from './database'
import { AppRepository } from './repository'
import { backupPayload, writeBackupFile } from './backup-json'

/**
 * A private read transaction pins the same WAL snapshot across all backup tables.
 * Body parsing, JSON formatting and file I/O never pass through the UI process.
 */
async function save(): Promise<void> {
  if (!parentPort) throw new Error('需要后台备份线程')
  const { filePath, archive, destination } = workerData as {
    filePath: string
    archive: string
    destination: string
  }
  const db = new AppDatabase(filePath, true)
  try {
    const repository = new AppRepository(db, archive)
    db.connection.exec('BEGIN')
    const snapshot = repository.snapshot()
    db.connection.exec('COMMIT')
    const result = await writeBackupFile(destination, backupPayload(snapshot, false))
    parentPort.postMessage(result)
  } finally {
    db.close()
  }
}

void save().catch((error: unknown) => {
  throw error
})
