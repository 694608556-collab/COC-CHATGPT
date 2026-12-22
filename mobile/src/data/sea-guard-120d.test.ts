import { it, expect } from 'vitest'
import { fetchRecord } from './network'
import { exampleBackup } from './fixtures'
import { previewBackup } from './backup'
import { createSnapshotJobSession } from './snapshot-job'
import { collectFetchChanges } from '../MobileApp/staged-fetch'

const link = 'https://log.weizaima.com/?key=public'
const send = (items: unknown[]) => ({
  fetchLog: async ({ url }: { url: string }) => ({ status: 200, url, text: JSON.stringify({ items }) })
})
const rows = Array.from({ length: 513 }, (_, n) => ({ id: 'm' + n, message: '第' + n + '句' }))
const bad = rows.map((m) => ({ section: m.id }))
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
  return { base, saved, clean }
}
it('rejects 513 sections or a single emptied speech, leaving all 513 original lines readable', async () => {
  const { saved } = await seed()
  const blank = rows.map((m, i) => (i === 255 ? { ...m, message: '', nickname: '玩家' } : m))
  for (const item of [bad, [...bad, ...rows], blank]) {
    const rejected = await fetchRecord(send(item), saved)
    expect(rejected.status).toBe('fetch_failed')
    expect(rejected.rawContent?.messages.map((m) => m.text)).toEqual(rows.map((m) => m.message))
    expect(rejected.fetchedAt).toBe(saved.fetchedAt)
  }
})
it('retains the previous body on a failed deferred worker upload', async () => {
  const { base, saved } = await seed()
  const meta = { ...saved, rawContent: undefined }
  const snapshot = { ...base, records: [meta] }
  const changes = await collectFetchChanges(snapshot, [meta], {
    deferred: new Set([meta.id]),
    read: async () => ({ ...base, records: [saved] })
  })
  const worker = createSnapshotJobSession()
  const prepared = await worker({
    type: 'prepare-fetch-upload',
    snapshot,
    record: meta,
    oldCount: changes.counts.get(meta.id),
    text: JSON.stringify({ items: bad })
  })
  expect(prepared).toMatchObject({
    record: { status: 'fetch_failed', lastError: expect.stringMatching(/未替换|保留/) }
  })
})
it('allows a log entirely composed of attachments and supports well-formed blank items', async () => {
  const { clean } = await seed()
  const url = 'https://example.invalid/smile.webp'
  const item = await fetchRecord(
    send([
      { images: [], attachments: [{ src: url }] },
      { text: '', imageList: [url] }
    ]),
    clean
  )
  expect(item.rawContent?.messages.map((m) => m.images[0]?.url)).toEqual([url, url])
  const more = await fetchRecord(
    send([
      { id: 1, message: '', nickname: '玩家' },
      { type: 'event', event: '加入了本群' },
      { message: '继续' }
    ]),
    clean
  )
  expect(more.rawContent?.messages.map((m) => m.text)).toEqual(['', '加入了本群', '继续'])
})

import { stagedFetch } from '../MobileApp/staged-fetch'
import type { LogbookPort } from './native'

