import { expect, test } from '@playwright/test'
import { searchSample } from '../src/dev/sample'
import { expandModules } from './helpers'

test('模组检查在窄屏上区分离线正文和链接，只补存需要的场次', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 })
  const sample = searchSample()
  sample.modules = [{ ...sample.modules[0]!, name: '公开核对' }]
  sample.records = [1, 3, 4].map((n) => ({
    ...sample.records[0]!,
    id: 'check' + n,
    name: '第 ' + n + ' 场',
    order: n - 1,
    sequenceNo: n,
    status: n === 1 ? 'invalid' : 'valid',
    link: n === 1 ? sample.records[0]!.link : 'https://log.dice.zone/?key=test' + n + '#example',
    rawContent: n === 1 ? sample.records[0]!.rawContent : undefined
  }))
  const requests: string[] = []
  await page.route('**/_logbook/sea?*', async (route) => {
    const url = new URL(route.request().url()).searchParams.get('url')!
    requests.push(url)
    await route.fulfill({
      json: { status: 200, url, text: JSON.stringify({ items: [{ message: '公开测试' }] }) }
    })
  })
  page.on('dialog', (d) => d.accept())
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '选择备份并预览' }).click()
  await (
    await chooser
  ).setFiles({
    name: 'check-public.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(sample))
  })
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await expect(page.getByRole('status')).toContainText('导入完成')
  await page.getByRole('button', { name: '跑团记录', exact: true }).click()
  await expandModules(page)
  const actions = page.locator('.records-create-actions')
  await expect(actions.getByRole('button')).toHaveCount(2)
  await expect(
    page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '跑团档案' })
  ).toBeVisible()
  expect(await actions.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await expect(page.getByRole('button', { name: '记录检查', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '批量检测', exact: true }).click()
  const batch = page.getByRole('dialog', { name: '批量检测', exact: true })
  await batch.getByRole('checkbox', { name: /公开核对/ }).check()
  await batch.getByRole('button', { name: '展开公开核对', exact: true }).click()
  const open = batch.getByRole('button', { name: '补存缺失正文', exact: true })
  await open.click()
  const check = page.getByRole('dialog', { name: '补存缺失正文', exact: true })
  await expect(check).toContainText('请核对第 2 场')
  await expect(check).toContainText('链接失效或无权访问 · 本机可读')
  await expect(check).toContainText('本机已保存 1 场')
  await check.getByRole('button', { name: '标记第 4 场' }).click()
  await check.getByRole('button', { name: '无需记录', exact: true }).click()
  const review = check.getByRole('button', { name: '标记第 4 场' })
  await expect(review).toHaveText('无需记录')
  await review.click()
  await check.getByRole('button', { name: '清除标记', exact: true }).click()
  await expect(review).toHaveText('标记')
  await review.click()
  await check.getByRole('button', { name: '无需记录', exact: true }).click()
  await expect(review).toHaveText('无需记录')
  await check.getByRole('button', { name: '返回', exact: true }).click()
  await expect(batch.getByRole('checkbox', { name: /公开核对/ })).toBeChecked()
  await open.click()
  expect(requests).toEqual([])
  await check.getByRole('button', { name: '补存正文 (1)', exact: true }).click()
  await expect(check).toContainText('检测完成 · 成功 1 场')
  await expect(check).toContainText('本机已保存 2 场')
  expect(requests).toEqual(['https://log-api.dice.zone/api/dice/load_data?key=test3&password=example'])
  await check.getByRole('button', { name: '仅看待核对' }).click()
  await expect(check.locator('.review-row')).toHaveCount(1)
  expect(await check.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
})
