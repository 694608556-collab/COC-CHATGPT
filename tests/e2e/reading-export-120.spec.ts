import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const lines = [
  '团员 2026-04-01 10:00:00',
  '.sc 0/1D6',
  '回声 2026-04-01 10:00:01',
  '海潮退去，暮色悄然降临。',
  '<调查员甲>的理智检定结果为 D100=4/70【成功】',
  '理智变化: 70 => 68 (扣除2点)',
  '团员 2026-04-01 10:00:03',
  '.rh',
  '回声 2026-04-01 10:00:04',
  '来自群 仅供测试的群（123456789） D100=99/60【失败】',
  '团员 2026-04-01 10:00:10',
  '[CQ:reply,id=5000000001][CQ:at,qq=555001] 我们还在岸边。',
  '团员 2026-04-01 10:00:11',
  '[CQ:replay,id=5000000002]',
  '团员 2026-04-01 10:00:12',
  '收尾文字',
  '调查员甲 2026-04-01 10:00:13',
  '.ra灵感',
  '回声 2026-04-01 10:00:14',
  '灯光渐暗。<调查员甲>上次经过"灵感"，未归档的余音尚未消失，允许给出：',
  'D100=56/70 【成功】',
  '调查员甲 2026-04-01 10:00:15',
  '.r2d100',
  '回声 2026-04-01 10:00:16',
  '<调查员甲>2D100=50[2D100=27+23]',
  '调查员甲 2026-04-01 10:00:17',
  '。R调查员甲害羞程度',
  '回声 2026-04-01 10:00:18',
  '由于调查员甲害羞程度，<调查员甲>掷出了 d=84[D100]=84'
].join('\r\n')

function assertSimple(body: string) {
  expect(body).toContain('调查员甲 · 理智检定')
  expect(body).toContain('D100=4/70（大成功）')
  expect(body).toContain('理智 70 → 68')
  expect(body).toContain('.sc 0/1D6')
  expect(body).toContain('.rh')
  expect(body).toContain('D100=99')
  expect(body).not.toMatch(/99\/60|仅供测试的群|123456789|海潮退去|CQ:repl|500000000/)
  expect(body).toContain('我们还在岸边。')
  expect(body).toContain('收尾文字')
  expect(body).not.toMatch(/CQ:at|555001|未归档的余音/)
  expect(body).toContain('调查员甲 · 灵感检定')
  expect(body).toContain('D100=56/70（成功）')
  expect(body).toContain('2D100=27+23=50')
  expect(body).toContain('调查员甲 · 害羞程度')
  expect(body).toContain('D100=84')
  expect(body).not.toContain('84[D100]=84')
}

function assertOriginal(body: string) {
  expect(body).toContain('海潮退去')
  expect(body).toContain('D100=4/70【成功】')
  expect(body).toContain('仅供测试的群')
  expect(body).toContain('D100=99/60【失败】')
  expect(body).toContain('我们还在岸边。')
  expect(body).not.toContain('CQ:repl')
  expect(body).not.toContain('大成功')
  expect(body).not.toMatch(/CQ:at|555001/)
  expect(body).toContain('未归档的余音')
  expect(body).toContain('2D100=50[2D100=27+23]')
  expect(body).toContain('。R调查员甲害羞程度')
  expect(body).toContain('d=84[D100]=84')
}

async function launch() {
  const root = path.resolve(import.meta.dirname, '../..')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'reader-export-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--no-sandbox', '--user-data-dir=' + directory],
    cwd: root,
    env: {
      ...process.env,
      COC_E2E_BACKGROUND: '1',
      PORTABLE_EXECUTABLE_DIR: directory,
      TEMP: directory,
      TMP: directory
    }
  })
  return { app, directory }
}

