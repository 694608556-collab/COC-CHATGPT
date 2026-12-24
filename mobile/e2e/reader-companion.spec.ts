import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { expandModules } from './helpers'

/** Resolve a visible, stationary hit target after WebKit finishes following a page jump. */
async function pressPoint(row: Locator) {
  let point = { x: -1, y: -1 }
  let since = 0
  await expect
    .poll(
      async () => {
        const next = await row.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const x = Math.round(box.left + box.width / 2)
          const y = Math.round(box.top + box.height / 2)
          return { x, y, now: performance.now(), hit: el.contains(document.elementFromPoint(x, y)) }
        })
        if (!next.hit || next.x !== point.x || next.y !== point.y) since = next.now
        point = { x: next.x, y: next.y }
        return next.hit && next.now - since >= 160
      },
      { intervals: [60, 80, 100] }
    )
    .toBe(true)
  return { pointerId: 9, pointerType: 'touch', isPrimary: true, clientX: point.x, clientY: point.y }
}

/** Read geometry before any screenshot can invalidate WebKit's layout cache. */
async function checkExpandedActions(sheet: Locator) {
  const shape = await sheet.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return { top: box.top, bottom: innerHeight - box.bottom, scrollable: el.scrollHeight > el.clientHeight }
  })
  expect(shape.top).toBeGreaterThanOrEqual(0)
  expect(shape.bottom).toBeGreaterThanOrEqual(0)
  expect(Math.abs(shape.top - shape.bottom)).toBeLessThanOrEqual(1)
  for (const name of ['本模组沿用', '完成']) {
    const button = sheet.getByRole('button', { name, exact: true })
    await expect(button).toBeEnabled()
    if (shape.scrollable) await button.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
    await expect(button).toBeInViewport()
    expect(
      await button.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      })
    ).toBe(true)
  }
}

async function open(page: Page) {
  await expandModules(page)
  await page.locator('[data-record-id="demo-long"]').click()
  await expect(page.locator('.messages article')).toHaveCount(100)
}

test.beforeEach(async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept())
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '载入公开测试数据' }).click()
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await expect(page.getByRole('status')).toContainText('导入完成')
  await page.reload()
  await open(page)
})

test('本模组过滤、临时展开、排版与沉浸', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('排版与阅读').click()
  const appearance = page.getByRole('dialog', { name: '排版与阅读' })
  await appearance.getByText('小说', { exact: true }).click()
  await appearance.getByText('暖纸', { exact: true }).click()
  await expect(button('检定复盘')).toHaveCount(0)
  await button('沉浸阅读').click()
  await expect(appearance.getByLabel('简化判定描述')).toBeChecked()
  await expect(page.locator('.messages')).toContainText('.ra 侦查 骰子专用词')
  await appearance.getByText('自定义过滤', { exact: true }).click()
  const commands = appearance.getByLabel('隐藏骰指令')
  await expect(commands).not.toBeChecked()
  await commands.check()
  await checkExpandedActions(appearance)
  await button('本模组沿用').click()
  await expect(appearance).toContainText('阅读过滤 · 本模组')
  await button('完成').click()
  await expect(page.locator('.messages')).not.toContainText('骰子专用词')
  await page.reload()
  await open(page)
  await expect(page.locator('.messages')).toHaveAttribute('data-layout', '小说')
  await expect(page.locator('.messages')).toHaveAttribute('data-paper', '暖纸')
  await expect(page.locator('.messages')).not.toContainText('骰子专用词')
  const field = page.getByRole('searchbox', { name: '搜索整场正文' })
  await field.fill('骰子专用词')
  await field.press('Enter')
  await expect(page.locator('.search-results')).toContainText('匹配 0 条')
  await button('含隐藏内容').click()
  await expect(page.locator('.search-target')).toContainText('骰子专用词')
  await button('含隐藏内容').click()
  await expect(page.locator('.messages')).not.toContainText('骰子专用词')
  await button('沉浸').click()
  await expect(page.locator('.bottom-nav')).toBeHidden()
  await button('退出沉浸').click()
  await expect(page.locator('.bottom-nav')).toBeVisible()
})

