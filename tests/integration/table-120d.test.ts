import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import type { TableImportRow } from '../../src/shared/table-import'
import { parseImportWorkbook } from '../../src/shared/table-import'
import { readTableWorkbook } from '../../src/shared/table-grid'
import { SeaLogService } from '../../src/main/sea-log-service'

let directory: string, db: AppDatabase, repo: AppRepository
const make = (
  moduleName: string,
  sessionName = '第1场',
  manualContent = '旧正文',
  sheet = '一'
): TableImportRow => ({
  sheet,
  moduleName,
  sessionName,
  manualContent,
  kps: ['KP甲'],
  pairs: [{ pc: '林', pl: '云' }],
  link: ''
})
function start() {
  db = new AppDatabase(path.join(directory, 'public.sqlite'))
  db.initialize()
  repo = new AppRepository(db, path.join(directory, 'files'))
}
function save(rows: TableImportRow[]) {
  const preview = repo.tables.preview(rows)
  return repo.tables.commit(rows, preview.token)
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-table-'))
  start()
})
afterEach(() => {
  db.close()
  fs.rmSync(directory, { recursive: true, force: true })
})

it('performs no writes on preview/cancel; dates, literal identifiers, whitespace and trailing sheets persist on confirmation and restart', () => {
  const csv =
    '模组名称,场次名称,跑团日期,手动保存内容\r\n序幕,0001,2025-01-01,甲\r\n#雾铃,0002,2026-02-17," 乙\r\n0012 "\r\n尾声,0003,2026-03-10,丙'
  const rows = parseImportWorkbook(readTableWorkbook(new TextEncoder().encode(csv).buffer, 'example.csv'))
  expect(rows).toHaveLength(3)
  const before = db.connection.prepare('SELECT total_changes() n').get()
  const preview = repo.tables.preview(rows)
  expect(preview).toMatchObject({ modules: 3, records: 3, skipped: 0 })
  expect(db.connection.prepare('SELECT total_changes() n').get()).toEqual(before)
  expect(repo.snapshot().modules).toEqual([])
  db.close()
  start()
  expect(repo.snapshot().records).toEqual([])
  expect(() => repo.tables.commit(rows, preview.token)).toThrow(/预览/)
  const result = save(rows)
  expect(result.bySheet).toMatchObject([{ records: 3, updated: 0, skipped: 0 }])
  db.close()
  start()
  const snapshot = repo.snapshot()
  expect(snapshot.modules.map((m) => m.name)).toEqual(['序幕', '#雾铃', '尾声'])
  const sorted = snapshot.records.sort((a, b) => a.name.localeCompare(b.name))
  expect(sorted.map((row) => [row.name, row.playDate, row.manualContent])).toEqual([
    ['0001', '2025-01-01', '甲'],
    ['0002', '2026-02-17', ' 乙\r\n0012 '],
    ['0003', '2026-03-10', '丙']
  ])
  expect(save(rows)).toMatchObject({ records: 0, updated: 3, modules: 0 })
  expect(repo.snapshot().records).toHaveLength(3)
})

