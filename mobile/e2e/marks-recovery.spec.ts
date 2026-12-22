import { expect, test, type Page } from '@playwright/test'
import { searchSample } from '../src/dev/sample'
import { acceptAppConfirmations, expandModules } from './helpers'

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}
async function choose(page: Page, name: string, value: unknown) {
  const pick = page.waitForEvent('filechooser')
  await button(page, name).click()
  await (
    await pick
  ).setFiles({
    name: 'public-marks.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(value))
  })
}
async function open(page: Page) {
  page.on('dialog', (d) => d.accept())
  await acceptAppConfirmations(page)
  await page.goto('/')
  await button(page, '选择并确认保存位置').click()
}

test('320 宽备份预览聚焦、循环、Esc 取消和按钮取消都回到入口', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 })
  await open(page)
  await button(page, '数据与设置').click()
  const dialog = page.getByRole('dialog', { name: '确认导入范围' })
  for (const method of ['Escape', 'click']) {
    await choose(page, '选择备份并预览', searchSample())
    await expect(dialog).toBeVisible()
    await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key)
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    }
    if (method === 'Escape') await page.keyboard.press('Escape')
    else await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(button(page, '选择备份并预览')).toBeFocused()
  }
})

test.describe('触屏交互', () => {
  test.use({ hasTouch: true, viewport: { width: 768, height: 1024 } })
  test('长按松手后仍可操作发言菜单，不触发抬手落点的按钮', async ({ page, browserName }) => {
    await open(page)
    await button(page, '载入公开测试数据').click()
    await button(page, '确认覆盖并导入').click()
    await expect(page.getByRole('status')).toContainText('导入完成')
    await page.reload()
    await expandModules(page)
    await page.locator('[data-record-id="demo-long"]').click()
    const search = page.getByRole('searchbox', { name: '搜索整场正文' })
    await search.fill('第240处位置')
    await search.press('Enter')
    const row = page.locator('[data-message-id="demo-message-239"]')
    await expect(row).toBeInViewport()
    const point = await row.evaluate((el) => {
      const box = el.getBoundingClientRect()
      window.scrollBy(0, box.y + box.height / 2 - 741)
      const placed = el.getBoundingClientRect()
      return { x: Math.round(placed.x + placed.width / 2), y: Math.round(placed.y + placed.height / 2) }
    })
    await expect
      .poll(() => row.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), point))
      .toBe(true)
    const client = browserName === 'chromium' ? await page.context().newCDPSession(page) : undefined
    const touch = { clientX: point.x, clientY: point.y, pointerType: 'touch', isPrimary: true, pointerId: 18 }
    if (client) await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    else await row.dispatchEvent('pointerdown', touch)
    await page.waitForTimeout(670)
    const menu = page.getByRole('dialog', { name: '发言操作' })
    await expect(menu).toBeVisible()
    if (client) await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    else {
      await row.dispatchEvent('pointerup', touch)
      await page.locator('.rc-shade').dispatchEvent('mousedown', { ...touch, detail: 1 })
    }
    await page.waitForTimeout(160)
    await expect(menu).toBeVisible()
    await button(page, '添加书签').tap()
    await expect(row).toHaveAttribute('data-marker', '书签')
  })
})

test('空库首次合并、插行、再次打开和删句后手动重连', async ({ page }) => {
  await open(page)
  const data = searchSample()
  const record = data.records.find((r) => r.id === 'demo-manual')!
  const quote = '暗号蓝信封'
  record.manualContent = ['上文', quote, '下文'].join('\n')
  const pack = {
    format: 'coc-journal-1',
    exportedAt: data.exportedAt,
    modules: data.modules.filter((m) => m.id === record.moduleId),
    records: [record],
    characters: [],
    life: [],
    marks: [
      {
        id: 'old',
        moduleId: record.moduleId,
        recordId: record.id,
        messageId: 'manual-1',
        kind: '批注',
        quote,
        text: '保留这一项私人备注',
        createdAt: data.exportedAt,
        updatedAt: data.exportedAt
      }
    ]
  }
  await button(page, '跑团档案').click()
  await button(page, '跨端合并').click()
  await choose(page, '选择合并文件', pack)
  await button(page, '确认合并').click()
  await expect(page.locator('.jr-feedback')).toContainText('已合并 2 项')
  async function edit(lines: string[]) {
    await page.reload()
    await expandModules(page)
    await page.locator('[data-record-id="demo-manual"]').click()
    await button(page, '编辑场次').click()
    await page.getByRole('textbox', { name: '手动正文', exact: true }).fill(lines.join('\n'))
    await button(page, '保存修改').click()
    await expect(button(page, '保存修改')).toHaveCount(0)
    await page.reload()
    await button(page, '跑团档案').click()
    await button(page, '线索簿').click()
    await expect(page.locator('.jr-mark')).toContainText('保留这一项私人备注')
    await expect(page.locator('.jr-mark blockquote')).toHaveText(quote)
  }
  await edit(['上文', '影子移动', '', quote, '下文'])
  await button(page, '查看原文').click()
  await expect(page.locator('.search-target')).toContainText(quote)
  await expect(page.locator('.search-target')).toHaveAttribute('data-message-id', 'manual-3')
  await expect(page.locator('[data-message-id="manual-1"]')).not.toHaveAttribute('data-marker', '书签')
  await edit(['上文', '影子移动', '下文'])
  await expect(page.locator('.jr-mark')).toContainText('原句待定位')
  await button(page, '手动重连').click()
  const next = page.locator('[data-message-id="manual-2"]')
  await next.click({ button: 'right' })
  await page.locator('.rc-sheet summary').filter({ hasText: '手动重连' }).click()
  await button(page, '重连到此句').click()
  await button(page, '确认重连到此句').click()
  await expect(next).toHaveAttribute('data-marker', '书签')
  await page.reload()
  await button(page, '跑团档案').click()
  await button(page, '线索簿').click()
  await expect(page.locator('.jr-mark blockquote')).toHaveText(quote)
  await button(page, '查看原文').click()
  await expect(page.locator('.search-target')).toContainText('下文')
})

