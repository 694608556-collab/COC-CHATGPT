import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page
} from '@playwright/test'

import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
function temporaryData() {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'pc-120c-'))
  fs.mkdirSync(path.join(directory, 'archive'))
  return directory
}

// 每次独立启动真实 Electron，只有同一用例的重启才复用其临时数据目录。
async function withDesktop(directory: string, run: (page: Page, app: ElectronApplication) => Promise<void>) {
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      '--user-data-dir=' + directory,
      ...(process.env.COC_E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
    ],
    cwd: root,
    env: {
      ...process.env,
      COC_E2E_BACKGROUND: '1',
      PORTABLE_EXECUTABLE_DIR: directory,
      TEMP: directory,
      TMP: directory
    }
  })
  try {
    const page = await mainWindow(app)
    await run(page, app)
  } finally {
    await app.close()
  }
}

const records = [
  [
    '林岚 2026-02-02 19:00:00',
    '今天我们出发。（暂停）[CQ:at,qq=123456] A2',
    'KP 2026-02-02 19:00:00',
    '灯光明亮。（场外）',
    '林岚 2026-02-02 19:00:01',
    '.ra 聆听',
    '钟声 2026-02-02 19:00:02',
    '<林岚>的聆听检定 D100=42/60【成功】',
    '林岚 2026-02-02 19:00:03',
    '.r1d2',
    '钟声 2026-02-02 19:00:04',
    '星辰落下，<林岚>1d2=1年',
    '宋迟 2026-02-02 19:00:05',
    '.r3d6*5',
    '星轮 2026-02-02 19:00:06',
    '用公式 M=(1/2)(t/T)，需要<宋迟>3d6*5=10[3d6=2+4+4]*5=50年',
    '宋迟 2026-02-02 19:00:07',
    '.ra 侦查',
    '星轮 2026-02-02 19:00:08',
    '<宋迟>的侦查检定 D100=97/99 成功',
    '宋迟 2026-02-02 19:00:09',
    '.rh',
    '星轮 2026-02-02 19:00:10',
    '来自群 测试小组（123456789） D100=2/40'
  ],
  ['夏舟 2026-02-03 20:00:13', '.ra 医学', '星轮 2026-02-03 20:00:14', '<夏舟> D100=76/50 失败'],
  ['林岚 2026-02-04 21:00:00', '.ra 力量', '银盘 2026-02-04 21:00:01', '<林岚>力量 D100=4/40 普通成功'],
  [
    '林岚 2025-02-01 19:00:00',
    '.ra 聆听',
    '钟声 2025-02-01 19:00:01',
    '<林岚> D100=11/70',
    '顾朝 2025-02-01 19:01:00',
    '.ra 侦查',
    '银盘 2025-02-01 19:01:01',
    '<顾朝> D100=99/70'
  ]
].map((lines) => lines.join('\n'))

async function openReport(page: Page) {
  await button(page, '跑团档案').click()
  const panel = page.getByRole('region', { name: '跑团档案' })
  const picker = panel.getByRole('combobox', { name: '档案栏目' })
  if (await picker.isVisible()) {
    await picker.click()
    await page.getByRole('option', { name: '跑团报告', exact: true }).click()
  } else await button(panel, '跑团报告').click()
  await expect(button(panel, '全桌统计')).toHaveAttribute('aria-pressed', 'true')
  return panel
}
async function checkPreviewNames(report: Locator) {
  const names = report.locator('.annual-row .annual-name, .annual-word-row .annual-name')
  await expect(names).toHaveCount(4)
  const metrics = await names.evaluateAll((rows) => {
    function textCenter(node: Node) {
      const range = document.createRange()
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      return rect.top + rect.height / 2
    }
    return rows.map((row) => {
      const module = getComputedStyle(row)
      const center = textCenter(row.firstChild!)
      return {
        size: module.fontSize,
        color: module.color,
        roles: Array.from(row.querySelectorAll('small > span'), (pc) => ({
          size: getComputedStyle(pc).fontSize,
          color: getComputedStyle(pc).color,
          offset: Math.abs(textCenter(pc) - center)
        }))
      }
    })
  })
  const normalSize = await report.evaluate((el) => getComputedStyle(el).fontSize)
  expect(metrics.map((row) => row.roles.length)).toEqual([2, 1, 2, 1])
  for (const row of metrics) {
    expect(row.size).toBe(normalSize)
    for (const role of row.roles) {
      expect(role.size).toBe(row.size)
      expect(role.color).not.toBe(row.color)
      expect(role.offset).toBeLessThanOrEqual(1)
    }
  }
}

