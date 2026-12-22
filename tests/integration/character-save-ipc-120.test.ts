import { it, expect, vi } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { registerIpc } from '../../src/main/ipc'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, data: unknown) => Promise<{ ok: boolean }>>()
}))
vi.mock('electron', () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
  app: {},
  BrowserWindow: {},
  dialog: {},
  shell: {}
}))

it('同一桌面保存接口支持长经历、完整背景和多模组，拒绝非法外键或格式，只有成功才排入自动备份', async () => {
  const db = new AppDatabase(':memory:')
  db.initialize()
  try {
    const repo = new AppRepository(db, '.')
    const backup = { queueAutomaticBackup: vi.fn() }
    registerIpc(
      repo,
      () => null,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      backup as never,
      '.'
    )
    const moduleIds = Array.from(
      { length: 101 },
      (_, i) => repo.createModule({ name: '模组' + i, playStatus: 'running' }).id
    )
    const create = handlers.get('characters:create')!
    const update = handlers.get('characters:update')!
    expect(await create({}, { moduleIds, edition: 7, name: '公开卡' })).toMatchObject({ ok: true })
    const card = repo.snapshot().characters[0]!
    expect(card.moduleIds).toEqual(moduleIds)
    const paragraph = '完整经历。\n'.repeat(2200)
    const data = {
      ...card,
      story: paragraph,
      background: { description: paragraph },
      items: [paragraph],
      moduleIds: moduleIds.slice().reverse()
    }
    expect(await update({}, { id: card.id, data })).toMatchObject({ ok: true })
    expect(await update({}, { id: card.id, data: { ...data, moduleIds: ['oops'] } })).toMatchObject({
      ok: false
    })
    expect(
      await update({}, { id: card.id, data: { ...data, moduleIds: [crypto.randomUUID()] } })
    ).toMatchObject({ ok: false })
    expect(await update({}, { id: card.id, data: { ...data, story: 4 } })).toMatchObject({ ok: false })
    expect(repo.snapshot().characters[0]).toMatchObject({
      story: paragraph,
      background: data.background,
      items: data.items,
      moduleIds: data.moduleIds,
      moduleId: data.moduleIds[0]
    })
    expect(backup.queueAutomaticBackup).toHaveBeenCalledTimes(2)
  } finally {
    db.close()
  }
})
