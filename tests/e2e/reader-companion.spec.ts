import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

test('桌面阅读长文、右键线索、继续阅读与分享预览', async () => {
  const root = path.resolve(import.meta.dirname, '../..')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'work', 'reader-companion-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--no-sandbox', '--user-data-dir=' + dir],
    cwd: root,
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: dir, TEMP: dir, TMP: dir }
  })
  try {
    const page = await mainWindow(app)
    await page.evaluate(async () => {
      const module = await window.coc.modules.create({ name: '公开阅读模组', playStatus: 'running' })
      await window.coc.records.create({
        moduleId: module.id,
        manualContent: Array.from({ length: 240 }, (_, i) => '调查员沿河岸寻找第' + i + '处足迹。').join('\n')
      })
    })
    const open = async () => {
      await page.reload()
      await page.getByRole('button', { name: '跑团记录汇总', exact: true }).click()
      await page.locator('.record-name').first().click()
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await open()
    await button('排版与阅读').click()
    await button('小说').click()
    await button('完成').click()
    const msg = page.locator('.log-preview [data-message-id="manual-132"]')
    await msg.evaluate((n) => n.scrollIntoView({ block: 'start' }))
    await msg.click({ button: 'right' })
    await button('记为线索').click()
    await page.getByLabel('私人备注').fill('鞋底是三角纹。')
    await button('保存标记').click()
    await expect(msg).toHaveAttribute('data-marker', '线索')
    await open()
    await expect(page.locator('.log-preview')).toHaveAttribute('data-layout', '小说')
    await page.getByRole('button', { name: /继续阅读 · 第/ }).click()
    await expect(page.locator('.log-preview .message-active')).toBeInViewport()
    await button('本场标记 1').click()
    await page.getByRole('button', { name: /三角纹/ }).click()
    await expect(msg).toBeInViewport()
    await msg.click({ button: 'right' })
    await button('分享片段').click()
    await page.getByLabel('连续发言数').fill('2')
    const preview = page.getByRole('dialog', { name: '分享片段' })
    await expect(preview).toContainText('原始掷骰描述')
    await expect(preview).toContainText('第132处')
    await expect(preview).toContainText('第133处')
    await expect(preview).not.toContainText('三角纹')
    await button('关闭面板').click()
    await button('排版与阅读').click()
    await page.getByRole('dialog', { name: '排版与阅读' }).getByLabel('简化判定描述').check()
    await button('完成').click()
    await msg.click({ button: 'right' })
    await button('分享片段').click()
    await expect(preview).toContainText('已简化判定描述')
    await expect(preview).not.toContainText('原始掷骰描述')
    await button('关闭面板').click()
    await button('含隐藏内容').click()
    await msg.click({ button: 'right' })
    await button('分享片段').click()
    await expect(preview).toContainText('原始掷骰描述')
    await expect(preview).not.toContainText('已简化判定描述')
    await button('关闭面板').click()
    await msg.dblclick()
    await expect(page.getByRole('dialog', { name: '编辑正文' })).toBeVisible()
  } finally {
    await app.close()
  }
})
