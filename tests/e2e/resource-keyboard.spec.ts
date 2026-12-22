import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')

async function launchLogbook() {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'resource-keys-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--no-sandbox', '--user-data-dir=' + directory],
    cwd: root,
    env: { ...process.env, COC_E2E_BACKGROUND: '1', PORTABLE_EXECUTABLE_DIR: directory, TEMP: directory, TMP: directory }
  })
  return { app, directory }
}

test('归属模组下拉混用鼠标与键盘，静止指针不改选，真实移动仍能选择，保存后重开保留', async () => {
  const info = test.info()
  const { app, directory } = await launchLogbook()
  try {
    const page = await mainWindow(app)
    const filename = path.join(directory, 'public-fixture.txt')
    fs.writeFileSync(filename, '独立测试附件')
    await page.evaluate(async file => {
      const mod = await window.coc.modules.create({ name: '测试案卷 A', playStatus: 'running' })
      await window.coc.modules.create({ name: '测试案卷 B', playStatus: 'running' })
      await window.coc.resources.create({ kind: 'file', path: file, title: '键盘测试附件', moduleId: mod.id })
    }, filename)
    const dialog = page.getByRole('dialog', { name: '修改资料信息' })
    const trigger = dialog.getByRole('combobox', { name: '归属模组' })
    const first = dialog.getByRole('option', { name: '不归属任何模组', exact: true })
    const second = dialog.getByRole('option', { name: '测试案卷 A', exact: true })
    const last = dialog.getByRole('option', { name: '测试案卷 B', exact: true })
    async function edit() {
      await page.reload()
      await page.getByRole('button', { name: '资料汇总', exact: true }).click()
      const tile = page.locator('.resource-tile').filter({ hasText: '键盘测试附件' })
      await tile.hover()
      await tile.getByRole('button', { name: '修改 键盘测试附件 的信息', exact: true }).click()
      await expect(trigger).toBeVisible()
    }
    await edit()
    await expect(trigger).toContainText('测试案卷 A')
    await trigger.click()
    await last.click()
    await expect(trigger).toContainText('测试案卷 B')
    await trigger.press('ArrowDown')
    await trigger.press('Home')
    // Reopening below the last click can cause the browser to enter a stationary option
    // after the keyboard selection. Reproduce that boundary without a pointer move.
    await last.evaluate(el => {
      const r = el.getBoundingClientRect()
      el.dispatchEvent(new MouseEvent('mouseover', {
        bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2
      }))
    })
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    await trigger.press('Enter')
    await expect(trigger).toContainText('不归属任何模组')

    await trigger.press('ArrowUp')
    await trigger.press('End')
    await expect(last).toHaveClass(/active/)
    await expect(trigger).toHaveAttribute('aria-activedescendant', await last.getAttribute('id') ?? 'missing')
    await trigger.press('Home')
    await expect(first).toHaveClass(/active/)
    await expect(trigger).toHaveAttribute('aria-activedescendant', await first.getAttribute('id') ?? 'missing')
    await expect(last).not.toHaveClass(/active/)
    await expect(last).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await dialog.screenshot({ path: info.outputPath('keyboard-first.png') })
    await second.hover()
    await expect(second).toHaveClass(/active/)
    await trigger.press('Enter')
    await expect(trigger).toContainText('测试案卷 A')
    await trigger.press('ArrowDown')
    await trigger.press('ArrowDown')
    await trigger.press('Enter')
    await expect(trigger).toContainText('测试案卷 B')
    await trigger.press('ArrowDown')
    await trigger.press('Home')
    await trigger.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toContainText('测试案卷 B')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog).toBeHidden()
    await edit()
    await expect(trigger).toContainText('测试案卷 B')
    expect(fs.readFileSync(filename, 'utf8')).toBe('独立测试附件')
  } finally {
    await app.close()
  }
})
