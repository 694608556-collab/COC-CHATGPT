import { expect, it } from 'vitest'
import { parseSeaLogUrl, buildSeaApiUrl, isAllowedSeaRedirect } from '../src/shared/sea-source'
import { recordGaps, recordHealth, refreshWarning } from '../src/shared/record-health'
import type { SessionRecord } from '../src/shared/types'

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
