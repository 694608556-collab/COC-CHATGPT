import { mainWindow } from './main-window'
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
/** 只使用独立临时目录，不接触真实用户数据库。@param directory 隔离目录。@returns 测试应用。 */
async function launch(directory: string): Promise<ElectronApplication> {
  return electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      `--user-data-dir=${directory}`,
      ...(process.env.COC_E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
    ],
    cwd: root,
    env: { ...process.env, TEMP: directory, TMP: directory, PORTABLE_EXECUTABLE_DIR: directory }
  })
}

test('批量检测内补存区分来源、缺号与标记，首次打开不联网', async () => {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'coc-record-check-'))
  const app = await launch(directory)
  try {
    const page = await mainWindow(app)
    await page.evaluate(
      async (archiveDirectory) => {
        await window.coc.settings.update({ archiveDirectory, autoBackup: { enabled: false } })
        const module = await window.coc.modules.create({ name: '公开核对', playStatus: 'not_started' })
        await window.coc.records.create({
          moduleId: module.id,
          name: '第 1 场',
          manualContent: '仅供核对的公开正文'
        })
        await window.coc.records.create({
          moduleId: module.id,
          name: '第 3 场',
          link: 'https://log.dice.zone/?key=test-public#example'
        })
      },
      path.join(directory, 'archive')
    )
    await page.reload()
    await expect(page.getByRole('button', { name: '记录检查', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '批量检测', exact: true }).click()
    const batch = page.getByRole('dialog', { name: '批量检测', exact: true })
    await batch.getByRole('checkbox', { name: /公开核对/ }).check()
    await batch.getByRole('button', { name: '展开公开核对', exact: true }).click()
    const open = batch.getByRole('button', { name: '补存缺失正文', exact: true })
    await open.click()
    const dialog = page.getByRole('dialog', { name: '补存缺失正文', exact: true })
    await expect(dialog).toContainText('请核对第 2 场')
    await expect(dialog).toContainText('本机已保存 1 场')
    await expect(dialog).toContainText('手动补录 · 本机可读')
    await dialog.getByRole('button', { name: '仅看待核对' }).click()
    await expect(dialog.locator('.review-row')).toHaveCount(1)
    await dialog.getByRole('button', { name: '标记第 3 场' }).click()
    await dialog.getByRole('button', { name: '确认缺失', exact: true }).click()
    await expect(dialog).toContainText('没有待核对的场次')
    await dialog.getByRole('button', { name: '返回', exact: true }).click()
    await expect(batch.getByRole('checkbox', { name: /公开核对/ })).toBeChecked()
    await open.click()
    await expect(dialog).toContainText('确认缺失')
    await expect(dialog.getByRole('button', { name: '无需补存' })).toBeDisabled()
  } finally {
    await app.close()
  }
})
