import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { BackupService } from '../../src/main/backup-service'
import { FileService } from '../../src/main/file-service'
import { SeaLogService } from '../../src/main/sea-log-service'
import { normalizeSeaResponse } from '../../src/shared/sea-log'
import { applyLogFilters } from '../../src/shared/log-filter'
import { deletedMessages, memberKey, roster } from '../../src/shared/logbook'
import { recordPlainText, searchModuleRecords, searchRecordMessages } from '../../src/shared/record-search'

let db: AppDatabase
let repo: AppRepository
let root: string
let moduleId: string
let backup: BackupService
const content =
  '(55555001) 2026/01/01 19:01:01\r\n完整上段\r\n完整下段\r\n\r\n主角(55555002) 2026/01/01 19:01:30\r\n[表情]正文保留\r\n\r\n'
const online = () =>
  normalizeSeaResponse({
    items: [
      { id: 'same-id', IMUserId: '55555001', uniformId: 'QQ:55555001', message: '线上发言', nickname: '' },
      { id: 'empty-id', IMUserId: '55555002', uniformId: 'QQ:55555002', message: '', nickname: '主角' }
    ]
  })
const versions = () => repo.snapshot().records.filter((r) => r.moduleId === moduleId)
const create = () => repo.createRecord({ moduleId, manualContent: content })
const renaming = { kind: 'rename', key: 'qq:55555001', name: '新称呼', role: 'KP', scope: 'module' } as const

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-110-'))
  db = new AppDatabase(path.join(root, 'data', 'test.db'))
  db.initialize()
  repo = new AppRepository(db, path.join(root, 'archive'))
  backup = new BackupService(repo, path.join(root, 'data'), path.join(root, 'cache'))
  moduleId = repo.createModule({ name: '公开测试', playStatus: 'running' }).id
})
afterEach(() => db.close())

