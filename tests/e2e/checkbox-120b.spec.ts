import { test, expect, _electron as electron, type Locator, type TestInfo } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')

async function launchLogbook() {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'fetch-label-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--no-sandbox', '--user-data-dir=' + directory],
    cwd: root,
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: directory, TEMP: directory, TMP: directory }
  })
  return { app, directory }
}

async function exercise(box: Locator, info: TestInfo, name: string) {
  const row = box.locator('xpath=ancestor::label[1]')
  await expect(box).toBeVisible()
  await row.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  const geometry = await row.evaluate(el => {
    const check = el.querySelector('input')!.getBoundingClientRect()
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    while (text.nextNode()) if (text.currentNode.textContent?.includes('保存时联网获取完整正文')) {
      range.selectNodeContents(text.currentNode)
      break
    }
    const label = el.getBoundingClientRect()
    const first = range.getClientRects()[0]!
    return {
      gap: first.left - check.right,
      delta: Math.abs(first.top + first.height / 2 - check.top - check.height / 2),
      lines: range.getClientRects().length,
      horizontalOverflow: el.scrollWidth - el.clientWidth,
      side: check.width, height: check.height,
      hit: el.contains(document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2)),
      point: { x: first.left + first.width / 2 - label.left, y: first.top + first.height / 2 - label.top }
    }
  })
  await info.attach(name + '-geometry', { body: JSON.stringify(geometry), contentType: 'application/json' })
  await row.screenshot({ path: info.outputPath(name + '-option.png') })
  expect(geometry.lines).toBe(1)
  expect(geometry.delta).toBeLessThanOrEqual(1.6)
  expect(geometry.gap).toBeGreaterThanOrEqual(6)
  expect(geometry.gap).toBeLessThanOrEqual(12)
  expect(geometry.horizontalOverflow).toBeLessThanOrEqual(1)
  expect(geometry.height).toBeGreaterThanOrEqual(14)
  expect(Math.abs(geometry.height - geometry.side)).toBeLessThanOrEqual(1)
  expect(geometry.hit).toBe(true)
  const checked = await box.isChecked()
  await row.click({ position: geometry.point })
  await expect(box).toBeChecked({ checked: !checked })
  await row.screenshot({ path: info.outputPath(name + '-toggled.png') })
  await box.click()
  await expect(box).toBeChecked({ checked })
}

test('新增在线场次的联网选项在同一行，点文字或方框只切换一次', async () => {
  const info = test.info()
  const { app } = await launchLogbook()
  try {
    const page = await mainWindow(app)
    await page.evaluate(async () => {
      await window.coc.modules.create({ name: '测试模组', playStatus: 'running', kps: [], pairs: [] })
    })
    await page.reload()
    await page.getByRole('button', { name: '+ 添加场次', exact: true }).click()
    const form = page.getByRole('dialog', { name: '新增场次' })
    const box = form.getByRole('checkbox', { name: '保存时联网获取完整正文', exact: true })
    await expect(box).toHaveCount(0)
    await form.getByLabel('海豹完整网址').fill('https://log.weizaima.com/?key=public-checkbox-example')
    await expect(box).toBeChecked()
    await exercise(box, info, 'standard')
    await form.screenshot({ path: info.outputPath('online-fetch-checked.png') })
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark'
      document.documentElement.style.setProperty('--display-scale','1.3')
    })
    await exercise(box, info, 'large')
    await box.uncheck()
    await expect(box).not.toBeChecked()
    await form.screenshot({ path: info.outputPath('online-fetch-dark-unchecked.png') })
    await form.getByLabel('海豹完整网址').clear()
    await expect(box).toHaveCount(0)
    await form.getByLabel('海豹完整网址').fill('https://log.weizaima.com/?key=public-checkbox-two')
    await expect(box).not.toBeChecked()
    await form.getByLabel('手动记录正文').fill('保留手动正文。')
    await expect(box).toHaveCount(0)
  } finally {
    await app.close()
  }
})