function storage(fetchLog: LogbookPort['fetchLog']) {
  const seen = { saved: 0, cancelled: 0, kept: 0, staged: 0 }
  const port = {
    fetchLog,
    async beginFetchBatch() {
      return { id: 'b' }
    },
    async beginSnapshotEdit() {
      return { id: 's' }
    },
    async appendSnapshotEdit() {},
    async cancelSnapshotEdit() {},
    async stageFetchResult({ preserveRecord }: { preserveRecord?: boolean }) {
      seen.staged++
      if (preserveRecord) seen.kept++
      return { preserved: !!preserveRecord }
    },
    async finishFetchBatch() {
      seen.saved++
      return { revision: 2, exportedAt: '2026-10-10' }
    },
    async cancelFetchBatch() {
      seen.cancelled++
    }
  } as unknown as LogbookPort
  return { seen, port }
}
it('does not publish a batch of only rejected refreshes, and skips the old row in a mixed batch', async () => {
  const { base, saved } = await seed()
  const { seen, port } = storage(async ({ url }) =>
    send(url.includes('other') ? rows : bad).fetchLog({ url })
  )
  const one = await stagedFetch(
    port,
    { ...base, records: [saved] },
    [saved.id],
    1,
    () => {},
    () => {}
  )
  expect(one.saved).toBeUndefined()
  expect(seen.saved).toBe(0)
  expect(seen.cancelled).toBe(1)
  const other = { ...saved, id: 'r2', link: link + 'other', cacheSourceUrl: undefined, rawContent: undefined }
  const more = await stagedFetch(
    port,
    { ...base, records: [saved, other] },
    [saved.id, other.id],
    1,
    () => {},
    () => {}
  )
  expect(more.saved?.revision).toBe(2)
  expect([...more.preserved]).toEqual([saved.id])
  expect(more.fetched.map((r) => r.status)).toEqual(['fetch_failed', 'valid'])
  expect(seen.kept).toBe(2)
})
it('requires explicit consent before a text log is replaced with attachments', async () => {
  const { base, clean } = await seed()
  const original = await fetchRecord(send([rows[0]]), clean)
  const incoming = send([{ attachments: ['https://example.invalid/only.webp'] }])
  expect((await fetchRecord(incoming, original)).status).toBe('fetch_failed')
  expect((await fetchRecord(incoming, original, () => true)).rawContent?.messages[0]?.images).toHaveLength(1)
  const { seen, port } = storage(incoming.fetchLog)
  let asked = 0
  const ok = await stagedFetch(
    port,
    { ...base, records: [original] },
    [original.id],
    1,
    () => {},
    () => {},
    undefined,
    {
      confirmMedia: () => {
        asked++
        return true
      }
    }
  )
  expect(ok.fetched[0]?.status).toBe('valid')
  expect(asked).toBe(1)
  expect(seen.saved).toBe(1)
})
it('cancels a six-record batch during the first four downloads, without staging late results', async () => {
  const { base, clean } = await seed()
  const controller = new AbortController()
  const records = Array.from({ length: 6 }, (_, i) => ({ ...clean, id: 'r' + i, link: link + i }))
  let sent = 0
  const { seen, port } = storage(async ({ url }) => {
    sent++
    if (sent === 4) controller.abort()
    return send([{ message: '公开新正文' }]).fetchLog({ url })
  })
  await expect(
    stagedFetch(
      port,
      { ...base, records },
      records.map((r) => r.id),
      1,
      () => {},
      () => {},
      undefined,
      { signal: controller.signal }
    )
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(sent).toBe(4)
  expect(seen).toEqual({ saved: 0, cancelled: 1, kept: 0, staged: 0 })
})

it('checks every line of a 7000-message log and refuses an equally long catalogue or a malformed final message', async () => {
  const { clean } = await seed()
  const rows = Array.from({ length: 7000 }, (_, n) => ({
    id: 'm' + n,
    message: '第' + n + '句\n' + '小队走向车站。'.repeat(5)
  }))
  const saved = await fetchRecord(send(rows), clean)
  expect(saved.status).toBe('valid')
  const original = rows.map((r) => r.message)
  expect(saved.rawContent?.messages.map((m) => m.text)).toEqual(original)
  const invalid = rows.map(({ id }) => ({ section: id }))
  for (const data of [invalid, [...rows.slice(0, -1), invalid[6999]]]) {
    const result = await fetchRecord(send(data), saved)
    expect(result.status).toBe('fetch_failed')
    expect(result.rawContent?.messages.map((m) => m.text)).toEqual(original)
  }
})
it('stages exactly 38 healthy appends and preserves the other 76 prior records in a mixed batch of 114', async () => {
  const { base, clean } = await seed()
  const original = await fetchRecord(send(rows.slice(0, 3)), clean)
  const source = Array.from({ length: 114 }, (_, index) => {
    const link = 'https://log.weizaima.com/?key=local-' + index
    return {
      ...original,
      id: 'r' + index,
      link,
      cacheSourceUrl: link,
      rawContent: { ...original.rawContent!, sourceUrl: link }
    }
  })
  const { port, seen } = storage(async ({ url }) => {
    const index = Number(url.match(/local-(\d+)/)?.[1])
    if (!Number.isSafeInteger(index)) throw new Error('unexpected address')
    const incoming =
      index % 3 === 1 ? rows.slice(0, 4) : index % 3 === 0 ? bad.slice(0, 3) : [rows[0], bad[1], rows[2]]
    return send(incoming).fetchLog({ url })
  })
  const result = await stagedFetch(
    port,
    { ...base, records: source },
    source.map((r) => r.id),
    1,
    () => {},
    () => {}
  )
  expect(result.saved?.revision).toBe(2)
  expect(result.fetched).toHaveLength(114)
  expect(seen).toEqual({ saved: 1, cancelled: 0, kept: 76, staged: 114 })
  for (const [index, record] of source.entries()) {
    expect(result.preserved.has(record.id)).toBe(index % 3 !== 1)
    expect(result.fetched.find((r) => r.id === record.id)?.status).toBe(
      index % 3 === 1 ? 'valid' : 'fetch_failed'
    )
    expect(record.rawContent.messages.map((m) => m.text)).toEqual(rows.slice(0, 3).map((m) => m.message))
  }
})
it('accepts pure structured attachment segments while preserving raw image information', async () => {
  const { clean } = await seed()
  const image = { type: 'image', data: { url: 'https://example.invalid/synthetic.jpg', width: 340 } }
  const result = await fetchRecord(send([{ message: [image] }]), clean)
  expect(result.status).toBe('valid')
  expect(result.rawContent?.messages[0]?.images[0]?.url).toBe(image.data.url)
  expect(result.rawContent?.messages[0]?.raw).toMatchObject({ message: [image] })
})
