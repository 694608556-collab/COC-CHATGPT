import { expect, test, type Page, type Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { searchSample } from '../src/dev/sample'
import { acceptAppConfirmations, expandModules } from './helpers'

async function prepare(page: Page) {
  const sample = searchSample()
  sample.modules[0]!.name = '公开模组'
  sample.records[0]!.name = '第一场'
  sample.records[1]!.name = '第二场'
  await acceptAppConfirmations(page)
  page.on('dialog', d => d.accept())
  // Only the browser test adapter downloads files when no native chooser is available.
  await page.addInitScript(() => {
    window.open = () => null
    Object.defineProperty(navigator, 'canShare', { value: () => false })
  })
  await page.route('**/', async route => {
    const response = await route.fetch()
    const text = await response.text()
    const html = process.env.COC_PLATFORM === 'ios'
      ? text.replace('<html lang="zh-CN"', '<html lang="zh-CN" data-platform="ios"')
        .replace('viewport-fit=contain', 'maximum-scale=1,viewport-fit=cover')
      : text
    await route.fulfill({ response, body: html })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const file = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '选择备份并预览' }).click()
  await (await file).setFiles({
    name: 'public-export-fixture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sample))
  })
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await expect(page.getByRole('status')).toContainText('导入完成')
  await page.getByRole('button', { name: '跑团记录', exact: true }).click()
  await expandModules(page)
}

async function viewFile(page: Page, receipt: Locator, button: string) {
  const download = page.waitForEvent('download', { timeout: 7000 })
  await receipt.getByRole('button', { name: button, exact: true }).click()
  const file = await download
  return { name: file.suggestedFilename(), data: await readFile(await file.path()) }
}

async function measure(section: Locator) {
  const result = await section.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, bottom: r.bottom, top: r.top, width: innerWidth, height: innerHeight,
      overflow: el.scrollWidth - el.clientWidth, pageOverflow: document.documentElement.scrollWidth - innerWidth }
  })
  expect(result.left).toBeGreaterThanOrEqual(-1)
  expect(result.right).toBeLessThanOrEqual(result.width + 1)
  expect(result.top).toBeGreaterThanOrEqual(-1)
  expect(result.bottom).toBeLessThanOrEqual(result.height + 1)
  expect(result.overflow).toBeLessThanOrEqual(1)
  expect(result.pageOverflow).toBeLessThanOrEqual(1)
}

for (const [width, height] of [[360, 800], [390, 844], [820, 1180], [1180, 820]] as const) {
  test('导出设置对齐、保存回读与文件入口 ' + width + 'x' + height, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    if (width === 390 || width === 1180) await page.emulateMedia({ colorScheme: 'dark' })
    await prepare(page)
    await page.locator('[data-drag-id="demo-long"] .record-card').click()
    await page.getByRole('button', { name: '导出 TXT', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '导出正文', exact: true })
    await expect(dialog.locator('.ep-box strong').first()).toBeVisible()
    await measure(dialog)
    const insets = await dialog.evaluate(el =>
      ['h2', '.ep-box strong', '.ep-row'].map(sel =>
        el.querySelector(sel)!.getBoundingClientRect().left - el.getBoundingClientRect().left
      )
    )
    expect(Math.min(...insets)).toBeGreaterThanOrEqual(12)
    expect(Math.max(...insets) - Math.min(...insets)).toBeLessThanOrEqual(2)
    await page.screenshot({ path: info.outputPath('export-' + width + '.png') })
    await dialog.getByRole('button', { name: '保存导出文件', exact: true }).click()
    const receipt = page.locator('.recent-export')
    await expect(receipt).toContainText('TXT 已保存并回读校验。')
    await expect(receipt).toContainText('公开模组第一场.txt')
    await expect(receipt.getByRole('combobox')).toHaveCount(0)
    await measure(receipt)
    await page.screenshot({ path: info.outputPath('receipt-' + width + '.png') })
    const opened = await viewFile(page, receipt, '打开文件')
    expect(opened.name).toMatch(/公开模组第一场\.txt$/)
    expect(opened.data.toString('utf8')).toContain('灯塔的大门仍然紧闭')
    const shared = await viewFile(page, receipt, '分享文件')
    expect(shared.name).toBe(opened.name)
    expect(shared.data.equals(opened.data)).toBe(true)
    await receipt.getByRole('button', { name: '关闭最近保存' }).click()
    await expect(receipt).toHaveCount(0)
  })
}

test('批量导出逐份可选，展开期间不消失，选定后打开与分享均指向所选文件', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await prepare(page)
  const group = page.locator('.module-group').filter({ hasText: '公开模组' })
  await group.getByRole('button', { name: '全选此模组', exact: true }).click()
  await group.getByRole('button', { name: '批量导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '批量导出', exact: true })
  const format = dialog.getByRole('combobox', { name: '文件格式' })
  if (!(await format.innerText()).includes('TXT')) {
    await format.click()
    await page.getByRole('option', { name: /TXT/ }).click()
  }
  await page.clock.install()
  await dialog.getByRole('button', { name: '保存导出文件', exact: true }).click()
  const receipt = page.locator('.recent-export')
  await expect(receipt).toContainText('2 个文件保存并回读校验')
  await measure(receipt)
  const select = receipt.getByRole('combobox', { name: '最近保存：选择文件' })
  await select.click()
  await page.clock.fastForward(5000)
  await expect(receipt).toBeVisible()
  const items = page.getByRole('option')
  await expect(items).toHaveCount(2)
  await page.screenshot({ path: info.outputPath('batch.png') })
  await items.filter({ hasText: '第一场' }).click()
  await expect(select).toContainText('第一场')
  const first = await viewFile(page, receipt, '打开文件')
  expect(first.name).toMatch(/第一场\.txt$/)
  expect(first.data.toString('utf8')).toContain('灯塔的大门仍然紧闭')
  await select.click()
  await items.filter({ hasText: '第二场' }).click()
  const second = await viewFile(page, receipt, '分享文件')
  expect(second.name).toMatch(/第二场\.txt$/)
  expect(second.data.toString('utf8')).toContain('窗边有一封信')
  expect(second.data.equals(first.data)).toBe(false)
  await page.clock.fastForward(3600)
  await expect(receipt).toHaveCount(0)
})

test('表格提示能直接打开真实 Excel，关闭后不再显示旧文件', async ({ page }) => {
  await prepare(page)
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  await page.getByRole('button', { name: '导出记录 Excel', exact: true }).click()
  const receipt = page.locator('.recent-export')
  await expect(receipt).toContainText('记录表格已保存并回读校验')
  const xlsx = await viewFile(page, receipt, '打开文件')
  expect(xlsx.name).toMatch(/\.xlsx$/)
  expect(xlsx.data.subarray(0, 4).toString('hex')).toBe('504b0304')
  await receipt.getByRole('button', { name: '关闭最近保存' }).click()
  await expect(receipt).toHaveCount(0)
})
