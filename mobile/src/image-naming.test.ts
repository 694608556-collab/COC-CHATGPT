import { afterEach, expect, it, vi } from 'vitest'
import { imageName, makePng, reportImageTitle } from '../../src/shared/image-png'
import { cardContent, planImage, reportContent, textContent, type ReportImage } from '../../src/shared/image-layout'
import { createEmptyCharacter } from '../../src/shared/coc-rules'

const report: ReportImage = {
  year: '2025',
  modules: [],
  total: 0,
  success: 0,
  failure: 0,
  peak: '',
  person: ''
}

afterEach(() => vi.unstubAllGlobals())

it('用生成当天的本地年月日，区分个人与全桌，普通分享片段沿用旧名', () => {
  const day = new Date(2026, 1, 3, 0, 4)
  expect(imageName('林岚-角色卡', day)).toBe('20260203-COC-林岚-角色卡.png')
  expect(imageName(reportImageTitle(report), day)).toBe('20260203-COC-跑团报告 · 2025 年-全桌.png')
  expect(imageName(reportImageTitle({ ...report, personal: true }), day)).toBe(
    '20260203-COC-我的跑团报告 · 2025 年-个人.png'
  )
  expect(imageName(reportImageTitle({ ...report, year: '' }), day)).toBe(
    '20260203-COC-跑团报告 · 历年合计-全桌.png'
  )
  expect(imageName(reportImageTitle({ ...report, year: '', personal: true }), day)).toBe(
    '20260203-COC-我的跑团报告 · 历年合计-个人.png'
  )
  expect(imageName('我的跑团报告 · 2025 年-全桌', day)).toBe('20260203-COC-我的跑团报告 · 2025 年-全桌.png')
  expect(imageName('公开片段', day)).toBe('COC-公开片段.png')
  const lengthy = imageName('\u007f/:*<>?\\\u0000' + '🌙'.repeat(100) + '-角色卡', day)
  expect(lengthy).toMatch(/^20260203-COC-[^\\/:*?"<>|]+-角色卡\.png$/)
  expect(lengthy).not.toContain('\u007f')
  expect(new TextEncoder().encode(lengthy).byteLength).toBeLessThan(255)
})

it('只有星轨长图在 IHDR 后附带固定署名，署名不能代替图像数据', async () => {
  const scale = vi.fn()
  const ctx = new Proxy(
    {
      scale,
      measureText: (s: string) => ({ width: Array.from(s).length * 12 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(255)
      })
    },
    { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }
  )
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
  const image = cardContent(createEmptyCharacter({ name: '公开样本', moduleIds: [], edition: 7 }), [])
  for (const content of [image, reportContent(report), textContent('精彩片段', [{ name: 'KP', text: '台词' }]), textContent('公开片段', ['台词'])]) {
    const layout = planImage(ctx as unknown as CanvasRenderingContext2D, content)
    const rowBytes = 1 + 2160 * 3
    let rows = 0
    scale.mockClear()
    const bytes = await makePng(content, (emit) => ({
      push: (pixels, done) => {
        expect(pixels.length % rowBytes).toBe(0)
        expect(pixels.length / rowBytes).toBeLessThanOrEqual(192)
        rows += pixels.length / rowBytes
        expect(done).toBe(rows === 2 * layout.height)
        if (done) emit(Uint8Array.of(1))
      }
    }))
    const header = new DataView(bytes.buffer, bytes.byteOffset)
    expect(header.getUint32(16)).toBe(2160)
    expect(header.getUint32(20)).toBe(2 * layout.height)
    expect(rows).toBe(2 * layout.height)
    expect(scale.mock.calls.filter(([x, y]) => x === 2 && y === 2)).toHaveLength(Math.ceil(rows / 192))
    const block = new DataView(bytes.buffer, bytes.byteOffset).getUint32(33)
    const name = new TextDecoder().decode(bytes.slice(37, 41))
    if (content.title === '公开片段') {
      expect(name).toBe('IDAT')
    } else {
      expect(name).toBe('tEXt')
      expect(new TextDecoder().decode(bytes.slice(41, 41 + block))).toBe(
        'Comment\0Adapted from 4 Point Stars by Steve Schoger, https://heropatterns.com/ (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Recolored, scaled and arranged in a new star map.'
      )
      expect(new TextDecoder().decode(bytes.slice(49 + block, 53 + block))).toBe('IDAT')
      await expect(makePng(content, () => ({ push: () => {} }))).rejects.toThrow('长图编码失败')
    }
  }
})
