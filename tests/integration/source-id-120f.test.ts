import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { SeaLogService } from '../../src/main/sea-log-service'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { renderLogText, renderRawLogJson } from '../../src/shared/document-renderer'
import { DEFAULT_FILTER_PRESET, type SessionRecord } from '../../src/shared/types'
import { normalizeSeaResponse } from '../../src/shared/sea-log'

const link = 'https://log.weizaima.com/?key=offline'
const time = '2026-01-02 12:30:00'
const receipt = {
  id: 'dice-receipt-1',
  nickname: '海豹骰子',
  isDice: true,
  text: '虚构调查员进行侦查检定：D100=42/70 成功',
  time
}
const rows = [
  { id: 'speech-a', nickname: '虚构甲', text: '调查开始', time },
  receipt,
  { id: 'speech-b', nickname: '虚构乙', text: '继续调查', time }
]

function projection(record: SessionRecord) {
  const log = record.rawContent!
  const stats = emptyStats()
  countRecord(stats, record)
  return {
    count: log.messages.length,
    total: stats.total,
    d100: stats.d100,
    raw: renderRawLogJson(log),
    txt: renderLogText(log, { ...DEFAULT_FILTER_PRESET, simplifyRolls: false }),
    simple: renderLogText(log, { ...DEFAULT_FILTER_PRESET, simplifyRolls: true })
  }
}

it('同号回执拒收，不能确认绕过，SQLite、缓存、导出与重开统计不变，同文异号正常追加', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logbook-id-'))
  const cache = path.join(root, 'cache')
  const approve = vi.fn(async () => true)
  const preserve = vi.fn(async () => {})
  let body: unknown = { items: [...rows, receipt] }
  function open() {
    const db = new AppDatabase(path.join(root, 'test.sqlite'))
    db.initialize()
    const repo = new AppRepository(db, path.join(root, 'archive'))
    const service = new SeaLogService(repo, cache, async () => new Response(JSON.stringify(body)), approve, {
      confirm: approve,
      preserve
    })
    return { db, repo, service }
  }
  let app = open()
  try {
    const { id } = app.repo.createRecord({
      moduleId: app.repo.createModule({ name: '合成测试', playStatus: 'running' }).id,
      link
    })
    const file = path.join(cache, 'records', id, 'raw.json')
    expect((await app.service.probe(id)).status).toBe('fetch_failed')
    expect(app.repo.findRecord(id).rawContent).toBeUndefined()
    expect(fs.existsSync(file)).toBe(false)
    body = { items: rows }
    expect((await app.service.probe(id)).status).toBe('valid')
    const original = app.repo.findRecord(id)
    const before = projection(original)
    expect(before).toMatchObject({ count: 3, total: 1, d100: 1 })
    const bytes = fs.readFileSync(file)
    for (const items of [
      [...rows, receipt],
      [...rows, { ...receipt, text: '改写回执', rawMsgId: 'other' }],
      [...rows, { ...receipt, id: undefined, uuid: receipt.id }]
    ]) {
      for (body of [{ items }, { data: deflateSync(JSON.stringify({ items })).toString('base64') }]) {
        const result = await app.service.probe(id)
        expect(result.status).toBe('fetch_failed')
        expect(result.lastError).toMatch(/第 4 条与第 2 条的消息 ID 重复/)
        expect(app.repo.findRecord(id)).toEqual(original)
        expect(fs.readFileSync(file)).toEqual(bytes)
      }
    }
    expect(approve).not.toHaveBeenCalled()
    expect(preserve).not.toHaveBeenCalled()
    await expect(
      app.service.changeSource(id, { link: link + '-other', expectedUpdatedAt: original.updatedAt })
    ).rejects.toThrow('消息 ID 重复')
    expect(app.repo.findRecord(id)).toEqual(original)
    app.db.close()
    app = open()
    expect(app.repo.findRecord(id)).toEqual(original)
    expect(projection(app.repo.findRecord(id))).toEqual(before)
    expect(fs.readFileSync(file)).toEqual(bytes)
    body = { items: [...rows, { ...receipt, id: 'dice-receipt-2' }] }
    for (let i = 0; i < 2; i++) {
      expect((await app.service.probe(id)).status).toBe('valid')
      expect(projection(app.repo.findRecord(id))).toMatchObject({ count: 4, total: 2, d100: 2 })
    }
  } finally {
    app.db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('旧版磁盘缓存含同号行仍可读取，重新获取不删旧行、不覆盖缓存', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logbook-legacy-id-'))
  const cache = path.join(root, 'cache')
  const db = new AppDatabase(path.join(root, 'test.sqlite'))
  try {
    db.initialize()
    const repo = new AppRepository(db, path.join(root, 'archive'))
    const { id } = repo.createRecord({
      moduleId: repo.createModule({ name: '旧缓存测试', playStatus: 'running' }).id,
      link
    })
    let body = { items: rows }
    const service = new SeaLogService(repo, cache, async () => new Response(JSON.stringify(body)))
    const saved = await service.probe(id)
    const log = saved.rawContent!
    log.messages.push({ ...log.messages[1]!, order: 3 })
    const file = path.join(cache, 'records', id, 'raw.json')
    const old = JSON.stringify({ sourceUrl: link, fetchedAt: saved.fetchedAt, log })
    fs.writeFileSync(file, old)
    db.connection.prepare('UPDATE records SET raw_json=NULL WHERE id=?').run(id)
    const metadata = repo.findRecord(id)
    expect(service.readValidCache(id)?.messages).toHaveLength(4)
    body = { items: [...rows, receipt] }
    expect((await service.probe(id)).status).toBe('fetch_failed')
    expect(repo.findRecord(id)).toEqual(metadata)
    expect(service.readValidCache(id)?.messages.map((m) => m.id)).toEqual(body.items.map((m) => m.id))
    expect(fs.readFileSync(file, 'utf8')).toEqual(old)
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('主编号按别名优先级选择，零有效，平台占位、无号、同文、跨场、合成号碰撞均不吞行', () => {
  const ids = (items: object[]) =>
    normalizeSeaResponse(items.map((m) => ({ text: '同文', ...m }))).messages.map((m) => m.id)
  expect(() => ids([{ id: 0 }, { messageId: '0' }])).toThrow('消息 ID 重复')
  expect(() => ids([{ id: ' ', messageId: '42 ' }, { uuid: 42 }])).toThrow('消息 ID 重复')
  expect(() => ids([{ id: 'message-2' }, { id: 'message-2' }])).toThrow('消息 ID 重复')
  expect(ids([{ id: 0 }, { id: '00' }, { id: 'A' }, { id: 'a' }])).toEqual(['0', '00', 'A', 'a'])
  const items = [
    { rawMsgId: 0 },
    { rawMsgId: 0 },
    { id: 'message-1', rawMsgId: 0 },
    { id: 'message-5', rawMsgId: 0 }
  ]
  for (let i = 0; i < 2; i++) expect(ids(items)).toEqual(['message-6', 'message-2', 'message-1', 'message-5'])
  expect(ids([{ id: 1e20 }, { id: 1e20 }])).toEqual(['message-1', 'message-2'])
  expect(
    ids([
      { id: 1, messageId: 'constant' },
      { id: 2, messageId: 'constant' }
    ])
  ).toEqual(['1', '2'])
})
