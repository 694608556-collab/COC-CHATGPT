import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BackupService } from '../../src/main/backup-service'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'

const open: AppDatabase[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of open.splice(0)) db.close()
})
function workspace(folder: string) {
  const data = path.join(folder, 'data')
  const archives = path.join(folder, 'archives')
  const db = new AppDatabase(path.join(data, 'library.sqlite'))
  db.initialize()
  open.push(db)
  const repo = new AppRepository(db, archives)
  const service = new BackupService(repo, data, path.join(data, 'cache'))
  return { db, repo, service, data, archives }
}
const text = '01234567890123456789'
const noteFile = 'notes/example.png'
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-restore-files-'))
  const source = workspace(path.join(root, 'source'))
  const saved = source.repo.createModule({ name: '传入模组', playStatus: 'running' })
  const row = source.repo.createRecord({ moduleId: saved.id, manualContent: '传入正文' })
  for (const dir of ['first', 'second']) {
    const file = path.join(source.archives, dir, 'data.txt')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text, { flag: 'wx' })
    source.repo.addArchiveEntry({
      ownerType: 'record',
      ownerId: row.id,
      path: file,
      format: 'txt',
      size: 20,
      exists: true
    })
  }
  fs.mkdirSync(path.join(source.data, 'notes'), { recursive: true })
  fs.writeFileSync(path.join(source.data, noteFile), 'source image', { flag: 'wx' })
  source.repo.createNote({ content: '传入闲记', images: [{ path: noteFile, name: 'sample.png' }] })
  const archive = await source.service.createBackup(true, path.join(root, 'backups'))
  const local = workspace(path.join(root, 'local'))
  const old = local.repo.createModule({ name: '本机模组', playStatus: 'running' })
  local.repo.createRecord({ moduleId: old.id, manualContent: '保留原文' })
  local.repo.createNote({ content: '本机闲记', images: [{ path: noteFile, name: 'old.png' }] })
  fs.mkdirSync(path.join(local.data, 'notes'), { recursive: true })
  fs.writeFileSync(path.join(local.data, noteFile), 'original image', { flag: 'wx' })
  fs.mkdirSync(local.archives, { recursive: true })
  fs.writeFileSync(path.join(local.archives, 'old.txt'), 'original file', { flag: 'wx' })
  const before = local.repo.snapshot()
  const preview = await local.service.previewBackup(archive.path)
  expect(preview.archiveFiles).toBe(3)
  const restore = () =>
    local.service.restore(preview.token, { restoreSettings: true, archiveDirectory: local.archives })
  return { ...local, restore, before }
}
it('第二个附件目录被已有文件占用时，第一份 20 字节文件及新目录均不残留', async () => {
  const { repo, archives, data, before, restore } = await fixture()
  const blocked = path.join(archives, 'second')
  fs.writeFileSync(blocked, 'occupied', { flag: 'wx' })
  expect(restore).toThrow(/恢复失败/)
  expect(repo.snapshot()).toEqual({ ...before, exportedAt: expect.any(String) })
  expect(fs.readFileSync(blocked, 'utf8')).toBe('occupied')
  expect(fs.readFileSync(path.join(archives, 'old.txt'), 'utf8')).toBe('original file')
  expect(fs.readFileSync(path.join(data, noteFile), 'utf8')).toBe('original image')
  expect(fs.readdirSync(archives).sort()).toEqual(['old.txt', 'second'])
  expect(fs.readdirSync(path.join(data, 'safety-backups'))).toHaveLength(1)
})
it('SQLite 写入中断只回撤本次附件，保持原数据和所有原有图片，可再次使用原预览', async () => {
  const { db, repo, archives, data, before, restore } = await fixture()
  db.connection.exec(
    "CREATE TEMP TRIGGER stop_restore BEFORE INSERT ON archive_entries BEGIN SELECT RAISE(ABORT, 'restore interrupted'); END"
  )
  expect(restore).toThrow(/恢复失败/)
  expect(repo.snapshot()).toEqual({ ...before, exportedAt: expect.any(String) })
  expect(fs.readdirSync(archives)).toEqual(['old.txt'])
  expect(fs.readdirSync(path.join(data, 'notes'))).toEqual(['example.png'])
  expect(fs.readFileSync(path.join(data, noteFile), 'utf8')).toBe('original image')
  db.connection.exec('DROP TRIGGER stop_restore')
  restore()
  expect(repo.snapshot().records[0]?.manualContent).toBe('传入正文')
})
it('完整 ZIP 恢复为同名附件和图片分配新路径，已存在内容不被覆盖', async () => {
  const { repo, archives, data, restore } = await fixture()
  const first = path.join(archives, 'first', 'data.txt')
  fs.mkdirSync(path.dirname(first), { recursive: true })
  fs.writeFileSync(first, 'existing', { flag: 'wx' })
  restore()
  expect(fs.readFileSync(first, 'utf8')).toBe('existing')
  const result = repo.snapshot()
  expect(result.archiveEntries).toHaveLength(2)
  for (const entry of result.archiveEntries) {
    expect(entry.path).not.toBe(first)
    expect(entry).toMatchObject({ size: 20, exists: true })
    expect(fs.readFileSync(entry.path, 'utf8')).toBe(text)
  }
  expect(fs.readFileSync(path.join(data, noteFile), 'utf8')).toBe('original image')
  const photo = result.notes[0]!.images[0]!
  expect(photo.path).not.toBe(noteFile)
  expect(fs.readFileSync(path.join(data, photo.path), 'utf8')).toBe('source image')
  expect(fs.readdirSync(path.join(data, 'notes'))).toHaveLength(2)
  expect(fs.readdirSync(path.dirname(first))).toHaveLength(2)
})
it('预检后第二个文件被占用，只移除本次已发布的文件和暂存，不删除后来出现的文件', async () => {
  const { repo, archives, data, before, restore } = await fixture()
  const save = fs.copyFileSync
  const second = path.join(archives, 'second', 'data.txt')
  vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, flags) => {
    if (to === second) fs.writeFileSync(second, 'new user file', { flag: 'wx' })
    save(from, to, flags)
  })
  expect(restore).toThrow(/恢复失败/)
  expect(repo.snapshot()).toEqual({ ...before, exportedAt: expect.any(String) })
  expect(fs.readFileSync(second, 'utf8')).toBe('new user file')
  expect(fs.readdirSync(archives).sort()).toEqual(['old.txt', 'second'])
  expect(fs.readdirSync(path.dirname(second))).toEqual(['data.txt'])
  expect(fs.readdirSync(path.join(data, 'notes'))).toEqual(['example.png'])
})
