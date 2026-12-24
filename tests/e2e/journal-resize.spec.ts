import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

test('跑团档案在同一窗口缩放时，月份栏随左列伸缩，年度报告与预览铺满正文', () => resizeJournal(false))
test('特大字号和深色模式下缩放档案仍能切换月份、阅读年度报告', () => resizeJournal(true))

async function resizeJournal(large: boolean) {
  test.setTimeout(90_000)
  const root = path.resolve(import.meta.dirname, '../..')
  const home = test.info().outputPath('portable')
  fs.mkdirSync(home, { recursive: true })
  const exe = process.env.COC_E2E_EXECUTABLE
  const app = await electron.launch({
    executablePath: exe || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(exe ? [] : ['.']), '--user-data-dir=' + home],
    cwd: root,
    env: { ...process.env, COC_E2E_BACKGROUND: '1', PORTABLE_EXECUTABLE_DIR: home, TEMP: home, TMP: home }
  })
  try {
    const page = await mainWindow(app)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const panel = page.getByRole('region', { name: '跑团档案' })
    const tab = panel.getByRole('combobox', { name: '档案栏目' })
    const open = async (name: string) => {
      await tab.click()
      await page.getByRole('option', { name, exact: true }).click()
      await expect(tab).toContainText(name)
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('跑团档案').waitFor()
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    await expect(page.getByText('V' + version, { exact: true })).toBeVisible()
    await page.evaluate(async () => {
      const group = await window.coc.modules.create({ name: '潮汐来信', playStatus: 'running' })
      for (const playDate of ['2026-11-08', '2026-12-16']) {
        await window.coc.records.create({
          moduleId: group.id,
          playDate,
          manualContent: '调查员 ' + playDate + ' 19:10:00\n沿着栈桥走向灯塔。'
        })
      }
    })
    await page.reload()
    if (large) {
      await button('数据与设置').click()
      await button('深色').click()
      await button('特大').click()
      await expect(button('特大')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    }
    await button('跑团档案').click()
    const metrics = []
    for (const section of ['跑团日历', '跑团报告']) {
      await open(section)
      if (section === '跑团报告') {
        await button('生成报告').click()
        await expect(panel.locator('.annual-preview')).toBeVisible()
      } else {
        await panel.getByRole('combobox', { name: '有记录的月份' }).click()
        await page.getByRole('option', { name: '2026-11', exact: true }).click()
        await expect(button('2026-11-08')).toBeEnabled()
      }
      const widths = []
      for (const [width, height] of [
        [960, 650],
        [1440, 850],
        [1920, 1000],
        [1080, 720]
      ] as const) {
        const actual = await app.evaluate(
          ({ BrowserWindow }, [w, h]) => {
            const win = BrowserWindow.getAllWindows().find((item) =>
              item.webContents.getURL().includes('/renderer/index.html')
            )!
            if (win.isVisible()) throw new Error('测试窗口应在后台运行')
            win.setContentSize(w!, h!)
            return win.getContentSize()
          },
          [width, height]
        )
        await page.waitForFunction((w) => Math.abs(innerWidth - w) <= 1, actual[0]!)
        const box = await panel.evaluate(async (el, calendar) => {
          await document.fonts.ready
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
          const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
          const body = el.querySelector('.jr-scroll')!
          const header = rect('.jr-head .dropdown-field')
          const content = rect('.jr-scroll > fieldset')
          const controls = rect(calendar ? '.jr-month' : '.annual-mode')
          const row = rect(calendar ? '.jr-month' : '.annual-page .jr-picks')
          const card = rect(calendar ? '.jr-days' : '.annual-preview')
          const actions = Array.from(
            el.querySelectorAll(calendar ? '.jr-month button' : '.annual-page .jr-picks button'),
            (button) => button.getBoundingClientRect()
          )
          // 月份箭头的可见边框在点击区内侧，分别量取两个外缘。
          const arrowEdges = Array.from(el.querySelectorAll('.jr-month > button'), (button, i) => {
            const frame = getComputedStyle(button, '::before')
            const box = button.getBoundingClientRect()
            return i === 0
              ? box.left + parseFloat(frame.left) - header.left
              : box.right - parseFloat(frame.right) - header.right
          })
          return {
            arrowEdges,
            viewport: innerWidth,
            headerLeft: header.left,
            headerWidth: header.width,
            bodyWidth: content.width,
            start: controls.left,
            rowLeft: row.left,
            rowWidth: row.width,
            cardLeft: card.left,
            cardWidth: card.width,
            overflow: body.scrollWidth - body.clientWidth,
            heightDelta:
              Math.max(...actions.map((x) => x.bottom)) - Math.min(...actions.map((x) => x.bottom)),
            labelFits: Array.from(
              el.querySelectorAll('.jr-scroll .dropdown-trigger > span:first-child')
            ).every((text) => text.scrollWidth <= text.clientWidth + 1)
          }
        }, section === '跑团日历')
        const context = section + ' · ' + box.viewport
        metrics.push({ section, ...box })
        widths.push(box.rowWidth)
        for (const left of [box.start, box.rowLeft, box.cardLeft])
          expect.soft(Math.abs(left - box.headerLeft), context + ' 左边缘').toBeLessThanOrEqual(1)
        expect.soft(Math.abs(box.cardWidth - box.bodyWidth), context + ' 内容宽度').toBeLessThanOrEqual(1)
        expect.soft(box.overflow, context + ' 横向溢出').toBeLessThanOrEqual(1)
        expect.soft(box.heightDelta, context + ' 控件底边').toBeLessThanOrEqual(1)
        expect.soft(box.labelFits, context + ' 选中值').toBe(true)
        if (section === '跑团日历') {
          expect
            .soft(Math.abs(box.rowWidth - box.headerWidth), context + ' 月份栏对齐左列')
            .toBeLessThanOrEqual(1)
          expect(box.arrowEdges).toHaveLength(2)
          for (const delta of box.arrowEdges)
            expect.soft(Math.abs(delta), context + ' 箭头边框对齐栏目').toBeLessThanOrEqual(1)
          await expect(button('2026-11-08')).toBeEnabled()
        } else {
          expect
            .soft(Math.abs(box.rowWidth - box.bodyWidth), context + ' 年份和生成按钮')
            .toBeLessThanOrEqual(1)
          await expect(panel.locator('.annual-count')).toContainText('2 场')
        }
        await page.screenshot({
          path: test.info().outputPath((section === '跑团日历' ? 'calendar-' : 'annual-') + width + '.png')
        })
      }
      expect.soft(widths[2]!).toBeGreaterThan(widths[0]!)
      expect.soft(widths[3]!).toBeLessThan(widths[2]!)
      if (section === '跑团日历') {
        await button('下个月').click()
        await expect(button('2026-12-16')).toBeEnabled()
        await button('上个月').click()
        await expect(button('2026-11-08')).toBeEnabled()
      }
    }
    fs.writeFileSync(test.info().outputPath('resize.json'), JSON.stringify(metrics, null, 2))
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
}
