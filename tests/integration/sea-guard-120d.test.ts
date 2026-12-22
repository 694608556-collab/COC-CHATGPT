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
const toc = ['概览', '团员', '设置'].map((section) => ({ section }))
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
it('never replaces a saved log or raw.json with a same-length HTTP 200 catalogue, including after relaunch', async () => {
  await service.probe(id)
  const before = repo.findRecord(id),
    bytes = fs.readFileSync(cache()),
    modified = fs.statSync(cache()).mtimeMs
  expect(before.rawContent?.messages.map((m) => m.text)).toEqual(['首幕', '中幕', '终幕'])
  body = { items: toc }
  const attempt = await service.probe(id)
  expect(attempt.status).toBe('fetch_failed')
  expect(attempt.lastError).toMatch(/保留|未替换/)
  expect(repo.findRecord(id)).toEqual(before)
  expect(fs.readFileSync(cache())).toEqual(bytes)
  expect(fs.statSync(cache()).mtimeMs).toBe(modified)
  db.close()
  open()
  expect(repo.findRecord(id)).toEqual(before)
  expect(service.readValidCache(id)?.messages.map((m) => m.text)).toEqual(['首幕', '中幕', '终幕'])
  expect(fs.readFileSync(cache())).toEqual(bytes)
})

it.each([
  ['more rows', [...toc, ...toc]],
  ['mixed directory', [scenes[0], toc[1], scenes[2]]],
  ['intruder', [scenes[0], true, scenes[1], scenes[2]]],
  ['whole log blank', scenes.map((s) => ({ ...s, message: '\u200b' }))],
  [
    'an empty record where the second spoken message used to be',
    [scenes[0], { ...scenes[1], nickname: 'KP', time: 1, message: '' }, scenes[2]]
  ],
  ['invalid image', [scenes[0], { attachments: [{ url: 'javascript:void(0)' }] }, scenes[2]]],
  ['fake named rows', scenes.map((s) => ({ id: s.id, nickname: 'KP', time: 1 }))],
  ['empty array', []]
] as const)('does not publish %s', async (_kind, items) => {
  await service.probe(id)
  const old = repo.findRecord(id)
  const original = fs.readFileSync(cache())
  body = { items }
  expect((await service.probe(id)).status).toBe('fetch_failed')
  db.close()
  open()
  expect(repo.findRecord(id)).toEqual(old)
  expect(fs.readFileSync(cache())).toEqual(original)
})

it('accepts attachment-only logs and refreshes them without needing a text message', async () => {
  const url = 'https://example.invalid/asset'
  body = {
    data: {
      items: [
        { images: [], attachments: [{ url, alt: '合照' }] },
        { text: '', imageList: [url] }
      ]
    }
  }
  const result = await service.probe(id)
  expect(result.status).toBe('valid')
  expect(result.rawContent?.messages.map((m) => m.images[0]?.url)).toEqual([url, url])
  body = { items: [{ images: [url] }, { attachments: [{ src: url }] }, { type: 'image', url }] }
  expect((await service.probe(id)).status).toBe('valid')
  db.close()
  open()
  expect(repo.findRecord(id).rawContent?.messages.map((m) => m.images[0]?.url)).toEqual([url, url, url])
  expect(JSON.parse(fs.readFileSync(cache(), 'utf8')).log.messages[1].images[0].url).toBe(url)
})
it('allows genuine blank messages, anonymous speakers, typed events and authored text', async () => {
  body = {
    items: [
      { id: 'orig', time: 42, message: '' },
      { message: '正片', nickname: '' },
      { type: 'system', event: { type: 'join', text: '加入群聊' } }
    ]
  }
  expect((await service.probe(id)).rawContent?.messages.map((m) => m.text)).toEqual(['', '正片', '加入群聊'])
  expect((await service.probe(id)).status).toBe('valid')
})
it('does not populate the disk cache for an invalid first response', async () => {
  body = { items: toc }
  expect((await service.probe(id)).status).toBe('fetch_failed')
  expect(repo.findRecord(id).rawContent).toBeUndefined()
  expect(fs.existsSync(cache())).toBe(false)
})

