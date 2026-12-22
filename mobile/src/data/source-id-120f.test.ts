import { deflateSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { fetchRecord } from './network'
import { stagedFetch } from '../MobileApp/staged-fetch'
import { exampleBackup } from './fixtures'
import { previewBackup } from './backup'
import { normalizeSeaResponse } from './sea-parser'
import type { LogbookPort } from './native'
import { countRecord, emptyStats } from '../../../src/shared/insights'
import type { SessionRecord } from '../../../src/shared/types'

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

const send = (items: unknown[], compressed = false) => ({
  fetchLog: async ({ url }: { url: string }) => ({
    status: 200,
    url,
    text: JSON.stringify(
      compressed ? { data: deflateSync(JSON.stringify({ items })).toString('base64') } : { items }
    )
  })
})

async function seed() {
  const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
  const clean = {
    ...base.records[0]!,
    link,
    rawContent: undefined,
    sourceType: 'online' as const,
    manualContent: undefined
  }
  const saved = await fetchRecord(send(rows), clean)
  expect(saved.status).toBe('valid')
  return { base, clean, saved }
}

function projection(record: SessionRecord) {
  const stats = emptyStats()
  countRecord(stats, record)
  return [record.rawContent?.messages.length, stats.total, stats.d100]
}

it('直接获取与压缩响应均在确认前拒收同号，保留旧文、摘要及统计，同文异号正常追加', async () => {
  const { clean, saved } = await seed()
  const approve = vi.fn(async () => true)
  const original = JSON.stringify(saved)
  expect(projection(saved)).toEqual([3, 1, 1])
  for (const compressed of [false, true]) {
    for (const extra of [
      receipt,
      { ...receipt, text: '回执被改写' },
      { ...receipt, id: undefined, messageId: receipt.id }
    ]) {
      const incoming = send([...rows, extra], compressed)
      const initial = await fetchRecord(incoming, clean, approve, approve)
      expect(initial.status).toBe('fetch_failed')
      expect(initial.rawContent).toBeUndefined()
      const rejected = await fetchRecord(incoming, saved, approve, approve)
      expect(rejected.status).toBe('fetch_failed')
      expect(rejected.lastError).toMatch(/第 4 条与第 2 条的消息 ID 重复/)
      expect(rejected.rawContent).toEqual(saved.rawContent)
      expect(projection(rejected)).toEqual([3, 1, 1])
    }
    const next = await fetchRecord(
      send([...rows, { ...receipt, id: 'dice-receipt-2' }], compressed),
      saved,
      approve,
      approve
    )
    expect(next.status).toBe('valid')
    expect(projection(next)).toEqual([4, 2, 2])
  }
  expect(approve).not.toHaveBeenCalled()
  expect(JSON.stringify(saved)).toBe(original)
})

it('stagedFetch 处理延迟加载的原文时只保留旧场次，不触发确认或提交，混批其余合法场次仍可提交', async () => {
  const { base, clean, saved } = await seed()
  const before = JSON.stringify(saved)
  const approve = vi.fn(async () => true)
  const finish = vi.fn(async () => ({ revision: 8, exportedAt: 'next' }))
  const cancel = vi.fn(async () => {})
  const stage = vi.fn(async ({ preserveRecord }: { preserveRecord: boolean }) => ({
    preserved: preserveRecord
  }))
  const port = {
    fetchLog: ({ url }: { url: string }) =>
      send(url.includes('second') ? rows : [...rows, receipt], true).fetchLog({ url }),
    async beginFetchBatch() {
      return { id: 'batch' }
    },
    async beginSnapshotEdit() {
      return { id: 'upload' }
    },
    async appendSnapshotEdit() {},
    async cancelSnapshotEdit() {},
    stageFetchResult: stage,
    finishFetchBatch: finish,
    cancelFetchBatch: cancel
  } as unknown as LogbookPort
  const meta = { ...saved, rawContent: undefined }
  const previous = {
    deferred: new Set([saved.id]),
    read: async () => ({ ...base, records: [saved] })
  }
  const run = (records: SessionRecord[]) =>
    stagedFetch(
      port,
      { ...base, records },
      records.map((r) => r.id),
      7,
      () => {},
      () => {},
      previous,
      {
        confirmMedia: approve,
        confirmDifference: approve
      }
    )
  const rejected = await run([meta])
  expect(rejected.fetched[0]).toMatchObject({
    status: 'fetch_failed',
    lastError: expect.stringContaining('消息 ID 重复')
  })
  expect([...rejected.preserved]).toEqual([saved.id])
  expect(rejected.saved).toBeUndefined()
  expect(stage).toHaveBeenCalledWith(expect.objectContaining({ preserveRecord: true }))
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(finish).not.toHaveBeenCalled()
  const accepted = await run([
    meta,
    { ...clean, id: 'r-second', link: link + 'second', cacheSourceUrl: undefined }
  ])
  expect(accepted.fetched.map((r) => r.status)).toEqual(['fetch_failed', 'valid'])
  expect([...accepted.preserved]).toEqual([saved.id])
  expect(accepted.saved?.revision).toBe(8)
  expect(finish).toHaveBeenCalledTimes(1)
  expect(approve).not.toHaveBeenCalled()
  expect(JSON.stringify(saved)).toBe(before)
})

it('预览旧备份中的同号行不丢正文，再次刷新不接纳重复候选', async () => {
  const { saved } = await seed()
  const log = saved.rawContent!
  log.messages.push({ ...log.messages[1]!, order: 3 })
  const backup = { ...exampleBackup(), records: [saved] }
  const restored = (await previewBackup(new TextEncoder().encode(JSON.stringify(backup)))).snapshot
    .records[0]!
  expect(restored.rawContent?.messages.map((m) => m.id)).toEqual([...rows, receipt].map((m) => m.id))
  const rejected = await fetchRecord(send([...rows, receipt]), restored)
  expect(rejected.status).toBe('fetch_failed')
  expect(rejected.rawContent).toEqual(restored.rawContent)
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
