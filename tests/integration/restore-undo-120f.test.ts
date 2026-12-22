import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { BackupService } from '../../src/main/backup-service'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { RestoreUndo } from '../../src/main/restore-undo'

const open: AppDatabase[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of open.splice(0)) db.close()
})

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-restore-undo-'))
  const archive = path.join(dir, 'archive')
  const notes = path.join(dir, 'notes')
  const file = path.join(dir, 'test.sqlite')
  fs.mkdirSync(archive)
  fs.mkdirSync(notes)
  const init = () => {
    const db = new AppDatabase(file)
    open.push(db)
    db.initialize()
    const repo = new AppRepository(db, archive)
    new BackupService(repo, dir, path.join(dir, 'cache'))
    return { db, repo }
  }
  const current = init()
  const reopen = () => {
    open.pop()!.close()
    return init()
  }
  const journal = new RestoreUndo(current.repo, [archive, notes])
  function copy(target: string, bytes: Buffer = Buffer.from('单附件')) {
    const tag = randomBytes(32)
    const temp = target + '.trial.tmp'
    fs.writeFileSync(temp, Buffer.concat([bytes, tag]), { flag: 'wx' })
    const slot = journal.planCopy(temp, target, bytes, tag)
    journal.flush()
    return { slot, temp, target, bytes }
  }
  function publish(target: string, bytes?: Buffer) {
    const item = copy(target, bytes)
    fs.copyFileSync(item.temp, item.target, fs.constants.COPYFILE_EXCL)
    journal.sealCopy(item.slot)
    fs.unlinkSync(item.temp)
    journal.flush()
    return item
  }
  return { ...current, dir, archive, notes, journal, copy, publish, reopen }
}

it('未提交的附件、空文件、闲记图片与自建空目录在重开时回收，只查本次清单', () => {
  const { archive, notes, journal, publish, reopen, repo } = setup()
  const old = path.join(archive, '.coc-restore-legacy.tmp')
  const oldNote = path.join(notes, 'legacy.png')
  fs.writeFileSync(old, '旧文件')
  fs.writeFileSync(oldNote, '原图')
  const sub = path.join(archive, 'nested')
  fs.mkdirSync(sub)
  journal.trackDirectory(sub)
  const bytes = Buffer.from([0, 1, 254, 255])
  const image = publish(path.join(notes, 'data.png'), bytes)
  const empty = publish(path.join(sub, 'empty'), Buffer.alloc(0))
  expect(fs.readFileSync(image.target)).toEqual(bytes)
  expect(fs.statSync(empty.target).size).toBe(0)
  expect(repo.pendingRestoreFiles()).toHaveLength(5)
  expect(JSON.stringify(repo.snapshot())).not.toContain('trial.tmp')
  for (let n = 0; n < 2; n++) {
    const next = reopen()
    expect(next.db.integrityCheck()).toBe('ok')
    expect(next.repo.pendingRestoreFiles()).toHaveLength(0)
    expect(fs.readdirSync(archive)).toEqual([path.basename(old)])
    expect(fs.readdirSync(notes)).toEqual([path.basename(oldNote)])
    expect(fs.readFileSync(old, 'utf8')).toBe('旧文件')
    expect(fs.readFileSync(oldNote, 'utf8')).toBe('原图')
  }
})

it('出现同名同内容的用户文件时，没有随机标记或目标身份就不删除', () => {
  const { archive, copy, reopen } = setup()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const item = copy(path.join(archive, 'only.txt'))
  fs.writeFileSync(item.target, item.bytes, { flag: 'wx' })
  expect(() => fs.copyFileSync(item.temp, item.target, fs.constants.COPYFILE_EXCL)).toThrow()
  const next = reopen()
  expect(next.repo.pendingRestoreFiles()).toHaveLength(0)
  expect(fs.existsSync(item.temp)).toBe(false)
  expect(fs.readFileSync(item.target)).toEqual(item.bytes)
  expect(warn).toHaveBeenCalled()
})

it('旧清单不得删掉被后续操作登记的归档或闲记图片', () => {
  const { archive, notes, repo, publish, reopen } = setup()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const file = publish(path.join(archive, 'kept.txt'))
  const image = publish(path.join(notes, 'kept.png'))
  const module = repo.createModule({ name: '保护旧模组', playStatus: 'running' })
  const record = repo.createRecord({ moduleId: module.id, manualContent: '保留原文' })
  repo.addArchiveEntry({
    ownerType: 'record', ownerId: record.id, path: file.target, format: 'txt', size: file.bytes.length, exists: true
  })
  repo.createNote({ content: '保留', images: [{ name: 'kept.png', path: 'notes/kept.png' }] })
  const next = reopen()
  expect(next.repo.pendingRestoreFiles()).toHaveLength(0)
  expect(fs.readFileSync(file.target)).toEqual(file.bytes)
  expect(fs.readFileSync(image.target)).toEqual(image.bytes)
})

it('清单相对路径穿越即使身份和摘要匹配也不越界', () => {
  const { db, archive, publish, reopen, dir } = setup()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const item = publish(path.join(archive, 'only.txt'))
  const outside = path.join(dir, 'protected.txt')
  fs.renameSync(item.target, outside)
  db.connection.prepare("UPDATE pending_restore_files SET entry=json_set(entry,'$.relative',?) WHERE slot=1")
    .run('../protected.txt')
  expect(reopen().repo.pendingRestoreFiles()).toHaveLength(0)
  expect(fs.readFileSync(outside)).toEqual(item.bytes)
})

it('父目录换成指向原附件的链接时，不跟随链接删除', () => {
  const { archive, publish, reopen, dir } = setup()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const folder = path.join(archive, 'nested')
  const outside = path.join(dir, 'protected')
  fs.mkdirSync(folder)
  const item = publish(path.join(folder, 'data.txt'))
  fs.renameSync(folder, outside)
  fs.symlinkSync(outside, folder, process.platform === 'win32' ? 'junction' : 'dir')
  expect(reopen().repo.pendingRestoreFiles()).toHaveLength(0)
  expect(fs.readFileSync(path.join(outside, 'data.txt'))).toEqual(item.bytes)
  expect(fs.lstatSync(folder).isSymbolicLink()).toBe(true)
})

it('摘要校验拒绝同长度、同身份且匹配修改时间的异内容文件', () => {
  const { archive, db, publish, reopen } = setup()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const item = publish(path.join(archive, 'data.txt'))
  fs.writeFileSync(item.target, '新内容')
  const modified = fs.lstatSync(item.target, { bigint: true })
  db.connection.prepare("UPDATE pending_restore_files SET entry=json_set(entry,'$.final.mtime',?) WHERE slot=1")
    .run(String(modified.mtimeNs))
  expect(reopen().repo.pendingRestoreFiles()).toHaveLength(0)
  expect(fs.readFileSync(item.target, 'utf8')).toBe('新内容')
})
