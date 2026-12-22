import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { BackupService } from '../../src/main/backup-service'
import { backupPayload, writeBackupFile } from '../../src/main/backup-json'
import { normalizeSeaResponse } from '../../src/shared/sea-log'
import { applyWorkspaceUpdate, type WorkspaceCache } from '../../src/shared/workspace-view'
import { searchModuleRecords } from '../../src/shared/record-search'
import { searchInSlices } from '../../src/renderer/src/module-search'

let db: AppDatabase
let repo: AppRepository
let dir: string
let moduleId: string
let recordId: string
let onlineId: string
let cache: WorkspaceCache | undefined

function view() {
  const patch = repo.workspaceView(cache?.cursor)
  const next = applyWorkspaceUpdate(structuredClone(patch), cache)
  cache = next.cache
  const { exportedAt: current, ...full } = repo.snapshot()
  const { exportedAt, ...ui } = next.snapshot
  expect(current).toBeTruthy()
  expect(exportedAt).toBeTruthy()
  expect(structuredClone(ui)).toEqual(full)
  return { patch, ...next }
}

function log(text: string) {
  return normalizeSeaResponse({ items: [{ id: 'fixture', nickname: '守秘人', message: text }] })
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-view-'))
  db = new AppDatabase(path.join(dir, 'data', 'coc.sqlite'))
  db.initialize()
  repo = new AppRepository(db, path.join(dir, 'archive'))
  moduleId = repo.createModule({ name: '场景测试', playStatus: 'running' }).id
  recordId = repo.createRecord({ moduleId, manualContent: '分段保留。\n\n下一行。' }).id
  onlineId = repo.createRecord({ moduleId, link: 'https://log.weizaima.com/?key=offline-test' }).id
  repo.updateRecord(onlineId, { rawContent: log('旧的正文。'), status: 'valid' })
  cache = undefined
})
afterEach(() => db.close())

describe('桌面增量刷新不丢正文或带回过期内容', () => {
  it('首屏完整，主题、折叠和其他元数据刷新不再重复传正文', () => {
    const first = view()
    expect(first.patch.bodies).toHaveLength(2)
    expect(first.patch.headers.records.every(r => !r.manualContent && !r.rawContent)).toBe(true)
    repo.updateSettings({ theme: 'dark' })
    repo.updateModule(moduleId, { collapsed: true })
    const second = view()
    expect(second.patch.bodies).toHaveLength(0)
    expect(second.snapshot.settings.theme).toBe('dark')
    expect(second.snapshot.records[1]!.rawContent).toBe(first.snapshot.records[1]!.rawContent)
    expect(db.connection.prepare("SELECT count(*) n FROM main.sqlite_master WHERE name LIKE 'coc_view_%'").get()?.n).toBe(0)
  })

  it('交错请求或页面重载后整体重发，不依赖时间戳抢占缓存', () => {
    const start = view()
    const dropped = repo.workspaceView(start.cache.cursor)
    expect(dropped.bodies).toHaveLength(0)
    expect(() => applyWorkspaceUpdate(dropped)).toThrow('记录已变化')
    expect(view().patch.bodies).toHaveLength(2)
    const reloaded = repo.workspaceView()
    expect(reloaded.previous).toBeUndefined()
    expect(reloaded.bodies).toHaveLength(2)
    expect(() => applyWorkspaceUpdate({ ...reloaded, bodies: [] })).toThrow('场次正文没有完整读取')
  })

  it('同时间戳、等长正文替换，删除重建及撤销事务后仍逐字一致', () => {
    view()
    const replace = db.connection.prepare('UPDATE records SET manual_content=? WHERE id=?')
    expect(() => db.transaction(() => {
      replace.run('事务将回滚。', recordId)
      throw Error('rollback')
    })).toThrow('rollback')
    expect(view().patch.bodies).toHaveLength(0)
    replace.run('分段更新。\n\n下一行。', recordId)
    replace.run('分段修改。\n\n下一行。', recordId)
    expect(view().patch.bodies.map(b => b.id)).toEqual([recordId])
    const restore = repo.snapshot()
    restore.records.find(r => r.id === onlineId)!.rawContent = log('新的正文。')
    repo.replaceFromBackup(restore, { restoreSettings: true, archiveDirectory: path.join(dir, 'archive') })
    expect(view().patch.bodies).toHaveLength(2)
    repo.deleteRecord(recordId)
    const deleted = view()
    expect(deleted.cache.bodies.has(recordId)).toBe(false)
    expect(deleted.snapshot.records.map(r => r.id)).toEqual([onlineId])
  })

  it('编辑、CAS 拒绝与清空缓存不混用新旧正文', () => {
    const base = view().snapshot
    const original = base.records.find(r => r.id === onlineId)!
    repo.updateRecord(onlineId, { rawContent: log('临时内容'), expectedUpdatedAt: original.updatedAt })
    expect(() => repo.updateRecord(onlineId, { rawContent: log('过期'), expectedUpdatedAt: original.updatedAt })).toThrow('数据已变化')
    expect(view().patch.bodies.map(b => b.id)).toEqual([onlineId])
    repo.resetRecordProbeState(onlineId)
    const after = view()
    expect(after.patch.bodies.map(b => b.id)).toEqual([onlineId])
    expect(after.snapshot.records.find(r => r.id === onlineId)?.rawContent).toBeUndefined()
    expect(original.rawContent?.messages[0]?.text).toBe('旧的正文。')
    repo.clearBusinessData({ resetSettings: true, clearMappings: true })
    expect(view().cache.bodies.size).toBe(0)
  })

  it('另一连接提交新数据时整批失效，旧库坏 JSON 保持原读取语义', () => {
    view()
    const other = new AppDatabase(db.filePath)
    try {
      other.connection.prepare('UPDATE records SET raw_json=? WHERE id=?').run('{', onlineId)
    } finally {
      other.close()
    }
    const next = view()
    expect(next.patch.bodies).toHaveLength(2)
    expect(next.snapshot.records.find(r => r.id === onlineId)!.rawContent).toBeUndefined()
  })

  it('分段全文搜索与原文搜索一致，中止后不再触碰后续记录', async () => {
    const data = view().snapshot
    const cancel = new AbortController()
    const args = [data.records, '。', data.settings.filterPreset] as const
    expect(await searchInSlices(...args, cancel.signal)).toEqual(searchModuleRecords(...args))
    cancel.abort()
    expect(await searchInSlices(...args, cancel.signal)).toEqual([])
  })
})