describe('1.1.0 full desktop persistence', () => {
  it('uses structured text in reading, navigation and exports without exposing hidden source data', async () => {
    const r = create()
    expect(r.manualContent).toBe(content)
    expect(r.rawContent!.messages).toHaveLength(2)
    expect(memberKey(r.rawContent!.messages[0]!)).toBe('qq:55555001')
    const preset = repo.updateSettings({ filterPreset: { hideTime: true, hideStickers: true } }).filterPreset
    expect(preset.hideEmpty).toBe(true)
    for (const word of ['55555001', '19:01', '[表情]'])
      expect(searchModuleRecords([r], word, preset)).toHaveLength(0)
    expect(searchModuleRecords([r], '正文保留', preset)[0]!.messageIndex).toBe(1)
    const file = await new FileService(repo, async () => Buffer.from('%PDF')).exportRecord(r.id, 'txt')
    const text = fs.readFileSync(file.path, 'utf8')
    expect(text).toContain('完整上段\r\n完整下段')
    expect(text).toContain('正文保留')
    expect(text).not.toMatch(/5555500|19:01|\[表情\]/)
  })
  it('excludes deleted messages from the reader, module search, TXT and restores their original ordering', async () => {
    const r = create()
    const announce = (needle: string) => {
      const row = repo.findRecord(r.id)
      const preset = repo.getSettings().filterPreset
      return {
        module: searchModuleRecords([row], needle, preset),
        reader: searchRecordMessages(applyLogFilters(row.rawContent!, preset), needle)
      }
    }
    expect(announce('完整下段').reader).toHaveLength(1)
    expect(announce('完整下段').module).toHaveLength(1)
    const id = r.rawContent!.messages[0]!.id
    repo.organize(moduleId, r.id, { kind: 'delete', id }, versions())
    expect(announce('完整下段')).toEqual({ module: [], reader: [] })
    expect(announce('正文保留').reader[0]!.messageIndex).toBe(0)
    const file = await new FileService(repo, async () => Buffer.from('%PDF')).exportRecord(r.id, 'txt')
    expect(fs.readFileSync(file.path, 'utf8')).not.toContain('完整下段')
    repo.organize(moduleId, r.id, { kind: 'undelete', id }, versions())
    expect(announce('完整下段').module[0]!.messageIndex).toBe(0)
    expect(announce('正文保留').reader[0]!.messageIndex).toBe(1)
  })
  it('remembers strong aliases across sources in the same module only, including later imports', () => {
    const r = create()
    const net = repo.createRecord({ moduleId, link: 'https://log.weizaima.com/?key=public' })
    repo.updateRecord(net.id, { status: 'valid', cacheSourceUrl: net.link, rawContent: online() })
    expect(repo.organize(moduleId, undefined, renaming, versions())).toHaveLength(2)
    const later = create()
    const second = repo.createModule({ name: '其他模组', playStatus: 'running' })
    const outsider = repo.createRecord({ moduleId: second.id, manualContent: content })
    for (const row of [r, net, later]) {
      expect(repo.findRecord(row.id).rawContent!.messages[0]!.displayName).toBe('新称呼')
    }
    expect(outsider.rawContent!.messages[0]!.displayName).toBe('未署名')
    expect(repo.resetRecordProbeState(net.id).rawContent!.messages[0]!.displayName).toBe('新称呼')
    expect(repo.findRecord(net.id).status).toBe('pending')
  })
  it('rolls back across sessions, rejects partial and stale snapshot vectors, and blocks edited source replacement', () => {
    const a = create()
    create()
    const old = versions()
    expect(() => repo.organize(moduleId, undefined, renaming, [a])).toThrow('数据已变化')
    db.connection.exec(
      "CREATE TRIGGER reject_second BEFORE UPDATE ON records WHEN OLD.sort_order=1 BEGIN SELECT RAISE(ABORT, 'second'); END"
    )
    expect(() => repo.organize(moduleId, undefined, renaming, old)).toThrow('second')
    expect(versions()).toEqual(old)
    db.connection.exec('DROP TRIGGER reject_second')
    repo.organize(moduleId, undefined, renaming, old)
    expect(() => repo.organize(moduleId, undefined, renaming, old)).toThrow('数据已变化')
    expect(() => repo.updateRecord(a.id, { manualContent: '冲突覆盖' })).toThrow('本地整理')
    expect(repo.findRecord(a.id).manualContent).toBe(content)
  })
  it('refuses a stale network response when a local change won the race', async () => {
    const net = repo.createRecord({ moduleId, link: 'https://log.weizaima.com/?key=public' })
    repo.updateRecord(net.id, { status: 'valid', cacheSourceUrl: net.link, rawContent: online() })
    const sea = new SeaLogService(repo, path.join(root, 'cache'), async () => {
      repo.organize(moduleId, net.id, { kind: 'delete', id: 'same-id' }, versions())
      return new Response(JSON.stringify({ items: [{ id: 'same-id', message: '旧响应' }] }))
    })
    await expect(sea.probe(net.id)).rejects.toThrow('数据已变化')
    expect(deletedMessages(repo.findRecord(net.id))).toHaveLength(1)
    expect(fs.existsSync(path.join(root, 'cache', 'records', net.id, 'raw.json'))).toBe(false)
  })
  it('keeps emptied manual bodies recoverable and preserves historical plain-text mode', () => {
    const manual = repo.createRecord({ moduleId, manualContent: '仅此一行', manualFormat: 'plain' })
    repo.organize(moduleId, manual.id, { kind: 'delete', id: 'manual-0' }, versions())
    expect(repo.findRecord(manual.id).manualContent).toBe('')
    repo.organize(moduleId, manual.id, { kind: 'restore' }, versions())
    expect(repo.findRecord(manual.id).manualContent).toBe('仅此一行')
    const old = repo.createRecord({ moduleId, manualContent: content, manualFormat: 'plain' })
    expect(old.rawContent).toBeUndefined()
    repo.organize(moduleId, undefined, { kind: 'parse', ids: [old.id], format: 'auto' }, versions())
    expect(repo.findRecord(old.id).rawContent!.messages).toHaveLength(2)
    repo.organize(moduleId, old.id, { kind: 'restore' }, versions())
    expect(repo.findRecord(old.id)).toMatchObject({ manualContent: content, rawContent: undefined })
  })
  it.each([false, true])(
    'restores hidden messages, aliases, original source, presets and associations via backup (archives %s)',
    async (archives) => {
      const r = create()
      const n = repo.createRecord({ moduleId, link: 'https://log.weizaima.com/?key=public' })
      repo.updateRecord(n.id, { status: 'valid', rawContent: online(), cacheSourceUrl: n.link })
      repo.organize(moduleId, undefined, renaming, versions())
      repo.organize(moduleId, n.id, { kind: 'delete', id: 'same-id' }, versions())
      repo.updateSettings({ filterPreset: { hideStickers: true, mergeConsecutive: true } })
      const before = versions()
      const copy = archives ? await backup.createBackup(true) : (await backup.createAutomaticBackup())!
      const preview = await backup.previewBackup(copy.path)
      repo.clearBusinessData({ resetSettings: true, clearMappings: true })
      backup.restore(preview.token, { restoreSettings: true })
      expect(versions()).toEqual(before)
      const preset = repo.getSettings().filterPreset
      expect(preset).toMatchObject({ hideStickers: true, mergeConsecutive: true })
      expect(recordPlainText(repo.findRecord(n.id), preset)).toBe('')
      expect(repo.findRecord(r.id).manualContent).toBe(content)
      repo.organize(moduleId, n.id, { kind: 'undelete', id: 'same-id' }, versions())
      expect(recordPlainText(repo.findRecord(n.id), preset)).toContain('新称呼')
    }
  )
  it('rejects malformed normalized messages before any restore', async () => {
    create()
    const before = versions()
    const copy = await backup.createBackup(false)
    const obj = JSON.parse(fs.readFileSync(copy.path, 'utf8'))
    obj.records[0].rawContent.messages[0].text = null
    fs.writeFileSync(copy.path, JSON.stringify(obj))
    await expect(backup.previewBackup(copy.path)).rejects.toThrow('正文结构无效')
    expect(versions()).toEqual(before)
  })
})