async function checkPreviewDesign(report: Locator, sessions: number) {
  await expect(report.locator('.annual-peak .annual-stat-value')).toHaveText(
    '2026年2月 · ' + sessions + ' 场'
  )
  const block = report.locator('.annual-grades')
  await expect(block).not.toContainText('·')
  const divider = block.locator('canvas')
  await expect(divider).toHaveAttribute('aria-hidden', 'true')
  await expect(divider).toHaveCSS('pointer-events', 'none')
  // Wait for the observer to paint, including a fresh report after changing roles.
  await expect
    .poll(() =>
      divider.evaluate((el) => {
        const node = el as HTMLCanvasElement
        const pixel = node
          .getContext('2d')!
          .getImageData(Math.floor(node.width / 2), Math.floor(node.height / 2), 1, 1)
        return Math.abs(pixel.data[3]! - 255 * 0.65)
      })
    )
    .toBeLessThan(2)
  await expect(block).toHaveCSS('gap', '8px')
  await expect(block.locator('.annual-pair').first()).toHaveCSS('column-gap', '8px')
  // The center is painted, but all pixels outside the star must stay transparent.
  const isolatedStar = await divider.evaluate((el) => {
    const canvas = el as HTMLCanvasElement
    const { width, height } = canvas
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height)
    const halfW = Math.ceil((6 * width) / canvas.clientWidth) + 1
    const halfH = Math.ceil((8 * height) / canvas.clientHeight) + 1
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.abs(x - width / 2) <= halfW && Math.abs(y - height / 2) <= halfH) continue
        if (data[4 * (y * width + x) + 3]) return false
      }
    }
    return true
  })
  expect(isolatedStar).toBe(true)
  const style = await report.evaluate((el) => {
    const get = (selector: string) => getComputedStyle(el.querySelector(selector)!)
    const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
    const divider = rect('.annual-divider')
    const first = rect('.annual-normal .annual-grade:first-child')
    const second = rect('.annual-normal .annual-grade:last-child')
    const third = rect('.annual-score .annual-grade:first-child')
    const numbers = el.querySelectorAll(
      '.annual-name, .annual-name small, .annual-sessions, .annual-grade b, .annual-grade data, ' +
        '.annual-grade span, .annual-word-value, .annual-peak b, .annual-peak .annual-stat-value'
    )
    return {
      dark: document.documentElement.dataset.theme === 'dark',
      fills: Array.from(
        el.querySelectorAll('.annual-grade'),
        (card) => getComputedStyle(card).backgroundColor
      ),
      dx: Math.abs(first.right + second.left - divider.left - divider.right) / 2,
      dy: Math.abs(first.bottom + third.top - divider.top - divider.bottom) / 2,
      fits: el.scrollWidth <= el.clientWidth + 1,
      sizes: Array.from(numbers).every((n) => getComputedStyle(n).fontSize === getComputedStyle(el).fontSize),
      heading:
        get('.annual-words h4').fontSize === get('.annual-count').fontSize &&
        get('.annual-words h4').fontWeight === get('.annual-count').fontWeight,
      peak:
        get('.annual-peak b').fontWeight === get('.annual-word-total b').fontWeight &&
        get('.annual-peak .annual-stat-value').fontWeight ===
          get('.annual-word-total .annual-word-value').fontWeight
    }
  })
  expect(style.fills).toEqual([
    ...(style.dark ? ['rgb(56, 44, 83)', 'rgb(34, 57, 76)'] : ['rgb(239, 232, 255)', 'rgb(226, 236, 246)']),
    'rgb(226, 246, 236)',
    'rgb(255, 235, 240)'
  ])
  expect(style.dx).toBeLessThan(1)
  expect(style.dy).toBeLessThan(1)
  expect(style).toMatchObject({ fits: true, sizes: true, heading: true, peak: true })
}

