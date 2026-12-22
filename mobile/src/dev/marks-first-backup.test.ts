import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { createBrowserPort } from './browser-port'
import { previewBackup } from '../data/backup'
import { decodeBase64 } from '../data/native'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('空库授权后首次迁移仍生成可读备份并保留版本检查', async () => {
  vi.stubGlobal('window', { confirm: () => true })
  const name = crypto.randomUUID()
  const { port, documents } = createBrowserPort(name)
  await expect(port.automaticBackup({ expectedRevision: 0 })).rejects.toThrow(/变化|目录/)
  await port.selectArchive()
  await expect(port.automaticBackup({ expectedRevision: 1 })).rejects.toThrow(/变化/)
  await expect(port.automaticBackup({ expectedRevision: 0, json: '{}' })).rejects.toThrow(/变化/)
  await port.automaticBackup({ expectedRevision: 0 })
  const state = await createBrowserPort(name).port.getState()
  expect(state).toMatchObject({ revision: 0, json: null, lastAutoBackupRevision: 0 })
  const files = await documents()
  expect(files).toHaveLength(1)
  const saved = await previewBackup(decodeBase64(files[0]!.base64))
  expect(saved.snapshot).toMatchObject({ modules: [], records: [], characters: [] })
})

it('首次空库备份期间撤销授权或写入新版本，不能留下错误的空快照', async () => {
  vi.stubGlobal('window', { confirm: () => true })
  for (const revoked of [true, false]) {
    const name = crypto.randomUUID()
    const browser = createBrowserPort(name)
    await browser.port.selectArchive()
    const state = await browser.port.getState()
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const tx = open.result.transaction('state', 'readwrite')
          const patch = revoked ? { archive: { ...state.archive, valid: false } } : { revision: 1 }
          tx.objectStore('state').put({ ...state, ...patch }, 'current')
          tx.oncomplete = () => {
            open.result.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      })
      return digest(...args)
    })
    await expect(browser.port.automaticBackup({ expectedRevision: 0 })).rejects.toThrow(/变化/)
    await expect(browser.port.automaticBackup({ expectedRevision: revoked ? 0 : 1 })).rejects.toThrow(/变化/)
    expect(await browser.documents()).toEqual([])
    expect((await browser.port.getState()).lastAutoBackupAt).toBeUndefined()
    await browser.close()
    vi.restoreAllMocks()
  }
})
