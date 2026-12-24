import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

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

test('主导航直接进入档案，栏目切换和调查员生涯返回保留原入口，对齐操作控件', async () => {
  const info = test.info()
  const root = path.resolve(import.meta.dirname, '../..')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'work', 'journal-nav-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      '--user-data-dir=' + dir,
      ...(process.env.COC_E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
    ],
    cwd: root,
    env: { ...process.env, TEMP: dir, TMP: dir, PORTABLE_EXECUTABLE_DIR: dir }
  })
  try {
    const page = await mainWindow(app)
    await page.evaluate(
      async (directory) => {
        await window.coc.settings.update({ archiveDirectory: directory, autoBackup: { enabled: false } })
        const mod = await window.coc.modules.create({ name: '测试案卷', playStatus: 'running' })
        await window.coc.records.create({
          moduleId: mod.id,
          manualContent: '城门开启。',
          playDate: '2026-05-03'
        })
        await window.coc.characters.create({ name: '测试调查员', edition: 7 })
      },
      path.join(dir, 'archive')
    )
    await page.reload()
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

    await expect(nav.locator('button.nav-item')).toHaveText([
      '跑团记录汇总',
      '调查员角色卡',
      '跑团档案',
      '资料汇总',
      '跑团闲记',
      '数据与设置'
    ])
    await page.screenshot({ path: info.outputPath('journal-clue.png') })
    await switchTab(panel, page, '跑团日历')
    await checkRow(panel.locator('.jr-month'))
    await page.screenshot({ path: info.outputPath('journal-calendar.png') })
    await switchTab(panel, page, '跑团报告')
    await checkRow(panel.locator('.jr-scroll .jr-picks'))
    await page.screenshot({ path: info.outputPath('journal-year.png') })
    await button('关闭跑团档案').click()
    await expect(button('跑团记录汇总')).toHaveAttribute('aria-current', 'page')
    await button('调查员角色卡').click()
    await button('编辑角色卡 测试调查员').click()
    const editor = page.getByRole('dialog', { name: '调查员角色卡', exact: true })
    const occupation = editor.getByLabel('职业', { exact: true })
    const stored = await page.evaluate(async () => (await window.coc.app.snapshot()).characters)
    await occupation.fill('暂存的职业')
    for (const back of ['关闭跑团档案', 'Escape']) {
      await editor.getByRole('button', { name: '调查员生涯', exact: true }).click()
      await expect(editor).toBeHidden()
      await expect(open).toHaveAttribute('aria-current', 'page')
      await expect(panel.getByRole('combobox', { name: '调查员', exact: true })).toContainText('测试调查员')
      if (back === 'Escape') await page.keyboard.press(back)
      else await button(back).click()
      await expect(panel).toHaveCount(0)
      await expect(button('调查员角色卡')).toHaveAttribute('aria-current', 'page')
      await expect(editor).toBeVisible()
      await expect(occupation).toHaveValue('暂存的职业')
      expect(await page.evaluate(async () => (await window.coc.app.snapshot()).characters)).toEqual(stored)
    }
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await expect(editor).toHaveCount(0)
    expect(await page.evaluate(async () => (await window.coc.app.snapshot()).characters)).toEqual(stored)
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
  } finally {
    await app.close()
  }
})
