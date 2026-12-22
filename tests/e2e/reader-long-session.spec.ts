import { expect, test, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

test('长场次全文分段显示，快速改词、跳到末段、书签、双击编辑和重新载入定位相同', async () => {
  const info = test.info()
  const root = path.resolve(import.meta.dirname, '../..')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'work', 'reader-long-'))
  const app = await electron.launch({
    executablePath: process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--no-sandbox', '--user-data-dir=' + dir],
    cwd: root,
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: dir, TEMP: dir, TMP: dir }
  })
  try {
    const page = await mainWindow(app)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const total = 7000
    const target = 6814
    await page.evaluate(async ({ total, target }) => {
      const mod = await window.coc.modules.create({ name: '长场次测试', playStatus: 'running' })
      const manualContent = Array.from({ length: total }, (_, i) => i === target
        ? '梧桐树下有一把玻璃钥匙。'
        : i + ' 远处的灯亮了。' + '越过那一片山坡，看到了江水。'.repeat(i % 10 === 0 ? 9 : 0)
      ).join('\n')
      await window.coc.records.create({ moduleId: mod.id, manualContent, name: '夜行' })
      await window.coc.records.create({ moduleId: mod.id, manualContent: '第二段离开时忘记了包。', name: '余晖' })
    }, { total, target })
    await page.reload()
    const input = page.locator('.module-search')
    await input.fill('玻璃钥匙')
    await input.fill('第二段')
    const moduleHit = page.locator('.module-search-hit')
    await expect(moduleHit).toHaveCount(1)
    await expect(moduleHit).toContainText('余晖')
    await input.fill('玻璃钥匙')
    await expect(moduleHit).toHaveCount(1)
    await expect(moduleHit).toContainText('夜行')
    await moduleHit.click()
    const all = page.locator('.log-preview article')
    const message = page.locator('.log-preview article[data-message-index="' + target + '"]')
    await expect(all).toHaveCount(total)
    await expect(message).toHaveClass(/message-active/)
    await expect(page.locator('.log-batch').first()).toHaveCSS('content-visibility', 'visible')
    await expect(page.locator('.log-batch[data-target]')).toHaveCSS('content-visibility', 'visible')
    await expect(message.locator('mark')).toHaveText('玻璃钥匙')
    await expect(message).toBeInViewport()
    await page.waitForFunction(i => {
      const line = document.querySelector('[data-message-index="' + i + '"]')!
      const parent = document.querySelector('.log-preview')!.getBoundingClientRect()
      const current = line.getBoundingClientRect()
      return current.top >= parent.top && current.bottom <= parent.bottom
    }, target, { timeout: 4500 })
    await page.screenshot({ path: info.outputPath('reader-jump.png') })
    await page.locator('.detail-search-results').getByRole('button', { name: '清除' }).click()
    const search = page.getByPlaceholder('在当前场次正文内搜索')
    await search.fill('远处的灯')
    const hits = page.locator('.detail-search-results[aria-busy="false"] .detail-search-hit')
    await expect(hits).toHaveCount(total - 1)
    await expect(hits.last()).toContainText('6999 远处的灯')
    await hits.last().click()
    await expect(all.last()).toBeInViewport()
    await expect(all.last().locator('mark')).toHaveText('远处的灯')
    await all.nth(3542).scrollIntoViewIfNeeded()
    // Before the observer runs, querying a missing mark through Playwright can synchronously
    // build a name for each of the 7,000 accessible rows. Check the exact row in the page,
    // then verify its text, position and visibility within the original assertion budget.
    const deadline = Date.now() + 8000
    await page.waitForFunction(() => {
      const marks = document.querySelectorAll('.log-preview article[data-message-index="3542"] mark')
      return marks.length === 1 && marks[0]!.textContent === '远处的灯'
    }, undefined, { timeout: 600 })
    await expect(all.nth(3542).locator('mark')).toHaveText('远处的灯', { timeout: Math.max(1, deadline - Date.now()) })
    await expect(all.nth(3542)).toBeInViewport({ timeout: Math.max(1, deadline - Date.now()) })
    expect(Date.now()).toBeLessThanOrEqual(deadline)
    await expect(all).toHaveCount(total)
    await search.fill('越过')
    await search.fill('山坡')

    await search.fill('玻璃钥匙')
    await expect(hits).toHaveCount(1)
    await page.locator('.detail-search-hit').click()
    await expect(message).toBeInViewport()
    await page.locator('.detail-search-results').getByRole('button', { name: '清除' }).click()
    await message.click({ button: 'right' })
    await button('添加书签').click()
    await expect(message).toHaveAttribute('data-marker', '书签')
    await message.dblclick()
    const editor = page.getByRole('dialog', { name: '编辑正文' })
    await expect(editor.getByLabel('正文内容')).toHaveValue('梧桐树下有一把玻璃钥匙。')
    await editor.getByLabel('正文内容').fill('梧桐树下有一把水晶钥匙。')
    await editor.getByRole('button', { name: '保存正文' }).click()
    await expect(message).toContainText('水晶钥匙')
    await expect(all).toHaveCount(total)
    await button('关闭对话框').click()
    await expect(moduleHit).toHaveCount(0)
    await input.fill('水晶钥匙')
    await expect(moduleHit).toContainText('夜行')
    await page.reload()
    await page.locator('.record-name').filter({ hasText: '夜行' }).click()
    await expect(all).toHaveCount(total)
    await expect(message).toHaveAttribute('data-marker', '书签')
    await expect(message).toContainText('水晶钥匙')
    await button('本场标记 1').click()
    await page.getByRole('dialog', { name: '本场标记' }).getByRole('button', { name: /钥匙/ }).first().click()
    await expect(message).toBeInViewport()
    await expect(all.first()).toContainText('0 远处的灯')
    await expect(all.last()).toContainText('6999 远处的灯')
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
