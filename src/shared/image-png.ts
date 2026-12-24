import {
  hasStarHeader,
  imageWidth,
  planImage,
  reportContent,
  type ImageContent,
  type ReportImage
} from './image-layout'

// Keep the original line breaks and coordinates. Rasterize text and paths at
// twice the density, with no more pixels per canvas than the old 1080 × 384.
const pngScale = 2
export const pngWidth = imageWidth * pngScale
const strip = 384 / pngScale

// A fixed, ASCII-only PNG tEXt payload. No personal log data or source file paths.
export const starCredit =
  'Comment\0Adapted from 4 Point Stars by Steve Schoger, https://heropatterns.com/ (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Recolored, scaled and arranged in a new star map.'

/** One zlib stream for the entire PNG, even across canvas tile boundaries. */
export type Deflater = (emit: (chunk: Uint8Array) => void) => {
  push(data: Uint8Array<ArrayBuffer>, final: boolean): void | Promise<void>
}

const crc = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

/** Build a PNG section with a verified name, big-endian byte length and CRC. */
function chunk(name: string, payload: Uint8Array): Uint8Array {
  const result = new Uint8Array(12 + payload.length)
  const view = new DataView(result.buffer)
  view.setUint32(0, payload.length)
  result.set(new TextEncoder().encode(name), 4)
  result.set(payload, 8)
  let c = 0xffffffff
  for (let i = 4; i < result.length - 4; i++) c = (c >>> 8) ^ crc[(c ^ result[i]!) & 255]!
  view.setUint32(result.length - 4, c ^ 0xffffffff)
  return result
}

/** Use horizontal deltas for each opaque RGB scanline. */
function filterRows(rgba: Uint8ClampedArray, height: number) {
  const pixels = new Uint8Array((1 + pngWidth * 3) * height)
  let pos = 0,
    source = 0
  for (let row = 0; row < height; row++) {
    pixels[pos++] = 1
    for (let x = 0; x < pngWidth; x++) {
      for (let channel = 0; channel < 3; channel++) {
        pixels[pos++] = rgba[source]! - (x === 0 ? 0 : rgba[source - 4]!)
        source++
      }
      if (rgba[source++] !== 255) throw new Error('未能完整绘制长图，文件未保存。')
    }
  }
  return pixels
}

/**
 * Only the current strip and compressed output stay resident. Long backstories
 * therefore don't need an oversized Safari canvas or multiple output files.
 */
export async function makePng(content: ImageContent, deflate: Deflater): Promise<Uint8Array> {
  // Canvas can otherwise use a fallback font on the first export, then reflow the next strip
  // or the next export once a previously unused local weight (e.g. 500 for %) is ready.
  if (document.fonts?.load) {
    await Promise.all(
      [400, 500, 600, 700].map((weight) =>
        document.fonts.load(weight + ' 30px "PingFang SC"', '调查员 0123456789%').catch(() => [])
      )
    )
  }
  const canvas = document.createElement('canvas')
  canvas.width = pngWidth
  canvas.height = strip
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('无法创建画布，请释放内存后重试。')
    const { height: layoutHeight, ops } = planImage(ctx, content)
    const height = layoutHeight * pngScale
    if (!Number.isSafeInteger(layoutHeight) || layoutHeight < 1 || height > 0x7fffffff)
      throw new Error('长图高度超出 PNG 格式范围，文件未保存。')
    const header = new Uint8Array(13)
    const view = new DataView(header.buffer)
    view.setUint32(0, pngWidth)
    view.setUint32(4, height)
    header.set([8, 2], 8)
    const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk('IHDR', header)]
    if (hasStarHeader(content)) parts.push(chunk('tEXt', new TextEncoder().encode(starCredit)))
    const beforeData = parts.length
    const encoder = deflate((data) => {
      if (data.length) parts.push(chunk('IDAT', data))
    })
    const bands = Array.from({ length: Math.ceil(height / strip) }, () => [] as typeof ops)
    for (const op of ops) {
      for (
        let index = Math.max(0, Math.floor((op.y * pngScale) / strip));
        index * strip < Math.min(op.end * pngScale, height);
        index++
      ) {
        bands[index]!.push(op)
      }
    }
    let pause = performance.now()
    for (let index = 0; index < bands.length; index++) {
      const top = index * strip,
        rows = Math.min(strip, height - top)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, pngWidth, strip)
      ctx.save()
      ctx.translate(0, -top)
      ctx.scale(pngScale, pngScale)
      for (const op of bands[index]!) op.draw(ctx)
      ctx.restore()
      await encoder.push(
        filterRows(ctx.getImageData(0, 0, pngWidth, rows).data, rows),
        top + rows === height
      )
      if (performance.now() - pause > 20) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        pause = performance.now()
      }
    }
    if (parts.length === beforeData) throw new Error('长图编码失败，文件未保存。')
    parts.push(chunk('IEND', new Uint8Array()))
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
      out.set(part, offset)
      offset += part.length
    }
    return out
  } finally {
    canvas.width = canvas.height = 0
  }
}

export function reportImageTitle(report: ReportImage) {
  return reportContent(report).title + (report.personal ? '-个人' : '-全桌')
}

/** Keep the card/report suffix even for long names. Other shared clips retain their original names. */
export function imageName(title: string, generatedAt = new Date()) {
  const label = title.trim()
  const suffix = label.match(/-角色卡$|^(?:我的)?跑团报告 · .+(-全桌|-个人)$/u)
  const kind = suffix?.[1] ?? suffix?.[0] ?? ''
  const date = kind
    ? String(generatedAt.getFullYear()).padStart(4, '0') +
      String(generatedAt.getMonth() + 1).padStart(2, '0') +
      String(generatedAt.getDate()).padStart(2, '0') +
      '-'
    : ''
  const stem = Array.from(label.slice(0, label.length - kind.length), (ch) =>
    ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 || '\\/:*?"<>|'.includes(ch) ? '＿' : ch
  )
    .slice(0, 42)
    .join('')
    .replace(/[. ]+$/g, '')
  return date + 'COC-' + (stem || '长图') + kind + '.png'
}
