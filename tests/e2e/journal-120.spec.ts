import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

test('桌面档案与撤销、年度报告和合并', async () => {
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
      const mod = await window.coc.modules.create({ name: '团情示例', playStatus: 'running' })
      await window.coc.records.create({
        moduleId: mod.id,
        manualContent: 'D100=5/50 失败\nD100=96/99 成功',
        playDate: '2026-06-01'
      })
    })
    await page.reload()
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    await btn('跑团档案').click()
    await btn('跑团报告').click()
    await btn('生成报告').click()
    const grades = page.locator('.jr-panel article .annual-grades')
    await expect(grades.locator('.annual-score')).toHaveText(
      /大成功\s*1 次\s*50\.0%\s*大失败\s*1 次\s*50\.0%/
    )
    await expect(grades).not.toContainText('·')
    await expect(grades.locator('.annual-divider')).toBeVisible()
    await btn('关闭跑团档案').click()
    await btn('跑团档案').click()
    await btn('线索簿').click()
    await btn('＋ 新增标记').click()
    await page.getByLabel('标记内容').fill('钥匙')
    await page.locator('.jr-panel').getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.locator('.jr-panel article')).toContainText('钥匙')
    await btn('关闭跑团档案').click()
    await btn('跑团档案').click()
    await btn('跨端合并').click()
    const now = new Date().toISOString()
    const mod = {
      id: 'aacb42de-22bb-4fbf-ab58-0f55b4b810d4',
      name: '跨端测试',
      playStatus: 'running',
      order: 8,
      pairs: [],
      kps: [],
      collapsed: false,
      createdAt: now,
      updatedAt: now
    }
    const file = {
      format: 'coc-journal-1',
      exportedAt: now,
      records: [],
      characters: [],
      life: [],
      marks: [],
      modules: [mod]
    }
    const chooser = page.waitForEvent('filechooser')
    await btn('选择合并文件').click()
    await (
      await chooser
    ).setFiles({
      name: 'merge.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(file))
    })
    await btn('确认合并').click()
    await expect(page.locator('.jr-feedback')).toContainText('已合并 1 项')
    expect(await page.evaluate(async () => (await window.coc.app.snapshot()).modules.length)).toBe(2)
  } finally {
    await app.close()
  }
})
