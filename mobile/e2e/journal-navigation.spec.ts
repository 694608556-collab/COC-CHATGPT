import { test, expect, type Locator, type Page } from '@playwright/test'

async function checkRow(row: Locator) {
  await expect(row).toBeVisible()
  const boxes = await row.locator('button').evaluateAll((buttons) =>
    buttons.map((button) => {
      const r = button.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }
    })
  )
  expect(boxes.length).toBeGreaterThanOrEqual(2)
  const first = boxes[0]!
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.top - first.top)).toBeLessThanOrEqual(1)
    expect(Math.abs(box.bottom - first.bottom)).toBeLessThanOrEqual(1)
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.width).toBeGreaterThanOrEqual(44)
    if (index) expect(box.left).toBeGreaterThan(boxes[index - 1]!.right)
  }
}
async function checkClue(card: Locator) {
  await expect(card).toBeVisible()
  const gaps = await card.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const bars = el.querySelectorAll('.jr-bar')
    return [
      bars[0]!.getBoundingClientRect().top - rect.top,
      rect.bottom - bars[bars.length - 1]!.getBoundingClientRect().bottom
    ]
  })
  expect(Math.abs(gaps[0]! - gaps[1]!)).toBeLessThanOrEqual(1)
  expect(gaps[0]!).toBeLessThanOrEqual(16)
  const actions = card.locator('.jr-mark-actions')
  await checkRow(actions)
  const outlines = await actions.locator('button').evaluateAll((buttons) =>
    buttons.map((el) => {
      const border = getComputedStyle(el, '::before')
      return el.getBoundingClientRect().height - parseFloat(border.top) - parseFloat(border.bottom)
    })
  )
  for (const height of outlines) expect(height).toBeCloseTo(32, 0)
}
async function switchTab(panel: Locator, page: Page, name: string) {
  const picker = panel.getByRole('combobox', { name: '档案栏目' })
  await picker.click()
  await page.getByRole('option', { name, exact: true }).click()
  await expect(picker).toContainText(name)
}