test('真实桌面窗口按全局、模组、单次优先级导出并回读 TXT 和打印的 PDF；书签仅保留私人备注', async () => {
  const info = test.info()
  test.setTimeout(90_000)
  const { app, directory } = await launch()
  try {
    const page = await mainWindow(app)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const recordId = await page.evaluate(
      async ({ archiveDirectory, body }) => {
        await window.coc.settings.update({
          archiveDirectory,
          autoBackup: { enabled: false },
          filterPreset: { hideSystem: true }
        })
        const mod = await window.coc.modules.create({ name: '公开导出模组', playStatus: 'running' })
        return (
          await window.coc.records.create({ moduleId: mod.id, manualContent: body, manualFormat: 'qq' })
        ).id
      },
      { archiveDirectory: path.join(directory, 'archive'), body: lines }
    )
    await page.reload()
    await button('数据与设置').click()
    // This controlled input is rendered from the settings returned by the asynchronous Electron IPC.
    const globalChoice = page.getByLabel('简化判定描述', { exact: true })
    await expect(globalChoice).not.toBeChecked()
    await globalChoice.click()
    await expect(globalChoice).toBeChecked()
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.coc.app.snapshot()).settings.filterPreset.simplifyRolls)
      )
      .toBe(true)
    await button('跑团记录汇总').click()
    await page.locator('.record-name').first().click()
    const preview = page.locator('.log-preview')
    await expect(preview).toContainText('D100=4/70（大成功）')
    assertSimple(await preview.innerText())
    await expect(preview.locator('.log-batch').first()).toHaveCSS('content-visibility', 'visible')

    const row = preview.locator('[data-message-id="manual-4"]')
    await row.click({ button: 'right' })
    await expect(button('添加批注')).toHaveCount(0)
    await button('添加书签').click()
    await expect(row).toHaveAttribute('data-marker', '书签')
    await row.click({ button: 'right' })
    await button('编辑书签').click()
    await page.getByLabel('私人备注').fill('私人备注不进任何分享文件')
    await button('保存标记').click()
    await button('本场标记 1').click()
    await expect(page.locator('.rc-item')).toHaveCount(1)
    await expect(page.locator('.rc-item')).toContainText('私人备注不进任何分享文件')
    const markEdit = page.locator('.rc-item').getByRole('button', { name: '编辑', exact: true })
    const editTarget = await markEdit.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const frame = getComputedStyle(el, '::before')
      return {
        outer: r.height,
        visible: r.height - parseFloat(frame.top) - parseFloat(frame.bottom),
        clear: [2, r.height - 2].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + y)))
      }
    })
    expect(editTarget.outer).toBeCloseTo(44, 1)
    expect(editTarget.visible).toBeCloseTo(32, 1)
    expect(editTarget.clear).toBe(true)
    await button('关闭面板').click()
    await button('排版与阅读').click()
    const appearance = page.getByRole('dialog', { name: '排版与阅读', exact: true })
    await expect(button('检定复盘')).toHaveCount(0)
    const simple = appearance.getByLabel('简化判定描述')
    await expect(simple).toBeChecked()
    await simple.uncheck()
    await button('本模组沿用').click()
    await expect(appearance).toContainText('阅读过滤 · 本模组')
    await button('完成').click()
    assertOriginal(await preview.innerText())
    await button('关闭对话框').click()

    const direct = async (format: 'TXT' | 'PDF', oneOff: boolean) => {
      const list = () =>
        page.evaluate(
          async (id) =>
            (await window.coc.app.snapshot()).archiveEntries
              .filter((f) => f.ownerId === id)
              .map((f) => f.path),
          recordId
        )
      const previous = await list()
      await page.locator('.row-actions').getByRole('button', { name: format, exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '导出 ' + format, exact: true })
      await expect(dialog).toContainText('将导出原始描述（模组设置）')
      if (oneOff) {
        await dialog.getByRole('button', { name: '简化描述', exact: true }).click()
        await expect(dialog).toContainText('将导出简化描述（本次指定）')
      }
      await dialog.screenshot({
        path: info.outputPath('desktop-' + format + '-' + (oneOff ? 'simple' : 'inherit') + '.png')
      })
      await dialog.getByRole('button', { name: '保存导出文件', exact: true }).click()
      await expect.poll(async () => (await list()).length, { timeout: 20_000 }).toBe(previous.length + 1)
      const created = (await list()).find((file) => !previous.includes(file))!
      expect(path.resolve(created).startsWith(directory + path.sep)).toBe(true)
      const data = fs.readFileSync(created)
      expect(data.length).toBeGreaterThan(0)
      return data
    }
    const simpleFile = await direct('TXT', true)
    const originalFile = await direct('TXT', false)
    assertSimple(simpleFile.toString('utf8'))
    assertOriginal(originalFile.toString('utf8'))
    for (const bytes of [simpleFile, originalFile]) expect(bytes.toString('utf8')).not.toContain('私人备注')
    // Observe Chromium's real print input without replacing the PDF printer or IPC handlers.
    await app.evaluate(({ app: runtime }) => {
      runtime.on('web-contents-created', (_event, contents) => {
        contents.on('did-finish-load', () => {
          const url = contents.getURL()
          if (url.startsWith('data:text/html;charset=utf-8,')) {
            Object.assign(globalThis, {
              publicPrintHtml: decodeURIComponent(url.slice(url.indexOf(',') + 1))
            })
          }
        })
      })
    })
    const pdf = await direct('PDF', true)
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
    expect(pdf.subarray(-64).toString()).toContain('%%EOF')
    expect(pdf.toString('latin1')).toMatch(/\/Type\s*\/Page\b/)
    const html = await app.evaluate(
      () => (globalThis as unknown as { publicPrintHtml: string }).publicPrintHtml
    )
    assertSimple(html)
    expect(html).not.toContain('私人备注')
    await info.attach('公开测试桌面 PDF', { body: pdf, contentType: 'application/pdf' })
    await page.reload()
    await page.locator('.record-name').first().click()
    await expect(preview).toContainText('海潮退去')
    assertOriginal(await preview.innerText())
    await button('排版与阅读').click()
    await appearance.getByRole('button', { name: '跟随全局', exact: true }).click()
    await button('完成').click()
    assertSimple(await preview.innerText())
    await expect(row).toHaveAttribute('data-marker', '书签')
  } finally {
    await app.close()
  }
})

