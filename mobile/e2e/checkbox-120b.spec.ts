import { test, expect, type Locator, type TestInfo } from '@playwright/test'
import { acceptAppConfirmations, expandModules } from './helpers'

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
for (const large of [false, true]) {
  test('新增场次联网获取的复选框与文案同排，点按文字有效 · ' + (large ? '暗色特大' : '标准'), async ({page}, info) => {
    page.on('dialog', dialog => dialog.accept())
    await acceptAppConfirmations(page)
    await page.goto('/')
    await page.getByRole('button', { name: '选择并确认保存位置' }).click()
    await page.getByRole('button', { name: '载入公开测试数据' }).click()
    await page.getByRole('button', { name: '确认覆盖并导入' }).click()
    await expect(page.getByRole('status')).toContainText('导入完成')
    await page.reload()
    if (large) {
      const nav = page.getByRole('navigation', { name: '主导航' })
      await nav.getByRole('button', { name: '数据与设置', exact: true }).click()
      await page.getByRole('button', { name: '深色模式', exact: true }).click()
      await page.getByRole('button', { name: '特大', exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await nav.getByRole('button', { name: '跑团记录', exact: true }).click()
    }
    await expandModules(page)
    await page.getByRole('button', { name: '新增在线场次', exact: true }).first().click()
    const box = page.getByRole('checkbox', { name: '保存时联网获取完整正文', exact: true })
    await expect(box).toBeChecked()
    for (const [width,height] of [[320,680],[280,620],[393,852],[820,1180],[1180,820]]) {
      await page.setViewportSize({ width, height })
      await exercise(box, info, String(width))
      if (width===393) await page.screenshot({ path: info.outputPath('online-fetch-393.png') })
    }
    await box.uncheck()
    await page.getByRole('combobox', { name: '正文来源', exact: true }).click()
    await page.getByRole('option', { name: '手动正文', exact: true }).click()
    await expect(box).toHaveCount(0)
    await page.getByRole('combobox', { name: '正文来源', exact: true }).click()
    await page.getByRole('option', { name: '海豹日志链接', exact: true }).click()
    await expect(box).not.toBeChecked()
  })
}