async function exercise(page: Page) {
  const panel = await openReport(page)
  const report = panel.locator('.annual-preview')
  const generate = button(panel, '生成报告')
  await generate.click()
  await expect(report.locator('h3')).toHaveText('跑团报告 · 2026 年')
  await expect(report.locator('.annual-count')).toHaveText('全桌共 3 场 · 6 次明骰')
  await expect(report.locator('.annual-detail')).toHaveText('D100 明骰 4 次，占比按 4 次可判定结果计算')
  await expect(report.locator('.annual-grade b')).toHaveText([
    '成功 1 次',
    '失败 1 次',
    '大成功 1 次',
    '大失败 1 次'
  ])
  await expect(report.locator('.annual-grade span')).toHaveText(Array(4).fill('25.0%'))
  await expect(report).toContainText('发言最多的人员')
  const speaker = report.locator('p').filter({ hasText: '发言最多的人员' })
  for (const part of ['b', '.annual-stat-value']) {
    const month = report.locator('.annual-peak').locator(part)
    const expected = await month.evaluate((el) => {
      const { fontSize, fontWeight, color } = getComputedStyle(el)
      return { fontSize, fontWeight, color }
    })
    await expect(speaker.locator(part)).toHaveCSS('font-size', expected.fontSize)
    await expect(speaker.locator(part)).toHaveCSS('font-weight', expected.fontWeight)
    await expect(speaker.locator(part)).toHaveCSS('color', expected.color)
  }
  await expect(report.locator('.annual-row .annual-sessions')).toHaveText(['2 场', '1 场'])
  await expect(report.locator('.annual-word-value')).toHaveText(['12 字', '0 字', '12 字'])
  await expect(report.locator('.annual-word-total')).toContainText('全桌合计')
  await expect(report.locator('.annual-words h4')).toHaveText('场内发言统计')
  await checkPreviewDesign(report, 3)
  await button(panel, '个人统计').click()
  await expect(report).toHaveCount(0)
  const groups = panel.locator('.annual-pcs')
  await expect(groups).toHaveCount(2)
  await expect(generate).toBeDisabled()
  const first = groups.filter({ hasText: '雾港' })
  const second = groups.filter({ hasText: '星夜' })
  await expect(first.getByRole('checkbox')).toHaveCount(3)
  await expect(second.getByRole('checkbox')).toHaveCount(1)
  const name = (inGroup: Locator, pc: string) => inGroup.getByRole('checkbox', { name: pc, exact: true })
  await name(first, '林岚').check()
  await name(first, '宋迟').check()
  await expect(name(first, '夏舟')).not.toBeChecked()
  await expect(name(second, '林岚')).not.toBeChecked()
  const centers = await groups.locator('label').evaluateAll((nodes) =>
    nodes.map((node) => {
      const center = (tag: string) => {
        const r = node.querySelector(tag)!.getBoundingClientRect()
        return r.top + r.height / 2
      }
      return Math.abs(center('input') - center('span'))
    })
  )
  expect(Math.max(...centers)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('roles.png'), animations: 'disabled' })
  await generate.click()
  await expect(report.locator('h3')).toHaveText('我的跑团报告 · 2026 年')
  await expect(report.locator('.annual-count')).toHaveText('个人共 1 场 · 4 次明骰')
  await expect(report.locator('.annual-row .annual-sessions')).toHaveText(['个人 1 场 / 全桌 2 场'])
  await expect(report.locator('.annual-word-value')).toHaveText(['8 字', '8 字'])
  await expect(report.locator('.annual-word-total')).toContainText('个人合计')
  await expect(report.locator('.annual-grade b')).toHaveText([
    '成功 1 次',
    '失败 0 次',
    '大成功 0 次',
    '大失败 1 次'
  ])
  await expect(report.locator('.annual-grade span')).toHaveText(['50.0%', '0.0%', '0.0%', '50.0%'])
  await expect(report).not.toContainText('发言最多')
  await expect(report).not.toContainText('星夜')
  await name(second, '林岚').check()
  await expect(report).toHaveCount(0)
  await generate.click()
  await expect(report.locator('.annual-count')).toHaveText('个人共 2 场 · 5 次明骰')
  await expect(report.locator('.annual-detail')).toContainText('按 3 次可判定结果')
  await expect(report.locator('.annual-row')).toHaveCount(2)
  await expect(report.locator('.annual-row .annual-sessions')).toHaveText([
    '个人 1 场 / 全桌 2 场',
    '个人 1 场 / 全桌 1 场'
  ])
  await expect(report.locator('.annual-word-value')).toHaveText(['8 字', '0 字', '8 字'])
  await expect(report.locator('.annual-word-row').first()).toContainText('林岚、宋迟')
  const words = report.locator('.annual-words')
  await expect(words).toHaveAccessibleName('场内发言统计')
  await expect(words.getByRole('heading')).toHaveText('场内发言统计')
  const geometry = await words.evaluate((node) => ({
    fits: node.scrollWidth <= node.clientWidth + 1,
    ordered:
      node.previousElementSibling?.classList.contains('annual-grades') &&
      node.previousElementSibling.lastElementChild?.classList.contains('annual-score') &&
      node.nextElementSibling?.textContent?.includes('最活跃月份')
  }))
  expect(geometry).toEqual({ fits: true, ordered: true })
  await checkPreviewDesign(report, 2)
  await checkPreviewNames(report)
  await report
    .locator('.annual-row')
    .first()
    .screenshot({
      path: test.info().outputPath('attendance.png'),
      animations: 'disabled'
    })
  await words.scrollIntoViewIfNeeded()
  await words.screenshot({ path: test.info().outputPath('words.png'), animations: 'disabled' })
  await expect(report).not.toContainText('发言最多')
  await expect(report).not.toContainText('123456789')
  await expect(report).not.toContainText('夏舟')
  await button(report, '保存报告长图').scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('preview.png'), animations: 'disabled' })
  return button(report, '保存报告长图')
}
async function remembered(page: Page) {
  await page.reload()
  const panel = await openReport(page)
  await button(panel, '个人统计').click()
  await expect(panel.locator('.annual-pcs input:checked')).toHaveCount(3)
  await expect(panel.getByRole('checkbox', { name: '夏舟', exact: true })).not.toBeChecked()
  await button(panel, '生成报告').click()
  await expect(panel.locator('.annual-count')).toHaveText('个人共 2 场 · 5 次明骰')
  await expect(panel.locator('.annual-word-value')).toHaveText(['8 字', '0 字', '8 字'])
  await button(panel, '全桌统计').click()
  await expect(panel.locator('.annual-preview')).toHaveCount(0)
  await button(panel, '生成报告').click()
  await expect(panel.locator('.annual-count')).toHaveText('全桌共 3 场 · 6 次明骰')
  const actor = (pc: string) =>
    panel.locator('.annual-pcs').filter({ hasText: '雾港' }).getByRole('checkbox', { name: pc, exact: true })
  async function switchYear(year: string) {
    await panel.getByRole('combobox', { name: '年份', exact: true }).click()
    await page.getByRole('option', { name: year, exact: true }).click()
    await expect(panel.locator('.annual-preview')).toHaveCount(0)
    await expect(actor(year === '2025' ? '顾朝' : '宋迟')).toBeVisible()
  }
  await button(panel, '个人统计').click()
  await switchYear('2025')
  await expect(actor('林岚')).toBeChecked()
  await actor('顾朝').check()
  await button(panel, '生成报告').click()
  await expect(panel.locator('.annual-count')).toHaveText('个人共 1 场 · 2 次 D100 明骰')
  const savedSizes = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith('coc-report-pcs-v1/'))
        .map((k) => (JSON.parse(localStorage.getItem(k)!) as string[]).length)
        .sort()
    )
  expect(await savedSizes()).toEqual([1, 3])
  // The first year only knows some PCs. Saving there must retain a previous year's extra PC.
  await page.reload()
  await openReport(page)
  expect(await savedSizes()).toEqual([1, 3])
  await button(panel, '个人统计').click()
  await expect(actor('林岚')).toBeChecked()
  await expect(actor('宋迟')).toBeChecked()
  await expect(actor('顾朝')).toHaveCount(0)
  await button(panel, '生成报告').click()
  await expect(panel.locator('.annual-count')).toHaveText('个人共 2 场 · 5 次明骰')
  await expect(panel.locator('.annual-word-value')).toHaveText(['8 字', '0 字', '8 字'])
  expect(await savedSizes()).toEqual([1, 3])
  await switchYear('2025')
  await expect(actor('顾朝')).toBeChecked()
  await expect(actor('林岚')).toBeChecked()
  // An explicit, unsaved deselection takes precedence over a saved preference.
  await actor('顾朝').uncheck()
  await switchYear('2026')
  await expect(actor('宋迟')).toBeChecked()
  await switchYear('2025')
  await expect(actor('顾朝')).not.toBeChecked()
  await button(panel, '生成报告').click()
  await expect(panel.locator('.annual-count')).toHaveText('个人共 1 场 · 1 次 D100 明骰')
}
function checkPNG(name: string, bytes: Buffer) {
  expect(name).toMatch(/^\d{8}-COC-我的跑团报告 · 2026 年-个人\.png$/u)
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(bytes.readUInt32BE(16)).toBe(2160)
  expect(bytes.readUInt32BE(20) % 2).toBe(0)
  expect(bytes.toString('latin1', 41, 41 + bytes.readUInt32BE(33))).toContain(
    '4 Point Stars by Steve Schoger'
  )
}

