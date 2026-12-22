import { describe, expect, it, vi } from 'vitest'
import { Capacitor } from '@capacitor/core'
import type { LogbookPort, SavedDocument } from './data/native'
import { shareJournal } from './journal-send'

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: vi.fn() } }))

const doc: SavedDocument = {
  uri: 'content://public-test/doc/4',
  purpose: 'backup',
  name: 'COC-Journal-120.json',
  bytes: 40,
  sha256: 'a'.repeat(64)
}

function fixture(native: boolean) {
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(native)
  const shareDocument = vi.fn(async (_request: { uri: string }) => {})
  return { port: { shareDocument } as unknown as LogbookPort, shareDocument }
}

describe('合并文件分享', () => {
  it('预览环境仅提示本机归档，不调用分享', async () => {
    const { port, shareDocument } = fixture(false)
    expect(await shareJournal(port, doc)).toContain('未发送文件')
    expect(shareDocument).not.toHaveBeenCalled()
  })
  it('显式点击只传当前登记 URI，不将打开面板报作发送成功', async () => {
    const { port, shareDocument } = fixture(true)
    expect(shareDocument).not.toHaveBeenCalled()
    const result = await shareJournal(port, doc)
    expect(shareDocument.mock.calls).toEqual([[{ uri: doc.uri }]])
    expect(result).toContain('已打开系统分享面板')
    expect(result).not.toContain('已发送')
  })
  it('不分享最近保存中的其他文件或空标识', async () => {
    const { port, shareDocument } = fixture(true)
    for (const change of [{ name: '普通备份.json' }, { uri: '' }, { purpose: 'auto' as const }]) {
      await expect(shareJournal(port, { ...doc, ...change })).rejects.toThrow('合并文件')
    }
    expect(shareDocument).not.toHaveBeenCalled()
  })
  it('系统无法打开面板时向上层报告错误', async () => {
    const { port, shareDocument } = fixture(true)
    shareDocument.mockRejectedValueOnce(new Error('无法打开系统分享面板'))
    await expect(shareJournal(port, doc)).rejects.toThrow('无法打开系统分享面板')
    expect(shareDocument).toHaveBeenCalledTimes(1)
  })
})
