import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import { rgbReferenceRows } from '../tests/png-rgb-reference'
import { acceptAppConfirmations, expandModules } from './helpers'

const lines = [
  '团员 2026-04-01 10:00:00',
  '.sc 0/1D6',
  '回声 2026-04-01 10:00:01',
  '海潮退去，暮色悄然降临。',
  '<调查员甲>的理智检定结果为 D100=4/70【成功】',
  '理智变化: 70 => 68 (扣除2点)',
  '团员 2026-04-01 10:00:03',
  '.rh',
  '回声 2026-04-01 10:00:04',
  '来自群 仅供测试的群（123456789） D100=99/60【失败】',
  '团员 2026-04-01 10:00:10',
  '[CQ:reply,id=5000000001][CQ:at,qq=555001] 我们还在岸边。',
  '团员 2026-04-01 10:00:11',
  '[CQ:replay,id=5000000002]',
  '团员 2026-04-01 10:00:12',
  '收尾文字',
  '调查员甲 2026-04-01 10:00:13',
  '.ra灵感',
  '回声 2026-04-01 10:00:14',
  '灯光渐暗。<调查员甲>上次经过"灵感"，未归档的余音尚未消失，允许给出：',
  'D100=56/70 【成功】',
  '调查员甲 2026-04-01 10:00:15',
  '.r2d100',
  '回声 2026-04-01 10:00:16',
  '<调查员甲>2D100=50[2D100=27+23]',
  '调查员甲 2026-04-01 10:00:17',
  '。R调查员甲害羞程度',
  '回声 2026-04-01 10:00:18',
  '由于调查员甲害羞程度，<调查员甲>掷出了 d=84[D100]=84'
].join('\r\n')

function assertSimple(body: string) {
  expect(body).toContain('调查员甲 · 理智检定')
  expect(body).toContain('D100=4/70（大成功）')
  expect(body).toContain('理智 70 → 68')
  expect(body).toContain('.sc 0/1D6')
  expect(body).toContain('.rh')
  expect(body).toContain('D100=99')
  expect(body).not.toMatch(/99\/60|仅供测试的群|123456789|海潮退去|CQ:repl|500000000/)
  expect(body).toContain('我们还在岸边。')
  expect(body).toContain('收尾文字')
  expect(body).not.toMatch(/CQ:at|555001|未归档的余音/)
  expect(body).toContain('调查员甲 · 灵感检定')
  expect(body).toContain('D100=56/70（成功）')
  expect(body).toContain('2D100=27+23=50')
  expect(body).toContain('调查员甲 · 害羞程度')
  expect(body).toContain('D100=84')
  expect(body).not.toContain('84[D100]=84')
}

