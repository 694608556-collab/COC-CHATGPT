import { BackupService } from '../../src/main/backup-service'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { SeaLogService } from '../../src/main/sea-log-service'

let db: AppDatabase
let repo: AppRepository
let root: string
let service: SeaLogService
let id: string
let body: unknown
let http: number
const link = 'https://log.weizaima.com/?key=offline'
const scenes = ['首幕', '中幕', '终幕'].map((message, i) => ({ id: 'line-' + i, message }))

const cache = () => path.join(root, 'cache', 'records', id, 'raw.json')
function open() {
  db = new AppDatabase(path.join(root, 'log.sqlite'))
  db.initialize()
  repo = new AppRepository(db, path.join(root, 'archive'))
  service = new SeaLogService(
    repo,
    path.join(root, 'cache'),
    async () => new Response(JSON.stringify(body), { status: http })
  )
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-guard-'))
  http = 200
  body = { items: scenes }
  open()
  id = repo.createRecord({
    moduleId: repo.createModule({ name: '离线检查', playStatus: 'running' }).id,
    link,
    playDate: '2026-01-05'
  }).id
})
afterEach(() => {
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
})

const oldLines = ['一', '二', '三'].map((text, i) => ({ id: 'm' + (i + 1), text }))
const add = { id: 'new4', text: '四' }
const variants: [string, unknown[]][] = [
  ['同数缺中句', [oldLines[0], oldLines[2], add]],
  ['增量夹带漏句', [oldLines[0], oldLines[2], add, { id: 'm5', text: '五' }]],
  ['同 ID 非空改写', [oldLines[0], { id: 'm2', text: '修改了' }, oldLines[2]]],
  ['同内容更换 ID', [oldLines[0], { id: 'other', text: '二' }, oldLines[2]]],
  ['重复内容填位', [oldLines[0], oldLines[0], oldLines[2]]],
  ['中句变成附件而其他行仍有字', [oldLines[0], { id: 'm2', images: ['https://example.org/2'] }, oldLines[2]]],
  ...[
    { id: 4, text: '' },
    { id: 4, message: '' },
    { nickname: 'KP', message: ' ' },
    { time: 17170, text: '' },
    { id: 4, text: '\u200b\u200d\ufeff' },
    { id: 4, time: 15, nickname: 'KP', message: '' }
  ].map((row, i): [string, unknown[]] => ['尾部空壳' + i, [...oldLines, row]])
]

it.each(variants)('Windows 同源自动刷新拒绝 %s，缓存和重启正文不变', async (_name, items) => {
  body = { items: oldLines }
  const old = await service.probe(id),
    bytes = fs.readFileSync(cache()),
    before = fs.statSync(cache()).mtimeMs
  body = { items }
  const attempt = await service.probe(id)
  expect(attempt.status).toBe('fetch_failed')
  expect(attempt.lastError).toMatch(/第 [24] 条/)
  expect(repo.findRecord(id)).toEqual(old)
  expect(fs.readFileSync(cache())).toEqual(bytes)
  expect(fs.statSync(cache()).mtimeMs).toBe(before)
  db.close()
  open()
  expect(repo.findRecord(id)).toEqual(old)
  expect(service.readValidCache(id)?.messages.map((m) => m.text)).toEqual(['一', '二', '三'])
  expect(fs.readFileSync(cache())).toEqual(bytes)
})
it('无源 ID 的消息逐次匹配，原有附件和同文重复次数均须保全', async () => {
  const anon = { text: '匿名' },
    image = { images: ['https://example.org/a'] }
  body = { items: [anon, anon, image] }
  const old = await service.probe(id)
  for (const items of [
    [anon, image, add],
    [anon, anon, { images: ['https://example.org/b'] }]
  ]) {
    body = { items }
    expect((await service.probe(id)).status).toBe('fetch_failed')
    expect(repo.findRecord(id)).toEqual(old)
  }
  body = { items: [anon, anon, image, add] }
  expect((await service.probe(id)).status).toBe('valid')
})