it('rolls back before replacing the database if the cache cannot be staged', async () => {
  await service.probe(id)
  const before = repo.findRecord(id),
    data = fs.readFileSync(cache())
  body = { items: [...scenes, { message: '第四句' }] }
  const fault = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
    throw new Error('out of space')
  })
  try {
    await expect(service.probe(id)).rejects.toThrow('缓存')
  } finally {
    fault.mockRestore()
  }
  db.close()
  open()
  expect(repo.findRecord(id)).toEqual(before)
  expect(fs.readFileSync(cache())).toEqual(data)
})
it('recovers a committed body if cache publication is interrupted before rename', async () => {
  await service.probe(id)
  const bytes = fs.readFileSync(cache())
  body = { items: [...scenes, { message: '第四句' }] }
  const fault = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('locked')
  })
  try {
    expect((await service.probe(id)).lastError).toContain('缓存')
  } finally {
    fault.mockRestore()
  }
  expect(fs.readFileSync(cache())).toEqual(bytes)
  db.close()
  open()
  expect(repo.findRecord(id).rawContent?.messages.map((m) => m.text)).toEqual([
    '首幕',
    '中幕',
    '终幕',
    '第四句'
  ])
  expect(JSON.parse(fs.readFileSync(cache(), 'utf8')).log).toEqual(
    JSON.parse(JSON.stringify(repo.findRecord(id).rawContent))
  )
})
it('keeps the old source until an explicit valid replacement, including a shorter new log', async () => {
  const good = await service.probe(id)
  const previous = fs.readFileSync(cache())
  const next = 'https://log.weizaima.com/?key=other'
  body = { items: toc }
  const patch = { link: next, expectedUpdatedAt: good.updatedAt }
  await expect(service.changeSource(id, patch)).rejects.toThrow('未替换')
  expect(repo.findRecord(id)).toEqual(good)
  expect(fs.readFileSync(cache())).toEqual(previous)
  body = { items: scenes.slice(0, 2) }
  const saved = await service.changeSource(id, patch)
  expect(saved).toMatchObject({ status: 'valid', link: next, cacheSourceUrl: next, playDate: good.playDate })
  expect(saved.rawContent?.messages.map((m) => m.text)).toEqual(['首幕', '中幕'])
  db.close()
  open()
  expect(service.readValidCache(id)?.messages).toHaveLength(2)
  expect(JSON.parse(fs.readFileSync(cache(), 'utf8')).sourceUrl).toEqual(next)
})
it('guards a text-to-attachment source change until confirmation on the exact candidate', async () => {
  const before = await service.probe(id)
  const images = scenes.map(() => ({ attachments: ['https://example.invalid/asset.png'] }))
  body = { items: images }
  expect((await service.probe(id)).status).toBe('fetch_failed')
  expect(repo.findRecord(id)).toEqual(before)
  const confirm = vi.fn(async () => true)
  const approved = new SeaLogService(
    repo,
    path.join(root, 'cache'),
    async () => new Response(JSON.stringify(body)),
    confirm
  )
  expect((await approved.probe(id)).status).toBe('valid')
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(repo.findRecord(id).rawContent?.messages[2]?.images[0]?.url).toContain('asset.png')
})

it('cancels an in-flight single check before a late successful response can reach storage', async () => {
  await service.probe(id)
  const old = repo.findRecord(id),
    bytes = fs.readFileSync(cache())
  const batch = new AbortController()
  const delayed = new SeaLogService(repo, path.join(root, 'cache'), async () => {
    batch.abort()
    return new Response(JSON.stringify({ items: scenes.map((m) => ({ ...m, message: '迟到' })) }))
  })
  await expect(delayed.probe(id, 15000, undefined, batch.signal)).rejects.toThrow(/取消/)
  expect(repo.findRecord(id)).toEqual(old)
  expect(fs.readFileSync(cache())).toEqual(bytes)
})

