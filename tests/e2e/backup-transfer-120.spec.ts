import { test, expect, _electron as electron, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')
const work = path.join(root, 'work')
const mainBody = '甲 2026-04-01 10:00:00\r\n海图盖在玻璃下。\r\n乙 2026-04-01 10:00:03\r\n我找到了铜钥匙。'
const note = '潮水过了岸堤。\n下次带手电筒。'
const memo = '只属于书签的备注'
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()

async function session(home: string, transfer: string, backup: string, run: (page: Page) => Promise<void>) {
  fs.mkdirSync(home, { recursive: true })
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      '--user-data-dir=' + home,
      ...(process.env.COC_E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
    ],
    cwd: root,
    env: { ...process.env, COC_E2E_BACKGROUND: '1', PORTABLE_EXECUTABLE_DIR: home, TEMP: home, TMP: home }
  })
  try {
    const page = await mainWindow(app)
    // Never open the OS picker. Only return paths inside this test's private directory.
    await app.evaluate(
      ({ dialog }, files) => {
        dialog.showSaveDialog = async () => ({ canceled: !files.transfer, filePath: files.transfer })
        dialog.showOpenDialog = async () => ({
          canceled: !files.backup,
          filePaths: files.backup ? [files.backup] : []
        })
      },
      { transfer, backup }
    )
    await expect(page.getByRole('button', { name: '数据与设置', exact: true })).toBeVisible()
    await run(page)
  } catch (error) {
    const page = app.windows().find((p) => p.url().includes('/renderer/index.html'))
    await page?.screenshot({ path: test.info().outputPath('transfer-error.png') }).catch(() => undefined)
    throw error
  } finally {
    await app.close()
  }
}

test('空白设备恢复普通备份后另行恢复书签，重复合并不复制，退出后保留闲记与设置', async () => {
  test.setTimeout(120_000)
  fs.mkdirSync(work, { recursive: true })
  const area = fs.mkdtempSync(path.join(work, 'qa-restore-'))
  const from = path.join(area, 'original')
  const file = path.join(area, '档案-仅公开样本.json')
  const source = path.join(from, 'data', 'backups')
  const files = (suffix: string) =>
    fs.existsSync(source) ? fs.readdirSync(source).filter((s) => s.endsWith(suffix)) : []
  await session(from, file, '', async (page) => {
    await page.evaluate(async (body) => {
      const m = await window.coc.modules.create({ name: '潮汐线', playStatus: 'running' })
      await window.coc.records.create({
        moduleId: m.id,
        manualContent: body,
        manualFormat: 'qq',
        playDate: '2026-04-01'
      })
    }, mainBody)
    await page.reload()
    await press(page, '跑团闲记')
    await press(page, '+ 新建闲记')
    await page.getByLabel('闲记内容').fill(note)
    await press(page, '保存')
    await expect(page.locator('.note-card:not(.note-card-editing)')).toContainText('下次带手电筒')
    await press(page, '跑团记录汇总')
    await page.locator('.record-name').first().click()
    const msg = page.locator('.log-preview [data-message-id]').filter({ hasText: '我找到了铜钥匙' })
    await msg.click({ button: 'right' })
    await press(page, '添加书签')
    await expect(msg).toHaveAttribute('data-marker', '书签')
    await msg.click({ button: 'right' })
    await press(page, '编辑书签')
    await page.getByLabel('私人备注').fill(memo)
    await press(page, '保存标记')
    await press(page, '关闭对话框')
    await press(page, '数据与设置')
    await press(page, '深色')
    await expect(page.getByRole('button', { name: '深色', exact: true })).toHaveClass(/active/)
    await page.getByLabel('简化判定描述', { exact: true }).check()
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.coc.app.snapshot()).settings.filterPreset.simplifyRolls)
      )
      .toBe(true)
    for (const [suffix, label] of [
      ['.json', '仅保存应用数据'],
      ['.zip', '保存应用数据及归档文件']
    ] as const) {
      await press(page, '导出备份')
      await page.getByRole('button', { name: new RegExp(label) }).click()
      await expect.poll(() => files(suffix)).toHaveLength(1)
    }
    const raw = fs.readFileSync(path.join(source, files('.json')[0]!), 'utf8')
    expect(raw).not.toContain(memo)
    expect(JSON.parse(raw).records[0].manualContent).toBe(mainBody)
    expect(JSON.parse(raw).notes[0].content).toBe(note)
    await press(page, '另存跑团档案')
    await press(page, '导出合并文件')
    await expect(page.locator('.jr-panel')).toContainText('合并文件已保存')
    const travel = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(travel.marks).toHaveLength(1)
    expect(JSON.stringify(travel.marks)).toContain(memo)
    expect(travel.records[0].manualContent).toBe(mainBody)
    await page.screenshot({ path: test.info().outputPath('backup-transfer.png') })
  })
  for (const kind of ['json', 'zip']) {
    const dest = path.join(area, 'restored-' + kind)
    const backup = path.join(source, files('.' + kind)[0]!)
    await session(dest, '', backup, async (page) => {
      await press(page, '数据与设置')
      await press(page, '恢复备份')
      const confirm = page.getByRole('dialog', { name: '确认恢复备份' })
      await expect(confirm).toContainText('模组 1')
      await expect(confirm).toContainText('场次 1')
      await expect(confirm.getByRole('button', { name: '确认恢复', exact: true })).toBeDisabled()
      await confirm.getByRole('button', { name: '取消', exact: true }).click()
      expect(await page.evaluate(async () => (await window.coc.app.snapshot()).modules)).toHaveLength(0)
      await press(page, '恢复备份')
      await confirm.getByLabel(/同时恢复主题/).check()
      await confirm.getByLabel(/我知道这会替换/).check()
      await press(page, '确认恢复')
      await expect(confirm).toHaveCount(0)
      await expect(page.getByRole('button', { name: '深色', exact: true })).toHaveClass(/active/)
      await expect(page.getByLabel('简化判定描述', { exact: true })).toBeChecked()
      expect(fs.readdirSync(path.join(dest, 'data', 'safety-backups')).length).toBeGreaterThan(0)
      await press(page, '另存跑团档案')
      for (const n of [1, 0]) {
        const chooser = page.waitForEvent('filechooser')
        await press(page, '选择合并文件')
        await (await chooser).setFiles(file)
        await expect(page.locator('.jr-panel')).toContainText('来源含 1 条标记')
        await press(page, '确认合并')
        await expect(page.locator('.jr-panel')).toContainText('新增 ' + n + ' 条标记')
      }
    })
    await session(dest, '', '', async (page) => {
      await page.locator('.record-name').first().click()
      await expect(page.locator('.log-preview [data-marker="书签"]')).toContainText('我找到了铜钥匙')
      await press(page, '本场标记 1')
      await expect(page.locator('.rc-item')).toHaveCount(1)
      await expect(page.locator('.rc-item')).toContainText(memo)
      await page.screenshot({ path: test.info().outputPath('restored-' + kind + '.png') })
      await press(page, '关闭面板')
      await press(page, '关闭对话框')
      await press(page, '跑团闲记')
      await expect(page.locator('.note-card')).toContainText('下次带手电筒')
      const data = await page.evaluate(() => window.coc.app.snapshot())
      expect(data.modules).toHaveLength(1)
      expect(data.records).toHaveLength(1)
      expect(data.notes[0]!.content).toBe(note)
      expect(data.settings.theme).toBe('dark')
      expect(data.settings.filterPreset.simplifyRolls).toBe(true)
    })
  }
})