it('单场明确确认后才允许替换，替换前备份可用且包含逐句旧文；批量、取消和备份失败保旧', async () => {
  body = { items: oldLines }
  const old = await service.probe(id)
  const bytes = fs.readFileSync(cache())
  body = { items: [oldLines[0], oldLines[2], add] }
  const backups = new BackupService(repo, root, path.join(root, 'cache'))
  let called = 0,
    answer = false,
    diskOK = false,
    restored = ''
  const single = new SeaLogService(
    repo,
    path.join(root, 'cache'),
    async () => new Response(JSON.stringify(body)),
    undefined,
    {
      confirm: async (_name, detail) => {
        called++
        expect(detail).toContain('第 2 条')
        return answer
      },
      preserve: async (r) => {
        if (!diskOK) throw new Error('occupied')
        restored = await backups.preserveBeforeRefresh(r)
      }
    }
  )
  expect((await single.probe(id, 1000, undefined, new AbortController().signal)).status).toBe('fetch_failed')
  expect(called).toBe(0)
  expect((await single.probe(id)).status).toBe('fetch_failed')
  answer = true
  await expect(single.probe(id)).rejects.toThrow('备份')
  expect(repo.findRecord(id)).toEqual(old)
  expect(fs.readFileSync(cache())).toEqual(bytes)
  diskOK = true
  expect((await single.probe(id)).status).toBe('valid')
  expect(called).toBe(3)
  expect(JSON.parse(fs.readFileSync(restored, 'utf8')).records[0].rawContent).toEqual(
    JSON.parse(JSON.stringify(old.rawContent))
  )
  await backups.previewBackup(restored)
  db.close()
  open()
  expect(repo.findRecord(id).rawContent?.messages.map((m) => m.id)).toEqual(['m1', 'm3', 'new4'])
})

it('有相同平台编号占位或额外来源字段时仍核对每条实际消息编号', async () => {
  const entries = oldLines.map((line) => ({ ...line, rawMsgId: 0, seaOriginal: { id: 'dummy' } }))
  body = { items: entries }
  const original = await service.probe(id)
  body = { items: entries.map((row, i) => (i === 1 ? { ...row, id: 'new-id' } : row)) }
  expect((await service.probe(id)).status).toBe('fetch_failed')
  expect(repo.findRecord(id)).toEqual(original)
})

async function backupThenAppend() {
  body = { items: oldLines }
  const original = await service.probe(id)
  const originalBytes = fs.readFileSync(cache())
  const backups = new BackupService(repo, root, path.join(root, 'cache'))
  const preview = await backups.previewBackup(await backups.preserveBeforeRefresh(original))
  body = { items: [...oldLines, add] }
  const newer = await service.probe(id)
  const changed = fs.readFileSync(cache())
  expect(changed.equals(originalBytes)).toBe(false)
  return { restore: () => backups.restore(preview.token, { restoreSettings: false }), original, originalBytes, newer, changed }
}

it('确认恢复旧正文时只将配套缓存切回旧版，SQL 拒绝先回滚，预览可重试', async () => {
  const { restore, original, originalBytes, newer, changed } = await backupThenAppend()
  db.connection.exec("CREATE TRIGGER abort_restore BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT,'qa'); END")
  expect(restore).toThrow('恢复失败')
  expect(repo.findRecord(id)).toEqual(newer)
  expect(repo.pendingCaches()).toHaveLength(0)
  expect(fs.readFileSync(cache())).toEqual(changed)
  expect(fs.readdirSync(path.dirname(cache()))).toEqual(['raw.json'])
  db.connection.exec('DROP TRIGGER abort_restore')
  restore()
  expect(repo.findRecord(id).rawContent).toEqual(original.rawContent)
  expect(fs.readFileSync(cache())).toEqual(originalBytes)
  expect(repo.pendingCaches()).toHaveLength(0)
  db.close()
  open()
  expect(fs.readFileSync(cache())).toEqual(originalBytes)
  expect(service.readValidCache(id)).toEqual(original.rawContent)
})

it('恢复提交后缓存文件临时被占用，待办随事务提交并在重启补齐', async () => {
  const { restore, original, originalBytes, changed } = await backupThenAppend()
  const rename = fs.renameSync
  const blocked = vi.spyOn(fs, 'renameSync').mockImplementation((src, dest) => {
    if (dest === cache()) throw new Error('EBUSY')
    rename(src, dest)
  })
  try {
    restore()
  } finally {
    blocked.mockRestore()
  }
  expect(repo.findRecord(id).rawContent).toEqual(original.rawContent)
  expect(repo.pendingCaches().map((entry) => entry.id)).toEqual([id])
  expect(fs.readFileSync(cache())).toEqual(changed)
  db.close()
  open()
  expect(fs.readFileSync(cache())).toEqual(originalBytes)
  expect(repo.pendingCaches()).toHaveLength(0)
})

it('从备份恢复不重建用户已清空的缓存，也不覆盖来源不明的文件', async () => {
  const first = await backupThenAppend()
  fs.unlinkSync(cache())
  first.restore()
  expect(fs.existsSync(cache())).toBe(false)
  const second = await backupThenAppend()
  fs.writeFileSync(cache(), '不属于本次恢复')
  second.restore()
  expect(fs.readFileSync(cache(), 'utf8')).toBe('不属于本次恢复')
  expect(repo.pendingCaches()).toHaveLength(0)
})