test('长按添加书签，编辑备注后跨页续读且分享预览不外露私人备注', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('下一页').click()
  const msg = page.locator('[data-message-id="demo-message-132"]')
  await msg.evaluate((n) => n.scrollIntoView({ block: 'center' }))
  const progress = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('coc-reader-position-v1/demo-long') || 'null')?.id)
  await expect.poll(progress).toMatch(/^demo-message-1[12][0-9]$/)
  const saved = await progress()
  await page.reload()
  await open(page)
  await page.getByRole('button', { name: /继续阅读 · 第/ }).click()
  await expect(page.locator('.search-target')).toHaveAttribute('data-message-id', saved)
  await expect(page.locator('.search-target')).toBeInViewport()
  await msg.evaluate((n) => n.scrollIntoView({ block: 'center' }))
  const touch = await pressPoint(msg)
  await msg.dispatchEvent('pointerdown', touch)
  await expect(button('添加书签')).toBeVisible()
  await msg.dispatchEvent('pointerup', touch)
  await button('添加书签').click()
  await expect(msg).toHaveAttribute('data-marker', '书签')
  await msg.click({ button: 'right' })
  await expect(button('添加批注')).toHaveCount(0)
  await expect(button('添加书签')).toHaveCount(0)
  await button('编辑书签').click()
  await page.getByLabel('私人备注').fill('仅自己可见的想法')
  await button('保存标记').click()
  await expect(page.getByLabel('私人备注')).toHaveCount(0)
  await page.reload()
  await open(page)
  await button('本场标记 1').click()
  await expect(page.locator('.rc-item')).toHaveCount(1)
  await page.getByRole('button', { name: /书签.*仅自己可见的想法/ }).click()
  await expect(msg).toBeInViewport()
  await msg.click({ button: 'right' })
  await button('分享片段').click()
  await page.getByLabel('连续发言数').fill('2')
  const share = page.getByRole('dialog', { name: '分享片段' })
  await expect(share).toContainText('原始掷骰描述')
  await expect(share).toContainText('第133条')
  await expect(share).toContainText('第134条')
  await expect(share).not.toContainText('仅自己可见的想法')
  await expect(share).not.toContainText('example.invalid')
  await button('关闭面板').click()
  await button('排版与阅读').click()
  await page.getByRole('dialog', { name: '排版与阅读' }).getByLabel('简化判定描述').check()
  await button('完成').click()
  await msg.click({ button: 'right' })
  await button('分享片段').click()
  await expect(share).toContainText('已简化判定描述')
  await expect(share).not.toContainText('原始掷骰描述')
  await button('关闭面板').click()
  await button('含隐藏内容').click()
  await msg.click({ button: 'right' })
  await button('分享片段').click()
  await expect(share).toContainText('原始掷骰描述')
  await expect(share).not.toContainText('已简化判定描述')
  await button('关闭面板').click()
  await msg.dblclick()
  await expect(page.getByRole('dialog', { name: '编辑正文' })).toBeVisible()
})

test('平板沉浸横屏左侧目录、竖屏收回，换页后发言仍定位', async ({ page }) => {
  await page.evaluate(() => (document.documentElement.dataset.platform = 'ios'))
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.getByRole('button', { name: '沉浸', exact: true }).click()
  const toc = page.getByRole('complementary', { name: '本场目录' })
  await expect(toc).toBeVisible()
  await toc.getByRole('button', { name: /第 101 至 200 条/ }).click()
  const row = page.locator('[data-message-id="demo-message-100"]')
  await expect(row).toBeInViewport()
  expect((await toc.boundingBox())!.x + (await toc.boundingBox())!.width).toBeLessThan(
    (await row.boundingBox())!.x
  )
  await page.setViewportSize({ width: 820, height: 1180 })
  await expect(toc).toBeHidden()
  await expect(page.getByRole('button', { name: '目录', exact: true })).toBeVisible()
  await expect(row).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820)
})

test('旧版同一条发言的书签和批注都能定位编辑，升级后备注不丢失', async ({ page }) => {
  // Seed only this test context's public demo. Simulate a journal written by the previous version.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('coc-logbook-journal-v1', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('marks', 'readwrite')
          const stamp = '2026-05-01T00:00:00.000Z'
          for (const [kind, text] of [
            ['书签', '先前定位'],
            ['批注', '先前的私人想法']
          ] as const) {
            tx.objectStore('marks').put({
              id: 'public-old-' + kind,
              recordId: 'demo-long',
              moduleId: 'demo-module-0',
              messageId: 'demo-message-4',
              kind,
              text,
              quote: '在灯塔附近发现铜钥匙',
              createdAt: stamp,
              updatedAt: stamp
            })
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      })
  )
  await page.reload()
  await open(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('本场标记 2').click()
  const marks = page.locator('.rc-item')
  await expect(marks).toHaveCount(2)
  await expect(marks.locator('b')).toHaveText(['书签', '书签'])
  await marks.filter({ hasText: '先前的私人想法' }).getByRole('button', { name: '编辑', exact: true }).click()
  await expect(page.getByLabel('私人备注')).toHaveValue('先前的私人想法')
  await page.getByRole('combobox', { name: '标记类型', exact: true }).click()
  await expect(page.getByRole('option', { name: '批注', exact: true })).toHaveCount(0)
  await page.getByRole('option', { name: '书签', exact: true }).click()
  await page.getByLabel('私人备注').fill('补充后的私人想法')
  await button('保存标记').click()
  await expect(page.getByLabel('私人备注')).toHaveCount(0)
  await page.reload()
  await open(page)
  await button('本场标记 2').click()
  await expect(marks.filter({ hasText: '先前定位' })).toHaveCount(1)
  await page.getByRole('button', { name: /书签.*补充后的私人想法/ }).click()
  await expect(page.locator('[data-message-id="demo-message-4"]')).toBeInViewport()
  await page.locator('[data-message-id="demo-message-4"]').click({ button: 'right' })
  await expect(button('添加批注')).toHaveCount(0)
  await button('分享片段').click()
  const preview = page.getByRole('dialog', { name: '分享片段' })
  await expect(preview).toContainText('铜钥匙')
  await expect(preview).not.toContainText('补充后的私人想法')
  await expect(preview).not.toContainText('先前定位')
  const downloaded = page.waitForEvent('download')
  await preview.getByRole('button', { name: '保存片段长图' }).click()
  const file = await downloaded
  expect(file.suggestedFilename()).toBe('COC-精彩片段.png')
  const png = await readFile(await file.path())
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(png.readUInt32BE(16)).toBe(2160)
  expect(png.readUInt32BE(20) % 2).toBe(0)
  expect(png.toString('ascii', 37, 41)).toBe('tEXt')
  expect(png.toString('latin1', 41, 41 + png.readUInt32BE(33))).toContain('4 Point Stars by Steve Schoger')
})