test('档案主栏目在手机、iPad 横竖屏和放大字号下均保持控件对齐、可见，系统返回回到原栏目', async ({
  page
}, info) => {
  test.setTimeout(60000)
  page.on('dialog', (dialog) => dialog.accept())
  await page.goto('/')
  await page.evaluate((platform) => {
    document.documentElement.dataset.platform = platform
  }, process.env.COC_E2E_PLATFORM ?? 'android')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '载入公开测试数据' }).click()
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await expect(page.getByRole('status')).toContainText('导入完成')
  await page.reload()
  await page.evaluate((platform) => {
    document.documentElement.dataset.platform = platform
  }, process.env.COC_E2E_PLATFORM ?? 'android')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const nav = page.getByRole('navigation', { name: '主导航' })
  const open = nav.getByRole('button', { name: '跑团档案', exact: true })
  const panel = page.getByRole('region', { name: '跑团档案' })
  await expect(button('跑团档案')).toHaveCount(1)
  await open.click()
  await expect(open).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: '跑团档案', exact: true })).toBeVisible()
  await expect(panel).toBeVisible()
  await expect(page.locator('.jr-shade')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '跑团档案' })).toHaveCount(0)
  await button('线索簿').click()
  await checkRow(panel.locator('.jr-scroll .jr-picks'))
  await button('＋ 新增标记').click()
  await panel.getByLabel('标记内容').fill('在架子背后找到一把铜钥匙')
  await panel.getByRole('button', { name: '保存', exact: true }).click()
  const card = panel.locator('.jr-mark').filter({ hasText: '在架子背后找到一把铜钥匙' })
  await checkClue(card)

  for (const [width, height, scale] of [
    [280, 640, 1],
    [320, 690, 1.25],
    [393, 852, 1],
    [820, 1180, 1],
    [1180, 820, 1.25]
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      (size) => document.documentElement.style.setProperty('--display-scale', String(size)),
      scale
    )
    // Scroll out the development controls to check the actual app viewport with fixed navigation.
    const fits = async () => {
      await page.locator('.app-header').evaluate((el) => window.scrollTo(0, el.offsetTop))
      await expect(nav).toBeVisible()
      await expect(open).toHaveAttribute('aria-current', 'page')
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const pos = (await nav.boundingBox())!
      expect(pos.y + pos.height).toBeLessThanOrEqual(height + 1)
      expect(pos.y).toBeGreaterThan(0)
    }
    await checkRow(panel.locator('.jr-scroll .jr-picks'))
    await checkClue(card)
    await fits()
    await page.screenshot({ path: info.outputPath('clue-' + width + '.png') })
    await switchTab(panel, page, '跑团日历')
    await checkRow(panel.locator('.jr-month'))
    await fits()
    await page.screenshot({ path: info.outputPath('calendar-' + width + '.png') })
    await switchTab(panel, page, '跑团报告')
    await checkRow(panel.locator('.jr-scroll .jr-picks'))
    await button('生成报告').click()
    await expect(panel.locator('.annual-preview')).toBeVisible()
    const title = panel.locator('.annual-preview h3')
    await expect(title).toHaveText('跑团报告 · 2026 年')
    const year = title.locator('span')
    await expect(year).toContainText('2026 年')
    await fits()
    await page.screenshot({ path: info.outputPath('year-' + width + '.png') })
    const headline = await year.evaluate((el) => {
      const heading = getComputedStyle(el.parentElement!)
      const date = getComputedStyle(el)
      return {
        size: date.fontSize,
        weight: date.fontWeight,
        expectedSize: heading.fontSize,
        expectedWeight: heading.fontWeight,
        height: el.getBoundingClientRect().height,
        line: parseFloat(date.lineHeight),
        parts: Array.from(el.getClientRects(), (rect) => [rect.top, rect.bottom, rect.width])
      }
    })
    // A mixed Chinese and Latin font run may occupy several rectangles on one baseline.
    // Measure the union relative to the actual line height, then check every fragment overlaps.
    expect(headline.parts.length).toBeGreaterThan(0)
    const top = Math.max(...headline.parts.map((part) => part[0]!))
    const bottom = Math.min(...headline.parts.map((part) => part[1]!))
    expect(top, JSON.stringify(headline)).toBeLessThan(bottom)
    expect(headline.size).toBe(headline.expectedSize)
    expect(headline.weight).toBe(headline.expectedWeight)
    expect(headline.height, JSON.stringify(headline)).toBeLessThanOrEqual(headline.line + 1)
    await switchTab(panel, page, '线索簿')
  }
  await button('关闭跑团档案').click()
  await expect(button('跑团记录')).toHaveAttribute('aria-current', 'page')
  await button('角色卡').click()
  await open.click()
  await button('测试系统返回键').click()
  await expect(button('角色卡')).toHaveAttribute('aria-current', 'page')
  await open.click()
  await button('数据与设置').click()
  await expect(panel).not.toBeVisible()
  await expect(button('数据与设置')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('普通备份不含书签', { exact: false })).toBeVisible()
  await button('另存跑团档案').click()
  await expect(panel.getByRole('combobox', { name: '档案栏目' })).toContainText('跨端合并')
  await expect(panel.getByRole('combobox', { name: '模组范围' })).toContainText('全部模组')
  await expect(button('导出合并文件')).toBeVisible()
  await button('关闭跑团档案').click()
  await expect(button('数据与设置')).toHaveAttribute('aria-current', 'page')
})

test('角色卡快捷入口直达调查员生涯并返回原来的角色详情，底栏档案不复用旧入口', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept())
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await button('选择并确认保存位置').click()
  await button('角色卡').click()
  await button('新建七版角色').click()
  await page.getByLabel('姓名', { exact: true }).fill('档案测试调查员')
  await button('保存修改').click()
  await page.locator('button.record-card').filter({ hasText: '档案测试调查员' }).click()
  await button('调查员生涯').click()
  const panel = page.getByRole('region', { name: '跑团档案' })
  await expect(panel.getByRole('combobox', { name: '档案栏目' })).toContainText('调查员生涯')
  await expect(panel.getByRole('combobox', { name: '调查员', exact: true })).toContainText('档案测试调查员')
  await expect(button('跑团档案')).toHaveAttribute('aria-current', 'page')
  await expect(button('记录成长')).toBeVisible()
  await button('返回上一页').click()
  await expect(button('角色卡')).toHaveAttribute('aria-current', 'page')
  await expect(button('编辑角色卡')).toBeVisible()
  await button('跑团档案').click()
  await expect(panel.getByRole('combobox', { name: '档案栏目' })).toContainText('前情回顾')
  await expect(button('调查员生涯')).toBeVisible()
})
