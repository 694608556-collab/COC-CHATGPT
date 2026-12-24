import { test, expect } from '@playwright/test'
import { acceptAppConfirmations } from './helpers'

const option = '生成长图时自动保存至系统相簿'
test.beforeEach(async ({ context }) => {
  await context.addInitScript((name) => {
    Object.assign(window, {
      CapacitorCustomPlatform: { name },
      Capacitor: {
        PluginHeaders: [{ name: 'App', methods: [{ name: 'addListener' }, { name: 'removeListener', rtype: 'promise' }] }],
        nativeCallback: () => 'listener',
        nativePromise: async (_plugin: string, method: string) => {
          if (method !== 'removeListener') throw new Error('设置操作不应请求原生写入：' + method)
        }
      }
    })
  }, process.env.COC_PLATFORM || 'ios')
})

test('相簿开关默认开启，重开后保留本机选择，窄屏和横竖屏可操作', async ({ page, context }, info) => {
  page.on('dialog', (dialog) => void dialog.accept())
  await acceptAppConfirmations(page)
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const checkbox = page.getByRole('checkbox', { name: option })
  await expect(checkbox).toBeChecked()
  await page.getByRole('button', { name: '特大', exact: true }).click()
  await page.getByRole('button', { name: '深色模式', exact: true }).click()
  await expect(checkbox).toBeEnabled()
  await page.locator('.album-option').scrollIntoViewIfNeeded()
  await page.locator('.album-option').screenshot({ path: info.outputPath('album-dark.png') })
  await page.getByText(option, { exact: true }).click()
  await expect(checkbox).not.toBeChecked()
  await page.close()
  const next = await context.newPage()
  await next.goto('/')
  await next.getByRole('button', { name: '数据与设置', exact: true }).click()
  const control = next.getByRole('checkbox', { name: option })
  await expect(control).not.toBeChecked()
  for (const [width, height] of [[320, 740], [852, 393], [820, 1180], [1180, 820]] as const) {
    await next.setViewportSize({ width, height })
    const row = next.locator('.album-option')
    await row.scrollIntoViewIfNeeded()
    await expect(control).toBeInViewport()
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(await row.locator('label').evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  }
  await next.getByRole('button', { name: '浅色模式', exact: true }).click()
  await control.check()
  await next.locator('.album-option').screenshot({ path: info.outputPath('album-light.png') })
  await next.reload()
  await next.getByRole('button', { name: '数据与设置', exact: true }).click()
  await expect(control).toBeChecked()
})

test('关闭设置写入失败时提示暂停，重试可落盘', async ({ page }) => {
  page.on('dialog', (dialog) => void dialog.accept())
  await acceptAppConfirmations(page)
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const checkbox = page.getByRole('checkbox', { name: option })
  await expect(checkbox).toBeChecked()
  await page.evaluate(() => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'coc-image-album-v1') {
        Storage.prototype.setItem = write
        throw new Error('模拟存储不足')
      }
      return write.call(this, key, value)
    }
  })
  await checkbox.uncheck()
  await expect(page.locator('.album-option [role=alert]')).toContainText('本次已暂停自动存入相簿')
  await page.getByRole('button', { name: '仅保存至归档目录' }).click()
  await expect(page.locator('.album-option [role=alert]')).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  await expect(checkbox).not.toBeChecked()
})
