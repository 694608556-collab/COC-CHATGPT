import fs from 'node:fs'
import path from 'node:path'
import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { registerIpc } from '../../src/main/ipc'
import { createEmptyCharacter, convertCharacterEdition } from '../../src/shared/coc-rules'
import type { CharacterData } from '../../src/shared/types'
import type { ApiResult } from '../../src/shared/api'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, data: unknown) => Promise<ApiResult<CharacterData>>>()
}))
vi.mock('electron', () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
  app: {},
  BrowserWindow: {},
  dialog: {},
  shell: {}
}))

let db: AppDatabase
let repo: AppRepository
let folder: string
const backup = { queueAutomaticBackup: vi.fn() }
function connect() {
  const storage = new AppDatabase(path.join(folder, 'isolated.db'))
  storage.initialize()
  return storage
}
function open() {
  db = connect()
  repo = new AppRepository(db, folder)
  registerIpc(
    repo,
    () => null,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    backup as never,
    folder
  )
}
beforeEach(() => {
  const base = path.resolve(import.meta.dirname, '../../work')
  fs.mkdirSync(base, { recursive: true })
  folder = fs.mkdtempSync(path.join(base, 'draft-120d-'))
  backup.queueAutomaticBackup.mockClear()
  open()
})
afterEach(() => {
  vi.useRealTimers()
  db.close()
  for (const suffix of ['', '-wal', '-shm', '-journal', '.before-v7.bak']) {
    const file = path.join(folder, 'isolated.db' + suffix)
    if (fs.existsSync(file)) fs.unlinkSync(file)
  }
  if (!fs.readdirSync(folder).length) fs.rmdirSync(folder)
})
const call = (op: string, input: unknown) => handlers.get('characters:' + op)!({}, input)
const groups = () => ['天文馆', '档案室'].map((name) => repo.createModule({ name, playStatus: 'running' }).id)

