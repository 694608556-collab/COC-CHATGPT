import { it, expect } from 'vitest'
import { fetchRecord } from './network'
import { exampleBackup } from './fixtures'
import { previewBackup } from './backup'
import { createSnapshotJobSession } from './snapshot-job'
import type { LogbookPort } from './native'
import { stagedFetch, collectFetchChanges } from '../MobileApp/staged-fetch'

const link = 'https://log.weizaima.com/?key=public'
const send = (items: unknown[]) => ({
  fetchLog: async ({ url }: { url: string }) => ({ status: 200, url, text: JSON.stringify({ items }) })
})
import { applyEdit } from './edit'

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

async function seed() {
  const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
  const saved = await fetchRecord(send(oldLines), {
    ...base.records[0]!,
    link,
    rawContent: undefined,
    sourceType: 'online',
    manualContent: undefined
  })
  expect(saved.status).toBe('valid')
  return { ...base, records: [saved] }
}
it.each(variants)('拒绝 %s，单场和分批延迟读取一致', async (_name, items) => {
  const base = await seed(),
    saved = base.records[0]!
  const result = await fetchRecord(send(items), saved)
  expect(result.status).toBe('fetch_failed')
  expect(result.lastError).toMatch(/第 [24] 条/)
  expect(result.rawContent).toEqual(saved.rawContent)
  const meta = { ...saved, rawContent: undefined },
    snapshot = { ...base, records: [meta] }
  const { counts, guards } = await collectFetchChanges(snapshot, [meta], {
    deferred: new Set([meta.id]),
    read: async () => base
  })
  const worker = createSnapshotJobSession()
  const receipt = await worker({
    type: 'prepare-fetch-upload',
    snapshot,
    record: meta,
    text: JSON.stringify({ items }),
    oldCount: counts.get(meta.id),
    guard: guards.get(meta.id)
  })
  expect(receipt).toMatchObject({ record: { status: 'fetch_failed' } })
})
it.each([
  'https://log.weizaima.com?key=public',
  'http://LOG.weizaima.com/?key=public#new',
  'https://log.weizaima.com/?extra=1&key=%70ublic'
])('编辑同源 %s 不得清空基线', async (next) => {
  const base = await seed(),
    saved = base.records[0]!
  const edited = (
    await applyEdit(base, { kind: 'record', value: { ...saved, rawContent: undefined, link: next } })
  ).records[0]!
  expect(edited.rawContent).toEqual(saved.rawContent)
  expect(edited.cacheSourceUrl).toEqual(saved.cacheSourceUrl)
  expect(edited.fetchedAt).toEqual(saved.fetchedAt)
  expect(edited.status).toBe('valid')
  if (next.includes('#new')) expect(edited.link).toContain('#new')
  expect((await fetchRecord(send(oldLines.slice(0, 2)), edited)).lastError).toMatch(/3 条减至 2 条/)
})
it.each(['https://log.dice.zone/?key=public', 'https://log.weizaima.com/?key=Public'])(
  '不同服务或 key 可授权换源 %s',
  async (next) => {
    const base = await seed(),
      saved = base.records[0]!
    const edited = (await applyEdit(base, { kind: 'record', value: { ...saved, link: next } })).records[0]!
    expect(edited.rawContent).toBeUndefined()
    expect(edited.status).toBe('pending')
    expect((await fetchRecord(send(oldLines.slice(0, 2)), edited)).status).toBe('valid')
  }
)

it('只接受当前一次已备份的差异，不能放过缩短或尾部空壳', async () => {
  const saved = (await seed()).records[0]!
  const next = [oldLines[0], oldLines[2], add]
  let count = 0
  const approve = async (_name: string, change: string) => {
    expect(change).toContain('第 2 条')
    count++
    return true
  }
  for (const rows of [next.slice(0, 2), [...next, { id: 4, message: '' }]])
    expect((await fetchRecord(send(rows), saved, undefined, approve)).status).toBe('fetch_failed')
  expect(count).toBe(0)
  const fresh = await fetchRecord(send(next), saved, undefined, approve)
  expect(count).toBe(1)
  expect(fresh.rawContent?.messages.map((m) => m.id)).toEqual(['m1', 'm3', 'new4'])
  expect((await fetchRecord(send(next), saved)).status).toBe('fetch_failed')
  await expect(
    fetchRecord(send(next), saved, undefined, async () => {
      throw new Error('未能备份')
    })
  ).rejects.toThrow('备份')
})

it('同一平台编号不能掩盖实际来源 ID 被换掉', async () => {
  const base = await seed()
  const rows = oldLines.map((row) => ({ ...row, rawMsgId: 0, seaOriginal: { id: 'dummy' } }))
  const original = await fetchRecord(send(rows), { ...base.records[0]!, rawContent: undefined })
  const changed = await fetchRecord(send(rows.map((r, i) => (i === 1 ? { ...r, id: 'other' } : r))), original)
  expect(changed.status).toBe('fetch_failed')
  expect(changed.rawContent).toEqual(original.rawContent)
})
it.each(['approve', 'decline', 'backup-error', 'stale', 'batch'])(
  '暂存覆盖只允许单次、同一回包与同一库版本 %s',
  async (policy) => {
    const base = await seed(),
      saved = base.records[0]!
    const original = JSON.stringify(base)
    const events: string[] = []
    const port = {
      async fetchLog({ url }: { url: string }) {
        events.push('request')
        return { url, status: 200, text: JSON.stringify({ items: [oldLines[0], oldLines[2], add] }) }
      },
      async beginFetchBatch() {
        events.push('begin')
        return { id: 'batch' }
      },
      async beginSnapshotEdit({ expectedRevision }: { expectedRevision: number }) {
        expect(expectedRevision).toBe(7)
        events.push('write')
        return { id: 'upload' }
      },
      async appendSnapshotEdit() {},
      async cancelSnapshotEdit() {},
      async stageFetchResult({ preserveRecord }: { preserveRecord: boolean }) {
        events.push(preserveRecord ? 'preserve' : 'replace')
        return { preserved: preserveRecord }
      },
      async finishFetchBatch() {
        events.push('finish')
        if (policy === 'stale') throw new Error('revision')
        return { revision: 8, exportedAt: 'next' }
      },
      async cancelFetchBatch() {
        events.push('cancel')
      }
    } as unknown as LogbookPort
    const update = stagedFetch(
      port,
      base,
      [saved.id],
      7,
      () => {},
      () => {},
      undefined,
      {
        signal: policy === 'batch' ? new AbortController().signal : undefined,
        confirmDifference: async (_name, reason) => {
          events.push('ask')
          expect(reason).toContain('第 2 条')
          if (policy === 'decline') return false
          if (policy === 'backup-error') throw new Error('备份未通过')
          events.push('verified')
          return true
        }
      }
    )
    if (policy === 'backup-error' || policy === 'stale')
      await expect(update).rejects.toThrow(policy === 'stale' ? 'revision' : '备份未通过')
    else expect((await update).saved?.revision).toBe(policy === 'approve' ? 8 : undefined)
    const steps = ['begin', 'request', ...(policy === 'batch' ? [] : ['ask'])]
    if (policy === 'backup-error') steps.push('cancel')
    else if (policy === 'batch' || policy === 'decline') steps.push('write', 'preserve', 'cancel')
    else steps.push('verified', 'write', 'replace', 'finish', ...(policy === 'stale' ? ['cancel'] : []))
    expect(events).toEqual(steps)
    expect(JSON.stringify(base)).toBe(original)
  }
)