it('旧版只打开表情过滤的数据库初始化统一开关，关闭后重读、检索及导出都恢复', async () => {
  const row = repo.createRecord({
    moduleId,
    manualContent: '甲: 01-01 10:00:00\n图片[图片]与[表情]混排\n乙: 01-01 10:01:00\n[图片]'
  })
  const settings = repo.getSettings()
  settings.filterPreset.hideStickers = true
  settings.filterPreset.hideImages = false
  db.connection.prepare('UPDATE settings SET data_json = ? WHERE id = 1').run(JSON.stringify(settings))
  const before = repo.getSettings().filterPreset
  expect(before).toMatchObject({ hideImages: true, hideStickers: true })
  for (const marker of ['[图片]', '[表情]']) expect(searchModuleRecords([row], marker, before)).toEqual([])
  const service = new FileService(repo, async () => Buffer.from('%PDF'))
  const txt = async () => fs.readFileSync((await service.exportRecord(row.id, 'txt')).path, 'utf8')
  expect(await txt()).toContain('图片与混排')
  repo.updateSettings({ filterPreset: { hideImages: false } })
  const after = repo.getSettings().filterPreset
  expect(after).toMatchObject({ hideImages: false, hideStickers: false })
  for (const marker of ['[图片]', '[表情]']) expect(searchModuleRecords([row], marker, after)).toHaveLength(1)
  expect(await txt()).toContain('图片[图片]与[表情]混排')
  expect(repo.findRecord(row.id).manualContent).toBe(row.manualContent)
})

it('同步手动场次使用版本校验，一个目标并发更新或写入错误时整批回滚，备份恢复后沿用', async () => {
  const source = create()
  const first = create()
  const last = create()
  repo.organize(moduleId, source.id, { ...renaming, scope: 'session' }, versions())
  const action = { kind: 'syncManualRoles' as const, keys: ['qq:55555001'], overwrite: false, remember: true }
  const stale = versions()
  repo.updateRecord(last.id, { name: '外部改名' })
  const before = versions()
  expect(() => repo.organize(moduleId, source.id, action, stale)).toThrow('数据已变化')
  expect(versions()).toEqual(before)
  db.connection.exec(
    "CREATE TEMP TRIGGER fail_sync BEFORE UPDATE ON records WHEN OLD.name='外部改名' BEGIN SELECT RAISE(ABORT,'模拟写入失败'); END"
  )
  expect(() => repo.organize(moduleId, source.id, action, before)).toThrow('模拟写入失败')
  db.connection.exec('DROP TRIGGER fail_sync')
  expect(versions()).toEqual(before)
  repo.organize(moduleId, source.id, action, before)
  const after = versions()
  const copy = await backup.createBackup(true)
  const preview = await backup.previewBackup(copy.path)
  repo.clearBusinessData({ resetSettings: true, clearMappings: true })
  backup.restore(preview.token, { restoreSettings: true })
  expect(versions()).toEqual(after)
  for (const r of [repo.findRecord(first.id), repo.findRecord(last.id), create()]) {
    expect(roster([r])[0]).toMatchObject({ key: 'qq:55555001', role: 'KP', name: '未署名' })
    expect(r.manualContent).toBe(content)
    expect(r.rawContent!.messages.map((m) => m.text)).toEqual(source.rawContent!.messages.map((m) => m.text))
  }
})