it('blocks bad links, invalid calendar values and changed confirmations before changing any members', () => {
  const m = repo.createModule({ name: '旧模组', playStatus: 'running', kps: ['原主持人'] })
  for (const name of ['旧模组', '不存在']) {
    const row = { ...make(name), manualContent: undefined, link: 'https://example.invalid/wrong' }
    expect(() => save([row])).toThrow(/链接/)
    expect(() => save([{ ...make(name), playDate: '2025-02-29' }])).toThrow(/日期/)
  }
  const rows = [make('旧模组'), make('新模组')]
  const prior = repo.tables.preview(rows)
  expect(() => repo.tables.commit([rows[1]!], prior.token)).toThrow(/预览/)
  const token = repo.tables.preview(rows).token
  repo.updateModule(m.id, { kps: ['另存'] })
  expect(() => repo.tables.commit(rows, token)).toThrow(/预览/)
  expect(repo.snapshot().modules).toMatchObject([{ kps: ['另存'] }])
  expect(repo.snapshot().records).toHaveLength(0)
})
it('rolls back earlier writes, participant edits and sequence counters when a later insert fails', () => {
  repo.createModule({ name: '甲', playStatus: 'finished', kps: ['旧KP'] })
  const rows = [make('甲'), make('乙', '中幕', '乙正文', '二'), make('乙', '终幕', '最后一行', '二')]
  const preview = repo.tables.preview(rows)
  expect(preview.bySheet).toMatchObject([
    { sheet: '一', records: 1 },
    { sheet: '二', records: 2 }
  ])
  db.connection.exec(
    "CREATE TEMP TRIGGER fail_late BEFORE INSERT ON records WHEN NEW.name = '终幕' BEGIN SELECT RAISE(ABORT,'测试中断'); END"
  )
  expect(() => repo.tables.commit(rows, preview.token)).toThrow()
  db.close()
  start()
  expect(repo.snapshot().records).toHaveLength(0)
  expect(repo.snapshot().modules).toMatchObject([{ name: '甲', kps: ['旧KP'] }])
  expect(db.connection.prepare('SELECT maximum FROM module_sequences').all()).toMatchObject([{ maximum: 0 }])
  expect(save(rows)).toMatchObject({ records: 3, modules: 1 })
})
it('retains established status, updates the unique manual body, keeps a missing date, allows explicit date removal', () => {
  const row = { ...make('甲'), playDate: '2024-02-29', playStatus: 'running' as const }
  save([row])
  const saved = repo.snapshot().records[0]!
  const again = { ...row, playDate: undefined, manualContent: '换稿', playStatus: 'finished' as const }
  const old = repo.tables.preview([again])
  repo.updateRecord(saved.id, { manualContent: '更晚的编辑' })
  expect(() => repo.tables.commit([again], old.token)).toThrow(/预览/)
  expect(save([again])).toMatchObject({ updated: 1 })
  expect(repo.snapshot().modules[0]?.playStatus).toBe('running')
  expect(repo.findRecord(saved.id)).toMatchObject({ manualContent: '换稿', playDate: '2024-02-29' })
  repo.updateRecord(saved.id, { playDate: '', dateSource: 'none' })
  db.close()
  start()
  expect(repo.findRecord(saved.id).playDate).toBeUndefined()
  expect(repo.findRecord(saved.id).dateSource).toBe('none')
})
it('resets online detection without erasing offline content and never imports claimed status or fetch time', async () => {
  const row = {
    ...make('甲'),
    manualContent: undefined,
    link: 'https://log.weizaima.com/?key=demo',
    status: 'valid',
    fetchedAt: '2038-12-31'
  }
  save([row])
  const original = repo.snapshot().records[0]!
  expect(original.status).toBe('pending')
  expect(original.fetchedAt).toBeUndefined()
  const service = new SeaLogService(
    repo,
    path.join(directory, 'cache'),
    async () => new Response(JSON.stringify({ items: [{ message: '已完整保存' }] }))
  )
  const stored = await service.probe(original.id)
  const cache = path.join(directory, 'cache', 'records', original.id, 'raw.json')
  const bytes = fs.readFileSync(cache)
  const outcome = save([row])
  expect(outcome.updated).toBe(1)
  expect(repo.findRecord(original.id)).toMatchObject({
    status: 'pending',
    rawContent: stored.rawContent,
    cacheSourceUrl: row.link
  })
  expect(fs.readFileSync(cache)).toEqual(bytes)
  expect(repo.findRecord(original.id).rawContent?.messages[0]?.text).toBe('已完整保存')
})

it('applies a date-only row to one existing manual record, never to a missing or ambiguous session', () => {
  const manual=make('日期核对','归途','  保留全部内容\n123  ')
  save([manual])
  const old=repo.snapshot().records[0]!
  const patch={...manual,playDate:'2024-02-29',manualContent:undefined}
  expect(save([patch])).toMatchObject({records:0,updated:1,skipped:0})
  expect(repo.findRecord(old.id)).toMatchObject({manualContent:old.manualContent,playDate:patch.playDate,dateSource:'manual'})
  const missing={...patch,moduleName:'缺少场次',sessionName:'不存在',kps:['不能写入']}
  expect(save([missing])).toMatchObject({records:0,updated:0,skipped:1})
  expect(repo.snapshot().modules).toHaveLength(1)
  repo.createRecord({moduleId:old.moduleId,name:'归途',manualContent:'另一场'})
  const before=repo.snapshot().records
  expect(save([{...patch,playDate:'2025-12-25'}])).toMatchObject({records:0,updated:0,skipped:1})
  expect(repo.snapshot().records).toEqual(before)
})