function assertOriginal(body: string) {
  expect(body).toContain('海潮退去')
  expect(body).toContain('D100=4/70【成功】')
  expect(body).toContain('仅供测试的群')
  expect(body).toContain('D100=99/60【失败】')
  expect(body).toContain('我们还在岸边。')
  expect(body).not.toContain('CQ:repl')
  expect(body).not.toContain('大成功')
  expect(body).not.toMatch(/CQ:at|555001/)
  expect(body).toContain('未归档的余音')
  expect(body).toContain('2D100=50[2D100=27+23]')
  expect(body).toContain('。R调查员甲害羞程度')
  expect(body).toContain('d=84[D100]=84')
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const appearance = (page: Page) => page.getByRole('dialog', { name: '排版与阅读', exact: true })
const exportDialog = (page: Page) => page.getByRole('dialog', { name: '导出正文', exact: true })

async function open(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  page.on('dialog', (d) => d.accept())
  await acceptAppConfirmations(page)
  await page.goto('/')
  await page.evaluate((platform) => {
    document.documentElement.dataset.platform = platform
  }, 'android')
  await button(page, '选择并确认保存位置').click()
  await button(page, '新增模组').click()
  await page.getByLabel('模组名称', { exact: true }).fill('公开导出偏好')
  await button(page, '保存修改').click()
  await expandModules(page)
  await button(page, '新增手动场次').click()
  await page.getByLabel('手动正文', { exact: true }).fill(lines)
  await expect(page.locator('.lb-preview')).toContainText('QQ 聊天记录 · 13 条发言 · 3 位团员')
  await button(page, '保存修改').click()
  await expect(page.locator('.record-card')).toHaveCount(1)
  await button(page, '数据与设置').click()
  await page.getByLabel('隐藏系统消息', { exact: true }).check()
  await page.getByLabel('简化判定描述', { exact: true }).check()
  await button(page, '跑团记录').click()
  await expandModules(page)
  await page.locator('.record-card').click()
  await expect(page.locator('.messages')).toContainText('D100=4/70（大成功）')
  assertSimple(await page.locator('.messages').innerText())
}

async function save(page: Page) {
  const dialog = exportDialog(page)
  await dialog.getByRole('button', { name: '保存导出文件', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.recent-saved-title')).toBeVisible()
}

async function download(page: Page, pattern: RegExp, count: number) {
  await button(page, '刷新测试文件列表').click()
  const summary = page.getByText('测试文件（' + count + '）', { exact: true })
  await expect(summary).toBeVisible()
  if (!(await summary.evaluate((el) => el.parentElement?.hasAttribute('open')))) await summary.click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: pattern }).click()
  return readFile((await (await download).path())!)
}

test('全局简化、单模组原始、阅读临时和单次导出互不覆盖，回读两份 TXT', async ({ page }, info) => {
  await open(page)
  await button(page, '排版与阅读').click()
  const simple = appearance(page).getByLabel('简化判定描述')
  await expect(simple).toBeChecked()
  await simple.uncheck()
  await button(page, '本模组沿用').click()
  await expect(appearance(page)).toContainText('阅读过滤 · 本模组')
  await button(page, '完成').click()
  assertOriginal(await page.locator('.messages').innerText())
  await button(page, '排版与阅读').click()
  await simple.check()
  await button(page, '完成').click()
  assertSimple(await page.locator('.messages').innerText())
  await button(page, '导出 TXT').click()
  const dialog = exportDialog(page)
  await expect(dialog).toContainText('将导出原始描述（模组设置）')
  await button(page, '简化描述').click()
  await expect(dialog).toContainText('将导出简化描述（本次指定）')
  await expect(dialog.getByRole('button', { name: '简化描述', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await expect(dialog.getByRole('heading', { name: '导出正文' })).toBeVisible()
  await expect(dialog).not.toContainText('批量')
  const row = dialog.getByRole('group', { name: '本次导出的判定描述' })
  const rects = await row.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    })
  )
  expect(rects).toHaveLength(3)
  expect(new Set(rects.map((r) => r.y)).size).toBe(1)
  expect(new Set(rects.map((r) => r.height)).size).toBe(1)
  expect(rects[2]!.x + rects[2]!.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: info.outputPath('one-off-export.png') })
  for (const [width, height] of [
    [320, 568],
    [820, 1180],
    [1180, 820],
    [390, 844]
  ] as const) {
    await page.setViewportSize({ width, height })
    const sizes = await dialog
      .locator('[role="combobox"], .ep-row button, .dialog-actions button')
      .evaluateAll((nodes) =>
        nodes.map((el) => {
          const rect = el.getBoundingClientRect()
          return {
            h: rect.height,
            x: rect.left,
            end: rect.right,
            y: rect.top,
            overflow: el.scrollWidth - el.clientWidth
          }
        })
      )
    expect(sizes).toHaveLength(6)
    for (const item of sizes) {
      expect(item.h).toBeGreaterThanOrEqual(40)
      expect(item.x).toBeGreaterThanOrEqual(0)
      expect(item.end).toBeLessThanOrEqual(width)
      expect(item.overflow).toBeLessThanOrEqual(1)
    }
    expect(Math.max(...sizes.map((s) => s.h)) - Math.min(...sizes.map((s) => s.h))).toBeLessThanOrEqual(1)
    expect(new Set(sizes.slice(1, 4).map((s) => s.y)).size).toBe(1)
    await page.screenshot({ path: info.outputPath('export-layout-' + width + '.png') })
  }
  await save(page)
  assertSimple((await download(page, /场\.txt$/, 1)).toString('utf8'))
  await button(page, '导出 TXT').click()
  await expect(dialog).toContainText('将导出原始描述（模组设置）')
  await save(page)
  assertOriginal((await download(page, /场 \(2\)\.txt$/, 2)).toString('utf8'))
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  assertOriginal(await page.locator('.messages').innerText())
  await button(page, '排版与阅读').click()
  await appearance(page).getByRole('button', { name: '跟随全局', exact: true }).click()
  await button(page, '完成').click()
  assertSimple(await page.locator('.messages').innerText())
  await button(page, '更多导出格式').click()
  await expect(dialog).toContainText('将导出简化描述（全局设置）')
  await dialog.getByRole('combobox', { name: '文件格式' }).click()
  await page.getByRole('option', { name: '原始 JSON', exact: true }).click()
  await expect(dialog).toContainText('原始 JSON 保留完整正文')
  await expect(row).toHaveCount(0)
})

