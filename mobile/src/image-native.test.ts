import { expect, it, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { saveCharacterImage, saveTextImage } from './long-image'
import { createEmptyCharacter } from '../../src/shared/coc-rules'
import { Native } from './data/native'
import { capacity } from './data/capacity'

const fixture = vi.hoisted(() => new Uint8Array(1024 * 1024 + 73).map((_, i) => i % 251))
vi.mock('../../src/shared/image-png', async (original) => ({
  ...(await original<typeof import('../../src/shared/image-png')>()),
  makePng: async () => fixture
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' }
}))
vi.mock('./data/native', () => ({
  Native: {
    saveImageToAlbum: vi.fn(async () => ({ status: 'saved' })),
    beginPdfArchive: vi.fn(async () => ({ id: 'owned-stream' })),
    appendPdfArchive: vi.fn(async () => {}),
    finishExportArchive: vi.fn(async () => ({ name: '长图.png', uri: 'archive://image' })),
    cancelPdfArchive: vi.fn(async () => {})
  }
}))
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('角色卡及年度报告提交本地生成日，最近保存显示归档避让后的实际文件', async () => {
  const notices: CustomEvent[] = []
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent) => notices.push(e) })
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(2026, 8, 2, 0, 3))
  const write = vi.mocked(Native.finishExportArchive)
  await saveCharacterImage(createEmptyCharacter({ name: '林岚', edition: 7, moduleIds: [] }), [])
  expect(write.mock.calls[0]![0].name).toBe('20260902-COC-林岚-角色卡.png')
  for (const personal of [false, true]) {
    const title = personal ? '我的跑团报告 · 2025 年' : '跑团报告 · 2025 年'
    const stem = '20260902-COC-' + title + (personal ? '-个人' : '-全桌')
    const actual = {
      name: stem + ' (2).png',
      uri: 'archive://image/' + (personal ? 'one' : 'all'),
      bytes: fixture.length,
      sha256: '0'.repeat(64)
    }
    write.mockResolvedValueOnce(actual)
    await expect(
      saveTextImage(title, [], {
        year: '2025',
        personal,
        modules: [],
        total: 0,
        success: 0,
        failure: 0,
        person: '',
        peak: ''
      })
    ).resolves.toContain(actual.name)
    expect(write.mock.calls[write.mock.calls.length - 1]![0].name).toBe(stem + '.png')
    expect(notices[notices.length - 1]?.detail).toEqual({
      ...actual,
      imageMessage: '长图已保存至相簿和归档目录'
    })
    expect(Native.saveImageToAlbum).toHaveBeenLastCalledWith({ uri: actual.uri })
  }
})

it('大图的 Android 暂存保留 PNG 类型和全部字节，提交成功后才显示最近保存', async () => {
  const received: CustomEvent[] = []
  vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent) => received.push(e) })
  await expect(saveTextImage('示例', ['公开内容'])).resolves.toContain('长图.png')
  const writes = vi
    .mocked(Native.appendPdfArchive)
    .mock.calls.map(([part]) => Buffer.from(part.base64, 'base64'))
  expect(writes.every((chunk) => chunk.length <= capacity.transferChunkBytes)).toBe(true)
  expect(Buffer.concat(writes).equals(fixture)).toBe(true)
  expect(Native.finishExportArchive).toHaveBeenCalledWith({
    id: 'owned-stream',
    mime: 'image/png',
    name: 'COC-示例.png',
    purpose: 'export'
  })
  const plugin = readFileSync(
    new URL('../android/app/src/main/java/coc/logbook/LogbookPlugin.java', import.meta.url),
    'utf8'
  )
  expect(plugin).toMatch(/void finishExportArchive[^}]*"image\/png"/)
  expect(received.map((e) => [e.type, e.detail.uri])).toEqual([['logbook:image-saved', 'archive://image']])
})

it('任何一段保存失败都清理暂存，不能提示保存成功', async () => {
  const dispatchEvent = vi.fn()
  vi.stubGlobal('window', { dispatchEvent })
  vi.mocked(Native.appendPdfArchive).mockRejectedValueOnce(new Error('测试空间不足'))
  await expect(saveTextImage('示例', ['公开内容'])).rejects.toThrow('测试空间不足')
  expect(Native.finishExportArchive).not.toHaveBeenCalled()
  expect(Native.cancelPdfArchive).toHaveBeenCalledWith({ id: 'owned-stream' })
  expect(dispatchEvent).not.toHaveBeenCalled()
})