test('全桌和个人报告共用真人明骰规则，同一模组多角色不重复计场，重开记住按模组区分的选择', async () => {
  test.setTimeout(65000)
  const dir = temporaryData()
  await withDesktop(dir, async (page) => {
    await page.evaluate(
      async ({ archiveDirectory, records }) => {
        await window.coc.settings.update({ archiveDirectory })
        const a = await window.coc.modules.create({ name: '雾港', playStatus: 'running' })
        const b = await window.coc.modules.create({ name: '星夜', playStatus: 'finished' })
        for (const [i, manualContent] of records.entries())
          await window.coc.records.create({
            moduleId: i === 2 ? b.id : a.id,
            playDate: i === 3 ? '2025-02-01' : '2026-02-0' + (i + 2),
            manualContent,
            manualFormat: 'qq'
          })
      },
      { archiveDirectory: path.join(dir, 'archive'), records }
    )
    await page.reload()
    const save = await exercise(page)
    await save.click()
    await expect(page.locator('.notice.card-share-notice')).toContainText('查看文件')
    const png = fs.readdirSync(path.join(dir, 'archive')).filter((f) => f.endsWith('.png'))
    expect(png).toHaveLength(1)
    const bytes = fs.readFileSync(path.join(dir, 'archive', png[0]!))
    checkPNG(png[0]!, bytes)
    fs.writeFileSync(test.info().outputPath('personal.png'), bytes)
    await remembered(page)
  })
})
