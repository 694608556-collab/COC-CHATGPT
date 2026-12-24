import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTextImage } from './long-image'
import { Native } from './data/native'
import { saveGeneratedExport } from './data/export-archive'

const file = { uri: 'archive://owned/2', name: '精彩片段 (2).png', bytes: 80, sha256: 'a'.repeat(64) }
const album = vi.hoisted(() => vi.fn())
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }))
vi.mock('./data/native', () => ({ Native: { saveImageToAlbum: album } }))
vi.mock('./data/export-archive', () => ({ saveGeneratedExport: vi.fn() }))
vi.mock('../../src/shared/image-png', async (original) => ({
  ...(await original<typeof import('../../src/shared/image-png')>()),
  makePng: async () => new Uint8Array(80)
}))

const send = () => saveTextImage('精彩片段', ['合成的测试发言'])
const dispatch = vi.fn()
const read = vi.fn()
beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: read.mockReturnValue(null) })
  vi.stubGlobal('window', { dispatchEvent: dispatch })
  vi.mocked(saveGeneratedExport).mockResolvedValue(file)
})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('默认先归档，只把核验过的文件标识交给相簿，等写入成功才提示', async () => {
  let complete!: () => void
  const wait = new Promise<void>((resolve) => { complete = resolve })
  album.mockImplementation(async () => {
    await wait
    return { status: 'saved' }
  })
  const saving = send()
  await vi.waitFor(() => expect(album).toHaveBeenCalledOnce())
  expect(saveGeneratedExport).toHaveBeenCalledBefore(album)
  expect(album).toHaveBeenCalledWith({ uri: file.uri })
  expect(dispatch).not.toHaveBeenCalled()
  complete()
  await expect(saving).resolves.toBe('长图已保存至相簿和归档目录 · ' + file.name)
  expect(dispatch).toHaveBeenCalledOnce()
  expect(dispatch.mock.calls[0]![0].detail).toEqual({ ...file, imageMessage: '长图已保存至相簿和归档目录' })
})

it.each(['denied', 'failed', 'unexpected', 'exception'])('相簿返回 %s 仍可打开和分享已归档原图', async (status) => {
  if (status === 'exception') album.mockRejectedValue(new Error('内部路径不应显示'))
  else album.mockResolvedValue({ status })
  const message = status === 'denied'
    ? '长图已保存至归档目录，未获得相簿写入权限'
    : '长图已保存至归档目录，未能存入相簿'
  await expect(send()).resolves.toBe(message + ' · ' + file.name)
  expect(album).toHaveBeenCalledOnce()
  expect(saveGeneratedExport).toHaveBeenCalledOnce()
  expect(dispatch.mock.calls[0]![0].detail).toEqual({ ...file, imageMessage: message })
})

it('未成功归档时不请求权限、不发成功通知', async () => {
  vi.mocked(saveGeneratedExport).mockRejectedValue(new Error('归档校验失败'))
  await expect(send()).rejects.toThrow('归档校验失败')
  expect(Native.saveImageToAlbum).not.toHaveBeenCalled()
  expect(dispatch).not.toHaveBeenCalled()
})

it('关闭自动保存时不调用相簿、不请求权限', async () => {
  read.mockReturnValue('off')
  await expect(send()).resolves.toBe('长图已保存至归档目录 · ' + file.name)
  expect(album).not.toHaveBeenCalled()
  expect(dispatch.mock.calls[0]![0].detail.uri).toBe(file.uri)
})

it.each(['broken', 'unavailable'])('偏好读取异常 %s 时只归档', async (mode) => {
  read.mockImplementation(() => {
    if (mode === 'unavailable') throw new Error('不可访问')
    return 'invalid'
  })
  await expect(send()).resolves.toContain('相簿设置不可用')
  expect(album).not.toHaveBeenCalled()
  expect(dispatch).toHaveBeenCalledOnce()
})