test('深色大字号时阅读与导出控件不会溢出，关闭导出后回到原记录', async ({ page }, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.setViewportSize({ width: 1180, height: 820 })
  await button('排版与阅读').click()
  const appearance = page.getByRole('dialog', { name: '排版与阅读' })
  const row = appearance.locator('.rc-appearance button')
  await expect(row).toHaveCount(6)
  const positions = await row.evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().y))
  expect(new Set(positions).size).toBe(1)
  await appearance.screenshot({ path: info.outputPath('wide-reader-choices.png') })
  await button('完成').click()
  await button('数据与设置').click()
  await button('深色模式').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const large = page
    .getByRole('group', { name: '显示字号' })
    .getByRole('button', { name: '特大', exact: true })
  await large.click()
  await expect(large).toHaveAttribute('aria-pressed', 'true')
  await button('跑团记录').click()
  await open(page)
  await page.setViewportSize({ width: 320, height: 568 })
  await button('排版与阅读').click()
  await appearance.getByText('自定义过滤', { exact: true }).click()
  await expect(appearance.getByLabel('简化判定描述')).toHaveCount(1)
  expect(await appearance.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await checkExpandedActions(appearance)
  await appearance.screenshot({ path: info.outputPath('dark-reader-choices.png') })
  await button('完成').click()
  await button('更多导出格式').click()
  const dialog = page.getByRole('dialog', { name: '导出正文' })
  await dialog.getByText('其他正文过滤选项', { exact: true }).click()
  await dialog.getByLabel('隐藏掷骰指令').check()
  const content = dialog.locator('.dialog-body')
  expect(await content.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeInViewport()
  await page.screenshot({ path: info.outputPath('dark-export-choices.png') })
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.messages')).toContainText('骰子专用词')
})

test('窄屏到平板的排版和配色并排，文字留在轮廓里且可分别点选', async ({ page }, info) => {
  await page.getByRole('button', { name: '排版与阅读', exact: true }).click()
  const appearance = page.getByRole('dialog', { name: '排版与阅读' })
  const row = appearance.locator('.rc-appearance button')
  await expect(row).toHaveCount(6)
  for (const scale of [1, 1.25]) {
    await page.evaluate((size) => document.documentElement.style.setProperty('--display-scale', String(size)), scale)
    for (const width of [280, 320, 340, 350, 360, 375, 393, 400, 401, 430, 500, 501, 820, 1180]) {
      await page.setViewportSize({ width, height: 780 })
      const boxes = await row.evaluateAll((nodes) =>
        nodes.map((el) => {
          const b = el.getBoundingClientRect()
          const frame = getComputedStyle(el, '::before')
          const text = document.createRange()
          text.selectNodeContents(el)
          const t = text.getBoundingClientRect()
          return {
            x: b.x, end: b.right, y: b.y, height: b.height, width: b.width,
            inset: Math.min(t.left - b.left - parseFloat(frame.left), b.right - t.right - parseFloat(frame.right)),
            frame: b.height - parseFloat(frame.top) - parseFloat(frame.bottom),
            hit: el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
          }
        })
      )
      for (const [i, b] of boxes.entries()) {
        const state = JSON.stringify({ width, scale, i, b })
        expect(Math.abs(b.y - boxes[0]!.y), state).toBeLessThan(1)
        expect(b.height, state).toBeGreaterThanOrEqual(44)
        expect(b.width, state).toBeGreaterThanOrEqual(width >= 320 ? 44 : 36)
        expect(b.frame, state).toBeCloseTo(32, 0)
        expect(b.inset, state).toBeGreaterThanOrEqual(1)
        expect(b.hit, state).toBe(true)
        if (i) expect(b.x, state).toBeGreaterThan(boxes[i-1]!.end)
      }
      if (width === 320 || width === 393) {
        await appearance.screenshot({ path: info.outputPath('reader-choices-' + width + '-' + scale + '.png') })
      }
      if (width === 320) {
        for (const i of [1, 4, 2, 5, 0, 3]) {
          await row.nth(i).click()
          await expect(row.nth(i)).toHaveAttribute('aria-pressed', 'true')
        }
      }
    }
  }
})
