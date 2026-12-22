import { expect, test } from '@playwright/test'
import { acceptAppConfirmations } from './helpers'

for (const [width, height] of [
  [320, 700],
  [360, 800],
  [768, 1024],
  [1024, 768]
] as const) {
  test('表格预览的焦点、键盘和取消 ' + width + '×' + height, async ({ page }) => {
    await page.setViewportSize({ width, height })
    page.on('dialog', (d) => d.accept())
    await acceptAppConfirmations(page)
    await page.goto('/')
    await page.getByRole('button', { name: '选择并确认保存位置' }).click()
    await page.getByRole('button', { name: '数据与设置', exact: true }).click()
    const trigger = page.locator('button').filter({ hasText: /^导入场次表格$/ })
    const modal = page.getByRole('dialog', { name: '表格导入预览' })
    const cancel = modal.getByRole('button', { name: '取消', exact: true })
    const accept = modal.getByRole('button', { name: '确认添加表格数据', exact: true })
    for (const key of [true, false]) {
      const chooser = page.waitForEvent('filechooser')
      if (key) {
        await trigger.focus()
        await page.keyboard.press('Enter')
      } else await trigger.click()
      await (
        await chooser
      ).setFiles({
        name: 'focus.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          '模组名,场次名,海豹链接,KP1,PC1,PL1\n海岸,灯塔,https://log.weizaima.com/?key=focus,K,甲,A'
        )
      })
      await expect(accept).toBeEnabled()
      await expect(modal).toBeFocused({ timeout: 2000 })
      expect(await trigger.evaluate((el) => !!el.closest('[inert],[aria-hidden=true]'))).toBe(true)
      for (const dest of [cancel, accept, cancel]) {
        await page.keyboard.press('Tab')
        await expect(dest).toBeFocused()
      }
      await page.keyboard.press('Shift+Tab')
      await expect(accept).toBeFocused()
      await trigger.evaluate((el) => (el as HTMLElement).focus())
      await expect.poll(() => modal.evaluate((el) => el.contains(document.activeElement))).toBe(true)
      if (key) await page.keyboard.press('Escape')
      else await cancel.click()
      await expect(modal).toHaveCount(0)
      await expect(trigger).toBeFocused()
      expect(await trigger.evaluate((el) => !!el.closest('[inert],[aria-hidden=true]'))).toBe(false)
      await expect(page.getByRole('button', { name: '导出记录 CSV' })).toBeDisabled()
    }
  })
}

test('覆盖确认暂停预览键盘，第一次 Escape 只取消覆盖，第二次退出预览', async ({ page }) => {
  page.on('dialog', (d) => d.accept())
  await acceptAppConfirmations(page)
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const trigger = page.locator('button').filter({ hasText: /^导入场次表格$/ })
  const modal = page.getByRole('dialog', { name: '表格导入预览' })
  const confirm = page.getByRole('dialog', { name: '确认操作', exact: true })
  await page.removeLocatorHandler(confirm)
  const upload = async (body: string) => {
    const chooser = page.waitForEvent('filechooser')
    await trigger.click()
    await (
      await chooser
    ).setFiles({
      name: 'update.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('模组名,场次名,海豹链接,手动保存内容,KP1,PC1,PL1\n海岸,灯塔,,' + body + ',K,甲,A')
    })
    await expect(modal).toBeFocused()
  }
  await upload('保留正文')
  await modal.getByRole('button', { name: '确认添加表格数据', exact: true }).click()
  await expect(modal).toHaveCount(0)
  await upload('待取消正文')
  await modal.getByRole('button', { name: '确认添加或更新表格数据', exact: true }).click()
  await expect(confirm.getByRole('button', { name: '取消' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(confirm.getByRole('button', { name: '确认', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(modal).toBeVisible()
  await expect.poll(() => modal.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(trigger).toBeFocused()
})