test('桌面批量下载和合成按每个模组的偏好分别导出，单次选择不对另一个模组写入', async () => {
  test.setTimeout(90_000)
  const { app, directory } = await launch()
  try {
    const page = await mainWindow(app)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const [a, b] = await page.evaluate(
      async ({ archiveDirectory, body }) => {
        await window.coc.settings.update({
          archiveDirectory,
          autoBackup: { enabled: false },
          filterPreset: { hideSystem: true, simplifyRolls: false }
        })
        async function seed(name: string) {
          const mod = await window.coc.modules.create({ name, playStatus: 'running' })
          const record = await window.coc.records.create({
            moduleId: mod.id,
            manualContent: body,
            manualFormat: 'qq'
          })
          return { module: mod.id, record: record.id }
        }
        return [await seed('甲模组'), await seed('乙模组')] as const
      },
      { archiveDirectory: path.join(directory, 'archive'), body: lines }
    )
    await page.reload()
    await expect(page.locator('.record-name')).toHaveCount(2)
    await page.locator('.record-name').first().click()
    await button('排版与阅读').click()
    const panel = page.getByRole('dialog', { name: '排版与阅读', exact: true })
    await panel.getByLabel('简化判定描述').check()
    await button('本模组沿用').click()
    await button('完成').click()
    await button('关闭对话框').click()
    const saved = await page.evaluate(
      (ids) => ids.map((id) => localStorage.getItem('coc-reader-preset-v1/' + id)),
      [a.module, b.module]
    )
    expect(saved.filter((value) => value !== null)).toHaveLength(1)
    const [simple, raw] = saved[0] ? [a, b] : [b, a]
    const selected = page.getByRole('checkbox', { name: /^选择 / })
    await expect(selected).toHaveCount(2)
    for (let i = 0; i < 2; i++) await selected.nth(i).check()
    for (const action of ['批量下载', '批量合成'] as const) {
      const key = action === '批量下载' ? 'record' : 'module'
      const list = () =>
        page.evaluate(
          async (kind) =>
            (await window.coc.app.snapshot()).archiveEntries.filter((f) => f.ownerType === kind),
          key
        )
      await button(action).click()
      const dialog = page.getByRole('dialog', { name: action, exact: true })
      await expect(dialog).toContainText('各模组分别沿用自己的描述')
      await dialog.getByRole('button', { name: '简化描述', exact: true }).click()
      await expect(dialog).toContainText('将导出简化描述（本次指定）')
      await dialog.getByRole('button', { name: '沿用设置', exact: true }).click()
      await expect(dialog).toContainText('各模组分别沿用自己的描述')
      await dialog.getByRole('button', { name: '导出 TXT', exact: true }).click()
      await expect.poll(async () => (await list()).length).toBe(2)
      const entries = await list()
      for (const entry of entries)
        expect(path.resolve(entry.path).startsWith(directory + path.sep)).toBe(true)
      assertSimple(fs.readFileSync(entries.find((f) => f.ownerId === simple[key])!.path, 'utf8'))
      assertOriginal(fs.readFileSync(entries.find((f) => f.ownerId === raw[key])!.path, 'utf8'))
    }
    expect(
      await page.evaluate(
        (ids) => ids.map((id) => localStorage.getItem('coc-reader-preset-v1/' + id)),
        [a.module, b.module]
      )
    ).toEqual(saved)
    expect(
      await page.evaluate(async () => (await window.coc.app.snapshot()).settings.filterPreset.simplifyRolls)
    ).toBe(false)
  } finally {
    await app.close()
  }
})