describe('自动备份与主界面隔离', () => {
  it('只读连接跨表使用同一时间点，即使原连接持续写入也不混合，新数据仍可下次备份', async () => {
    const readonly = new AppDatabase(db.filePath, true)
    const archiveDirectory = path.join(dir, 'archive')
    const destination = path.join(dir, 'pinned.json')
    try {
      const reader = new AppRepository(readonly, archiveDirectory)
      readonly.connection.exec('BEGIN')
      const before = reader.snapshot()
      expect(() => reader.updateSettings({ theme: 'dark' })).toThrow()
      repo.updateModule(moduleId, { name: '备份后更新' })
      repo.updateRecord(recordId, { manualContent: '新正文' })
      const pinned = reader.snapshot()
      expect(pinned.modules).toEqual(before.modules)
      expect(pinned.records).toEqual(before.records)
      readonly.connection.exec('COMMIT')
      await writeBackupFile(destination, backupPayload(pinned, false))
      expect(reader.snapshot().records[0]!.manualContent).toBe('新正文')
      const service = new BackupService(repo, path.join(dir, 'data'), path.join(dir, 'cache'))
      const backup = await service.previewBackup(destination)
      expect(backup).toMatchObject({ modules: 1, records: 2, format: 'json' })
      service.restore(backup.token, { restoreSettings: true, archiveDirectory })
      expect(repo.snapshot().records).toEqual(before.records)
      expect(repo.snapshot().modules[0]!.name).toBe('场景测试')
    } finally {
      readonly.close()
    }
  })

  it('退出时立即写入仍在等待的最后一次编辑，多次排队只需一次', async () => {
    repo.updateSettings({ autoBackup: { enabled: true, interval: 'idle', retention: 3 } })
    const service = new BackupService(repo, path.join(dir, 'data'), path.join(dir, 'cache'))
    service.queueAutomaticBackup(60000)
    repo.updateRecord(recordId, { manualContent: '关闭窗口前最后一次修改' })
    service.queueAutomaticBackup(60000)
    expect(service.pendingAutomaticBackup()).toBeUndefined()
    const saved = await service.finishAutomaticBackups()
    expect(saved?.path).toBeTruthy()
    const data = JSON.parse(fs.readFileSync(saved!.path, 'utf8'))
    expect(data.records).toEqual(JSON.parse(JSON.stringify(repo.snapshot().records)))
    expect(service.finishAutomaticBackups()).toBeUndefined()
    expect(fs.readdirSync(path.dirname(saved!.path))).toHaveLength(1)
  })

  it('退出时如前一份备份仍在写入，等待包含最后一次修改的下一份', async () => {
    const paths: string[] = []
    let resume!: () => void
    const gate = new Promise<void>((resolve) => { resume = resolve })
    repo.updateSettings({ autoBackup: { enabled: true, interval: 'idle', retention: 3 } })
    const service = new BackupService(repo, path.join(dir, 'data'), path.join(dir, 'cache'), async target => {
      const payload = backupPayload(repo.snapshot(), false)
      paths.push(target)
      await gate
      return writeBackupFile(target, payload)
    })
    const first = service.createAutomaticBackup()
    repo.updateRecord(recordId, { manualContent: '写入过程中修改' })
    service.queueAutomaticBackup(60000)
    const last = service.finishAutomaticBackups()
    expect(last).toBeDefined()
    resume()
    const [, result] = await Promise.all([first, last])
    expect(paths).toHaveLength(2)
    expect(result?.path).toEqual(paths[1])
    const saved = JSON.parse(fs.readFileSync(result!.path, 'utf8'))
    expect(saved.records).toEqual(JSON.parse(JSON.stringify(repo.snapshot().records)))
    expect(service.pendingAutomaticBackup()).toBeUndefined()
  })

  it.each(['daily', 'weekly', 'off'] as const)('退出不触发额外的定期或禁用备份 %s', interval => {
    const service = new BackupService(repo, path.join(dir, 'data'), path.join(dir, 'cache'))
    repo.updateSettings({ autoBackup: {
      enabled: interval !== 'off', interval: interval === 'off' ? 'idle' : interval, retention: 3
    } })
    service.startAutomaticBackups()
    service.queueAutomaticBackup(60000)
    expect(service.finishAutomaticBackups()).toBeUndefined()
    expect(fs.existsSync(path.join(dir, 'data', 'auto-backups'))).toBe(false)
  })

  it('只读备份遇到旧版隐藏资料分组时合并字段但不写库', () => {
    const settings = { ...repo.getSettings(), hiddenResourceModules: ['旧模组'], hiddenResourceGroups: ['分组'] }
    db.connection.prepare('UPDATE settings SET data_json = ? WHERE id = 1').run(JSON.stringify(settings))
    const readonly = new AppDatabase(db.filePath, true)
    try {
      const reader = new AppRepository(readonly, path.join(dir, 'archive'))
      expect(reader.getSettings()).toMatchObject({ hiddenResourceModules: [], hiddenResourceGroups: ['分组', '旧模组'] })
      expect(db.connection.prepare('SELECT data_json FROM settings WHERE id = 1').get()).toEqual({ data_json: JSON.stringify(settings) })
    } finally { readonly.close() }
  })

  it('写入时再次请求保留最新快照，退出前可等待写完，文件完整后才轮换', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const results: string[] = []
    repo.updateSettings({ autoBackup: { enabled: true, interval: 'idle', retention: 1 } })
    const service = new BackupService(repo, path.join(dir, 'data'), path.join(dir, 'cache'), async dest => {
      const payload = backupPayload(repo.snapshot(), false)
      results.push(dest)
      if (results.length === 1) await gate
      return writeBackupFile(dest, payload)
    })
    const first = service.createAutomaticBackup()
    expect(service.pendingAutomaticBackup()).toBeDefined()
    repo.updateRecord(recordId, { manualContent: '不丢最后一次编辑' })
    const second = service.createAutomaticBackup()
    release()
    const [result] = await Promise.all([first, second])
    expect(results).toHaveLength(2)
    expect(service.pendingAutomaticBackup()).toBeUndefined()
    expect(result?.path).toBe(results[1])
    expect(fs.existsSync(results[0]!)).toBe(false)
    const saved = JSON.parse(fs.readFileSync(results[1]!, 'utf8'))
    expect(saved.records).toEqual(JSON.parse(JSON.stringify(repo.snapshot().records)))
    expect(fs.readdirSync(path.dirname(results[1]!))).toHaveLength(1)
  })
})
