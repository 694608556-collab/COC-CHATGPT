import { expect, it } from 'vitest'
import { parseSeaLogUrl, buildSeaApiUrl, isAllowedSeaRedirect } from '../../../src/shared/sea-source'
import { recordGaps, recordHealth, refreshWarning } from '../../../src/shared/record-health'
import type { SessionRecord } from '../../../src/shared/types'

const source = 'https://log.dice.zone/?key=test%2Bonly#read%23only'
const api = 'https://log-api.dice.zone/api/dice/load_data?key=test%2Bonly&password=read%23only'
const ordinary = 'https://dice-api.weizaima.com/dice/api/load_data'

it('isolates log providers on every hop, including same-shaped links', () => {
  expect(buildSeaApiUrl(parseSeaLogUrl(source))).toBe(api)
  expect(buildSeaApiUrl(parseSeaLogUrl('http://log.weizaima.com/?key=test'))).toBe(ordinary + '?key=test')
  expect(isAllowedSeaRedirect(api, api)).toBe(true)
  expect(isAllowedSeaRedirect(ordinary, api)).toBe(false)
  expect(isAllowedSeaRedirect(api, ordinary)).toBe(false)
  for (const host of [
    'log.dice.zone.example.org',
    'user@log.dice.zone',
    'log.dice.zone:8443',
    'log-api.dice.zone'
  ]) {
    expect(() => parseSeaLogUrl('https://' + host + '/?key=test')).toThrow()
  }
})

it('separates stored content from network status and reports only ranges for missing numbers', () => {
  const row: SessionRecord = {
    id: 'r',
    moduleId: 'm',
    sourceType: 'online',
    status: 'valid',
    dateSource: 'none',
    name: '第 1 场',
    sequenceNo: 1,
    link: source,
    order: 0,
    createdAt: '',
    updatedAt: '',
    fetchedAt: 'today'
  }
  expect(recordHealth(row)).toMatchObject({ saved: false, issue: true, label: '链接有效 · 待保存' })
  expect(recordHealth({ ...row, status: 'invalid' }, new Set(['r']))).toMatchObject({
    saved: true,
    issue: true,
    label: '链接失效或无权访问 · 本机可读'
  })
  expect(recordHealth({ ...row, sourceType: 'manual', manualContent: '手动正文' })).toMatchObject({
    saved: true,
    manual: true,
    issue: false
  })
  expect(recordGaps([{ ...row, name: '第 ３ 场' }, row, { ...row, name: '第 11 场' }, row])).toEqual([
    '2',
    '4–10'
  ])
  expect(refreshWarning(0, { parserVersion: 2, messages: [] })).toBeUndefined()
  expect(refreshWarning(7, { parserVersion: 2, messages: [] })).toContain('7 条减至 0 条')
})

import { zlibSync } from 'fflate'
import { fetchRecord } from './network'
import { exampleBackup } from './fixtures'
import { previewBackup } from './backup'
import { collectFetchChanges } from '../MobileApp/staged-fetch'
import { createSnapshotJobSession } from './snapshot-job'

it('round trips zone log in the worker, retaining local text on abbreviated responses', async () => {
  const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
  const before = { ...base.records[0]!, link: source, rawContent: undefined }
  const payload = (n: number) =>
    JSON.stringify({
      client: 'SealDice',
      data: Buffer.from(
        zlibSync(
          new TextEncoder().encode(
            JSON.stringify({
              items: Array.from({ length: n }, (_, i) => ({
                id: 'msg' + i,
                nickname: '测试',
                message: '公开消息' + i
              }))
            })
          )
        )
      ).toString('base64')
    })
  const port = (n: number) => ({
    fetchLog: async ({ url }: { url: string }) => {
      expect(url).toBe(api)
      return { url, status: 200, text: payload(n) }
    }
  })
  const old = await fetchRecord(port(3), before)
  expect(old.rawContent?.messages[2]?.text).toBe('公开消息2')
  const short = await fetchRecord(port(2), old)
  expect(short.status).toBe('fetch_failed')
  expect(short.rawContent).toEqual(old.rawContent)
  expect(short.lastError).toContain('3 条减至 2 条')
  const snapshot = { ...base, records: [before] }
  const { counts, edited } = await collectFetchChanges(snapshot, [before], {
    deferred: new Set([before.id]),
    read: async () => ({ ...base, records: [old] })
  })
  expect(counts.get(before.id)).toBe(3)
  expect(edited.size).toBe(0)
  const worker = createSnapshotJobSession()
  const result = await worker({
    type: 'prepare-fetch-upload',
    snapshot,
    record: before,
    text: payload(2),
    oldCount: counts.get(before.id)
  })
  expect(result).toMatchObject({
    record: { status: 'fetch_failed', lastError: expect.stringContaining('3 条减至 2 条') }
  })
  await expect(
    fetchRecord({ fetchLog: async () => ({ url: ordinary, status: 200, text: payload(4) }) }, old)
  ).rejects.toThrow('不受信任')
})

it('explains unsupported binary formats and old app shells without exposing URLs', async () => {
  const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
  const row = { ...base.records[0]!, link: source }
  for (const client of ['Parquet', 'DiceNext']) {
    const result = await fetchRecord(
      {
        fetchLog: async () => ({ status: 200, url: api, text: JSON.stringify({ client, data: 'malformed' }) })
      },
      row
    )
    expect(result.lastError).toContain(client)
    expect(result.rawContent).toEqual(row.rawContent)
  }
  const unsupported = await fetchRecord(
    {
      fetchLog: async () => {
        throw new Error('不支持此日志请求。' + api)
      }
    },
    row
  )
  expect(unsupported.lastError).toContain('原生版本')
  expect(unsupported.lastError).not.toContain('password')
  expect(unsupported.status).toBe('fetch_failed')
})