it('blocks a previously textual message that reappears blank beyond the former last ordinal', async () => {
  await service.probe(id)
  const dbBefore = repo.findRecord(id),
    bytes = fs.readFileSync(cache())
  body = { messages: [scenes[0], scenes[2], { id: 'new', text: '追加' }, { ...scenes[1], message: '' }] }
  expect((await service.probe(id)).status).toBe('fetch_failed')
  expect(repo.findRecord(id)).toEqual(dbBefore)
  expect(fs.readFileSync(cache())).toEqual(bytes)
})
it('accepts a genuine blank without a source id on append but does not use its row number as proof', async () => {
  body = { messages: [{ text: '一' }, { nickname: '甲', text: '', time: 42 }, { text: '三' }] }
  expect((await service.probe(id)).status).toBe('valid')
  body = {
    messages: [{ text: '一' }, { nickname: '甲', text: '', time: 42 }, { text: '三' }, { text: '四' }]
  }
  expect((await service.probe(id)).status).toBe('valid')
  body = {
    messages: [{ text: '一' }, { nickname: '另一人', text: '', time: 45 }, { text: '三' }, { text: '四' }]
  }
  expect((await service.probe(id)).status).toBe('fetch_failed')
})
it('recognises structured picture segments and rejects an unexplained segment with a safe row number', async () => {
  body = {
    messages: [{ id: 1, message: [{ type: 'image', data: { url: 'https://example.invalid/图.webp' } }] }]
  }
  const first = await service.probe(id)
  expect(first.status).toBe('valid')
  expect(first.rawContent?.messages[0]?.images.length).toBe(1)
  body = { items: [{ text: '一' }, { id: 2, message: [{ type: 'unknown', data: { secret: 'PRIVATE' } }] }] }
  const bad = await service.probe(id)
  expect(bad.lastError).toMatch(/第 2 条/)
  expect(bad.lastError).not.toContain('PRIVATE')
  expect(repo.findRecord(id).rawContent).toEqual(first.rawContent)
})
it('rejects non-UTF8 HTTP JSON instead of replacing text with replacement characters', async () => {
  await service.probe(id)
  const old = repo.findRecord(id)
  const invalid = Buffer.concat([
    Buffer.from('{"items":[{"text":"甲"},{"text":"'),
    Buffer.from([0xff]),
    Buffer.from('"},{"text":"丙"}]}')
  ])
  const api = new SeaLogService(
    repo,
    path.join(root, 'cache'),
    async () => new Response(new Uint8Array(invalid))
  )
  expect((await api.probe(id)).status).toBe('fetch_failed')
  expect(repo.findRecord(id)).toEqual(old)
})

it('does not accept a mismatched or hollow disk fallback when a legacy database has no embedded body', async () => {
  await service.probe(id)
  const valid = JSON.parse(fs.readFileSync(cache(), 'utf8'))
  db.connection.prepare('UPDATE records SET raw_json=NULL WHERE id=?').run(id)
  expect(service.readValidCache(id)?.messages.map((m) => m.text)).toEqual(['首幕', '中幕', '终幕'])
  for (const log of [
    { ...valid.log, sourceUrl: link + '-other' },
    { ...valid.log, messages: toc },
    { ...valid.log, messages: valid.log.messages.map((m: object) => ({ ...m, text: '' })) },
    { ...valid.log, messages: [{ id: '1', text: '', images: [{ url: 'javascript:nothing' }] }] }
  ]) {
    fs.writeFileSync(cache(), JSON.stringify({ ...valid, log }))
    expect(service.readValidCache(id)).toBeUndefined()
  }
})
it('protects a valid legacy cache with no embedded body from a shorter or invalid response', async () => {
  await service.probe(id)
  db.connection.prepare('UPDATE records SET raw_json=NULL WHERE id=?').run(id)
  const before = repo.findRecord(id),
    bytes = fs.readFileSync(cache())
  for (const items of [toc, scenes.slice(0, 1)]) {
    body = { items }
    expect((await service.probe(id)).status).toBe('fetch_failed')
    expect(repo.findRecord(id)).toEqual(before)
    expect(fs.readFileSync(cache())).toEqual(bytes)
  }
  db.close()
  open()
  expect(service.readValidCache(id)?.messages.map((m) => m.text)).toEqual(['首幕', '中幕', '终幕'])
})
it('will not publish an unfinished cache to another source when reopening an edited record', async () => {
  await service.probe(id)
  const previous = fs.readFileSync(cache())
  body = { items: [...scenes, { message: '第四句' }] }
  const fault = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('locked')
  })
  try {
    expect((await service.probe(id)).lastError).toContain('缓存')
  } finally {
    fault.mockRestore()
  }
  repo.updateRecord(id, { link: link + '-other' })
  db.close()
  open()
  expect(fs.readFileSync(cache())).toEqual(previous)
  expect(service.readValidCache(id)).toBeUndefined()
  expect(repo.pendingCaches()).toHaveLength(0)
})
it('keeps a repair pending for the next start when the filesystem remains locked', async () => {
  await service.probe(id)
  const previous = fs.readFileSync(cache())
  body = { items: [...scenes, { message: '第四句' }] }
  const fault = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw new Error('locked')
  })
  try {
    expect((await service.probe(id)).lastError).toContain('缓存')
    db.close()
    open()
    expect(service.pendingCacheFailures).toBe(1)
    expect(service.readValidCache(id)?.messages[3]?.text).toBe('第四句')
    expect(fs.readFileSync(cache())).toEqual(previous)
    expect(repo.pendingCaches()).toHaveLength(1)
  } finally {
    fault.mockRestore()
  }
  db.close()
  open()
  expect(service.pendingCacheFailures).toBe(0)
  expect(repo.pendingCaches()).toHaveLength(0)
  expect(JSON.parse(fs.readFileSync(cache(), 'utf8')).log.messages[3].text).toBe('第四句')
})
