import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { createInflate } from 'node:zlib'
import { acceptAppConfirmations } from './helpers'
import { searchSample } from '../src/dev/sample'
import { createEmptyCharacter } from '../../src/shared/coc-rules'

test('角色详情一键导出 PNG，超长经历跨越多个画布分片仍生成一张图', async ({ page }, info) => {
  page.on('dialog', (dialog) => void dialog.accept())
  await acceptAppConfirmations(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const sample = searchSample()
  const card = createEmptyCharacter({
    edition: 7,
    name: '公开测试调查员',
    occupation: '图书管理员',
    moduleIds: sample.modules.map((m) => m.id)
  })
  card.basic.birthplace = '雾港'
  card.weapons = [{ name: '折刀', damage: '1D4', range: '近战' }]
  card.items = ['记事本', '手电筒']
  card.background = { belief: '我将寻找真相。', secret: '永不湮灭的旧事' }
  card.story = '旅馆的墙上挂着一幅风景画。\n\n' + '我仔细观察每一个角落。🌙\n'.repeat(280) + '终章标记'
  sample.characters = [card]
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const wait = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '选择备份并预览' }).click()
  await (
    await wait
  ).setFiles({
    name: 'image.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(sample))
  })
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  await page.getByRole('button', { name: /公开测试调查员/ }).click()
  await page.evaluate(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, width) {
      if (value === '　　终章标记') {
        document.body.dataset.tail = 'painted'
        const transform = this.getTransform()
        document.body.dataset.tailScale = [transform.a, transform.d].join(',')
      }
      paint.call(this, value, x, y, width)
    }
  })
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: '生成长图' }).click()
  const file = await downloaded
  expect(file.suggestedFilename()).toMatch(/^\d{8}-COC-公开测试调查员-角色卡\.png$/)
  await file.saveAs(info.outputPath('long-card.png'))
  const bytes = await readFile(info.outputPath('long-card.png'))
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(bytes.toString('ascii', 37, 41)).toBe('tEXt')
  expect(bytes.toString('latin1', 41, 41 + bytes.readUInt32BE(33))).toContain(
    'Comment\0Adapted from 4 Point Stars by Steve Schoger, https://heropatterns.com/ (CC BY 4.0'
  )
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20)
  const scale = 2
  expect(width).toBe(2160)
  expect(height % scale).toBe(0)
  expect(height).toBeGreaterThan(16384 * scale)
  const chunks: Buffer[] = []
  for (let pos = 8; pos < bytes.length;) {
    const end = pos + 8 + bytes.readUInt32BE(pos)
    if (bytes.toString('ascii', pos + 4, pos + 8) === 'IDAT') chunks.push(bytes.subarray(pos + 8, end))
    pos = end + 4
  }
  const stride = 1 + width * 3
  const headerHeight = 240 * scale
  // Stream the whole image, retaining only the star header for pixel checks.
  const pixels = Buffer.alloc(headerHeight * stride)
  let decoded = 0
  for await (const block of Readable.from(chunks).pipe(createInflate({ chunkSize: 65536 }))) {
    if (decoded < pixels.length) block.copy(pixels, decoded)
    for (let offset = (stride - (decoded % stride)) % stride; offset < block.length; offset += stride) {
      if (block[offset] !== 1) throw new Error('角色卡长图的行过滤标记有误')
    }
    decoded += block.length
  }
  expect(decoded).toBe(height * stride)
  // Decode PNG Sub. Check for the two bright four-point stars without a large gold emblem.
  let highlights = 0
  const starCenters: number[] = []
  for (let y = 0; y < headerHeight; y++) {
    expect(pixels[y * stride]).toBe(1)
    let red = 0
    for (let x = 0; x < width; x++) {
      red = (red + pixels[y * stride + x * 3 + 1]!) & 255
      if (x >= 840 * scale && red > 210) highlights++
      if ((x === 795 * scale && y === 123 * scale) || (x === 951 * scale && y === 155 * scale))
        starCenters.push(red)
    }
  }
  expect(starCenters).toHaveLength(2)
  for (const red of starCenters) expect(red).toBeGreaterThan(210)
  expect(highlights).toBeGreaterThan(80 * scale ** 2)
  expect(highlights / (headerHeight * (width - 840 * scale))).toBeLessThan(0.03)
  await expect(page.locator('body')).toHaveAttribute('data-tail', 'painted')
  await expect(page.locator('body')).toHaveAttribute('data-tail-scale', '2,2')
  await expect(page.getByText(/已请求下载/)).toBeVisible()
  const notice = page.locator('.card-download-feedback')
  await expect(notice).toHaveCSS('position', 'absolute')
  await expect(page.locator('.navigation-dock')).toHaveCSS('position', 'fixed')
  const bounds = (await notice.boundingBox())!
  expect(bounds.y).toBeGreaterThan(422)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(
    (await page.locator('.navigation-dock').boundingBox())!.y
  )
  await notice.getByRole('button', { name: '关闭提示' }).click()
  await expect(notice).toHaveCount(0)
})