describe('DATA-01 保存只使用进入编辑时的旧版本', () => {
  it.each([6, 7] as const)(
    '同一毫秒、不同时钟和两个数据库连接均拒绝旧版本，保住职业、关联和团员名单，第 %i 版',
    (edition) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-15T02:00:00.000Z'))
      const moduleIds = groups()
      const card = repo.createCharacter({ name: '望舒', edition, moduleIds })
      repo.updateModule(moduleIds[0]!, { pairs: [{ pc: '望舒', pl: '小兔', characterId: card.id }] })
      const second = connect()
      try {
        const other = new AppRepository(second, folder)
        const stale = other.findCharacter(card.id)
        const first = repo.findCharacter(card.id)
        first.basic.occupation = '译员'
        const current = repo.updateCharacter(card.id, first)
        expect(Date.parse(current.updatedAt)).toBeGreaterThan(Date.parse(card.updatedAt))
        stale.basic.name = '阿雨'
        stale.moduleIds = []
        const untouched = structuredClone(stale)
        expect(() => other.updateCharacter(card.id, stale)).toThrow(/角色卡.*(?:更新|变化|更改)/)
        expect(stale).toEqual(untouched)
        expect(other.findCharacter(card.id)).toEqual(current)
        expect(other.findModule(moduleIds[0]!).pairs[0]?.pc).toBe('望舒')
        vi.setSystemTime(new Date('2026-10-03T12:00:00.000Z'))
        const back = other.updateCharacter(card.id, current)
        expect(Date.parse(back.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt))
      } finally {
        second.close()
      }
      db.close()
      open()
      expect(repo.findCharacter(card.id)).toMatchObject({
        moduleIds,
        basic: { name: '望舒', occupation: '译员' }
      })
    }
  )
  it('不传额外字段的旧客户端也不能覆盖，只有成功提交才进入自动备份', async () => {
    const c = repo.createCharacter({ edition: 7, name: '溪水' })
    const a = structuredClone(c),
      b = structuredClone(c)
    a.basic.occupation = '医生'
    b.basic.name = '木梓'
    expect(await call('update', { id: a.id, data: a })).toMatchObject({ ok: true })
    expect(await call('update', { id: b.id, data: b })).toMatchObject({
      ok: false,
      error: { code: 'CHARACTER_CONFLICT', category: 'DATA' }
    })
    expect(repo.findCharacter(c.id).basic).toMatchObject({ name: '溪水', occupation: '医生' })
    expect(backup.queueAutomaticBackup).toHaveBeenCalledTimes(1)
  })
  it('换版会改草稿的更新时间，IPC 仍用最初版本核对，回退时不绕过并发更新', async () => {
    const c = repo.createCharacter({ edition: 7, name: '星舟' })
    const draft = convertCharacterEdition(c, 6)
    draft.updatedAt = '2050-01-01T00:00:00.000Z'
    expect(await call('update', { id: c.id, data: draft, expectedUpdatedAt: c.updatedAt })).toMatchObject({
      ok: true,
      value: { edition: 6 }
    })
    const before = repo.findCharacter(c.id)
    const stale = { ...draft, updatedAt: before.updatedAt, basic: { ...c.basic, name: '幽径' } }
    expect(await call('update', { id: c.id, data: stale, expectedUpdatedAt: c.updatedAt })).toMatchObject({
      ok: false,
      error: { code: 'CHARACTER_CONFLICT' }
    })
    expect(repo.findCharacter(c.id)).toEqual(before)
    expect(backup.queueAutomaticBackup).toHaveBeenCalledTimes(1)
  })
  it('移除模组产生新版本，拒绝把旧模组列表重新写回', () => {
    const moduleIds = groups()
    const c = repo.createCharacter({ edition: 7, moduleIds })
    repo.deleteModule(moduleIds[1]!)
    const fresh = repo.findCharacter(c.id)
    expect(fresh.moduleIds).toEqual([moduleIds[0]])
    expect(() => repo.updateCharacter(c.id, { ...c, moduleIds: [] })).toThrow(/角色卡.*(?:更新|变化|更改)/)
    expect(repo.findCharacter(c.id)).toEqual(fresh)
  })
  it('写入名单步骤报错时回滚角色卡和版本，再保存同一草稿仍然成功', () => {
    const moduleId = groups()[0]!
    const c = repo.createCharacter({ edition: 6, moduleId, name: '崔璐' })
    repo.updateModule(moduleId, { pairs: [{ pc: '崔璐', pl: '澄子', characterId: c.id }] })
    const draft = structuredClone(c)
    draft.basic.name = '回声'
    db.connection.exec(
      "CREATE TRIGGER reject_links BEFORE UPDATE OF pairs_json ON modules BEGIN SELECT RAISE(ABORT,'test links'); END;"
    )
    expect(() => repo.updateCharacter(c.id, draft)).toThrow(/test links/)
    expect(repo.findCharacter(c.id)).toEqual(c)
    expect(repo.findModule(moduleId).pairs[0]!.pc).toBe('崔璐')
    db.connection.exec('DROP TRIGGER reject_links')
    expect(repo.updateCharacter(c.id, draft).basic.name).toBe('回声')
    expect(repo.findModule(moduleId).pairs[0]!.pc).toBe('回声')
  })
})
describe('I-02 未确认的新卡不落库', () => {
  it.each([6, 7] as const)('取消后重开仍为空，完整草稿一次提交并保留多模组，第 %i 版', async (edition) => {
    const discarded = createEmptyCharacter({ edition: 7, name: '丢弃的草稿' })
    expect(discarded.id).toBeTruthy()
    db.close()
    open()
    expect(repo.snapshot().characters).toHaveLength(0)
    const moduleIds = groups()
    const draft = convertCharacterEdition(
      createEmptyCharacter({ edition: 7, name: ' 冬青 ', moduleIds }),
      edition
    )
    draft.basic.occupation = ' 摄影师 '
    draft.story = '第一段。\n第二段。'
    draft.items = ['相机', '胶卷']
    draft.derived.hpCurrent = 200
    draft.skills[0]!.growth = 4
    const before = structuredClone(draft)
    const saved = await call('create', { draft })
    expect(saved).toMatchObject({
      ok: true,
      value: {
        edition,
        moduleIds,
        basic: { name: '冬青', occupation: '摄影师' },
        story: draft.story,
        items: draft.items
      }
    })
    expect(draft).toEqual(before)
    expect(backup.queueAutomaticBackup).toHaveBeenCalledTimes(1)
    db.close()
    open()
    const cards = repo.snapshot().characters
    expect(cards).toHaveLength(1)
    const card = cards[0]!
    expect(card.id).not.toBe(draft.id)
    expect(card.derived.hpCurrent).toBeLessThan(200)
    expect(card.skills[0]!.growth).toBe(4)
    expect(card.moduleIds).toEqual(moduleIds)
    expect(moduleIds.every((id) => repo.findModule(id).pairs.length === 0)).toBe(true)
  })
  it('关联失效、无效字段或实际写入失败均不留下空卡，不触发备份，原草稿可更正重试', async () => {
    const draft = createEmptyCharacter({ edition: 7, name: '重试样例', moduleId: crypto.randomUUID() })
    const before = structuredClone(draft)
    expect(await call('create', { draft })).toMatchObject({ ok: false })
    expect(draft).toEqual(before)
    draft.moduleIds = []
    draft.moduleId = undefined
    expect(await call('create', { draft: { ...draft, story: 7 } })).toMatchObject({ ok: false })
    db.connection.exec(
      "CREATE TRIGGER reject_insert BEFORE INSERT ON characters BEGIN SELECT RAISE(ABORT,'test insert'); END;"
    )
    expect(await call('create', { draft })).toMatchObject({ ok: false })
    expect(repo.snapshot().characters).toHaveLength(0)
    expect(backup.queueAutomaticBackup).not.toHaveBeenCalled()
    db.connection.exec('DROP TRIGGER reject_insert')
    expect(await call('create', { draft })).toMatchObject({ ok: true })
    expect(repo.snapshot().characters).toHaveLength(1)
    expect(backup.queueAutomaticBackup).toHaveBeenCalledTimes(1)
  })
})