function travel(local: boolean, withMark: boolean) {
  const data = searchSample()
  const record = data.records.find((r) => r.id === 'demo-manual')!
  const quote = '中行｜星标★、引号“”'
  const lines = ['首行', '上文', quote, '下文', '尾行']
  if (local) lines.unshift('新增首行', '新增第二行')
  record.manualContent = lines.join('\n')
  return {
    format: 'coc-journal-1',
    exportedAt: data.exportedAt,
    modules: data.modules.filter((m) => m.id === record.moduleId),
    records: [record],
    characters: [],
    life: [],
    marks: withMark
      ? [
          {
            id: 'legacy',
            moduleId: record.moduleId,
            recordId: record.id,
            messageId: 'manual-2',
            kind: '书签',
            quote,
            text: '手动内容迁移',
            createdAt: data.exportedAt,
            updatedAt: data.exportedAt
          }
        ]
      : []
  }
}
for (const incoming of [false, true]) {
  test(
    '跨端合并后复核书签，重复导入不覆盖备注 · ' + (incoming ? '采用文件' : '保留本机'),
    async ({ page }) => {
      await open(page)
      await button(page, '跑团档案').click()
      await button(page, '跨端合并').click()
      await choose(page, '选择合并文件', travel(true, false))
      await button(page, '确认合并').click()
      await expect(page.locator('.jr-feedback')).toContainText('已合并 2 项')
      const pack = travel(false, true)
      await choose(page, '选择合并文件', pack)
      const checkbox = page.locator('.jr-panel .check-line input').last()
      await expect(checkbox).not.toBeChecked()
      if (incoming) await checkbox.check()
      await button(page, '确认合并').click()
      await expect(page.locator('.jr-feedback')).toContainText('新增 1 条标记')
      pack.marks[0]!.text = '同编号不得覆盖'
      await choose(page, '选择合并文件', pack)
      await button(page, '确认合并').click()
      await expect(page.locator('.jr-feedback')).toContainText('新增 0 条标记')
      await page.reload()
      await button(page, '跑团档案').click()
      await button(page, '线索簿').click()
      await expect(page.locator('.jr-mark')).toHaveCount(1)
      await expect(page.locator('.jr-mark')).toContainText('手动内容迁移')
      await button(page, '查看原文').click()
      await expect(page.locator('.search-target')).toHaveAttribute(
        'data-message-id',
        incoming ? 'manual-2' : 'manual-4'
      )
      await expect(page.locator('.search-target')).toContainText('中行｜星标★、引号“”')
    }
  )
}

test('主库成功后标记事务中断，重启后仅补写私人标记', async ({ page }) => {
  await open(page)
  await button(page, '跑团档案').click()
  await button(page, '跨端合并').click()
  await choose(page, '选择合并文件', travel(false, true))
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const request = original.apply(this, args)
      if (this.name === 'marks') this.transaction.abort()
      return request
    }
  })
  await button(page, '确认合并').click()
  await expect(page.locator('.jr-feedback')).toContainText('检查空间后重试')
  await page.reload()
  await button(page, '跑团档案').click()
  await button(page, '跨端合并').click()
  await button(page, '重试写入').click()
  await expect(page.locator('.jr-feedback')).toContainText('已补写标记')
  await expect(button(page, '重试写入')).toHaveCount(0)
  await page.reload()
  await button(page, '跑团档案').click()
  await button(page, '线索簿').click()
  await expect(page.locator('.jr-mark')).toHaveCount(1)
  await button(page, '查看原文').click()
  await expect(page.locator('.search-target')).toContainText('中行｜星标★、引号“”')
})

test('被阅读过滤隐藏的指令书签只定位原句并提示临时展开', async ({ page }) => {
  await open(page)
  await button(page, '载入公开测试数据').click()
  await button(page, '确认覆盖并导入').click()
  await expect(page.getByRole('status')).toContainText('导入完成')
  await page.reload()
  await expandModules(page)
  await page.locator('[data-record-id="demo-long"]').click()
  await button(page, '排版与阅读').click()
  await button(page, '原始记录').click()
  await button(page, '完成').click()
  const row = page.locator('[data-message-id="demo-message-20"]')
  await row.click({ button: 'right' })
  await button(page, '添加书签').click()
  await expect(row).toHaveAttribute('data-marker', '书签')
  await button(page, '排版与阅读').click()
  await page.getByText('自定义过滤', { exact: true }).click()
  await page.getByLabel('隐藏骰指令').check()
  await button(page, '完成').click()
  await expect(row).toHaveCount(0)
  await button(page, '本场标记 1').click()
  await page.locator('.rc-item button').filter({ hasText: '骰子专用词' }).click()
  await expect(page.locator('.search-target')).toHaveAttribute('data-message-id', 'demo-message-20')
  await expect(page.locator('.rc-warning')).toContainText('已临时展开')
})