test('单次简化 PDF 按实际绘制内容及最终文件第一张图的像素回读', async ({ page }, info) => {
  await open(page)
  await button(page, '更多导出格式').click()
  const dialog = exportDialog(page)
  await dialog.getByRole('combobox', { name: '文件格式' }).click()
  await page.getByRole('option', { name: 'PDF', exact: true }).click()
  await button(page, '原始描述').click()
  await button(page, '简化描述').click()
  await page.evaluate(() => {
    const printed: string[] = []
    const capture: { printed: string[]; hash?: Promise<string> } = { printed }
    Object.assign(window, { exportTestPDF: capture })
    const text = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.width === 1240 && this.canvas.height === 1754) printed.push(args[0])
      return text.apply(this, args)
    }
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, kind, quality) {
      if (this.width === 1754 && this.height === 1240 && kind === 'image/png') {
        const image = this.getContext('2d')!.getImageData(0, 0, this.width, this.height).data
        const stride = this.width * 3 + 1
        const rgb = new Uint8Array(stride * this.height)
        for (let y = 0; y < this.height; y++)
          for (let x = 0; x < this.width; x++) {
            const src = (y * this.width + x) * 4,
              dst = y * stride + 1 + x * 3
            rgb[dst] = image[src]!
            rgb[dst + 1] = image[src + 1]!
            rgb[dst + 2] = image[src + 2]!
          }
        capture.hash = crypto.subtle
          .digest('SHA-256', rgb)
          .then((result) =>
            Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, '0')).join('')
          )
      }
      return encode.call(this, callback, kind, quality)
    }
  })
  await save(page)
  const observed = await page.evaluate(async () => {
    const result = (window as unknown as { exportTestPDF: { printed: string[]; hash?: Promise<string> } })
      .exportTestPDF
    return { body: result.printed.join('\n'), hash: await result.hash }
  })
  assertSimple(observed.body)
  const pdf = await download(page, /场\.pdf$/, 1)
  await info.attach('公开测试 PDF', { body: pdf, contentType: 'application/pdf' })
  expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
  const source = pdf.toString('latin1')
  expect(source.match(/\/Type\s*\/Page\b/g)).toHaveLength(1)
  const image = /\/Subtype \/Image[\s\S]*?\/Length (\d+) >>\nstream\n/.exec(source)!
  const start = image.index + image[0].length
  const pixels = inflateSync(pdf.subarray(start, start + Number(image[1])))
  const hash = createHash('sha256')
    .update(rgbReferenceRows(pixels, 1754, 1240))
    .digest('hex')
  expect(hash).toBe(observed.hash)
  expect(source.slice(-32)).toContain('%%EOF')
})
