import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'
import { syntheticMindmap } from './synthetic-mindmap'

const root = path.resolve(import.meta.dirname, '../..')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function isolated(
  check: (app: ElectronApplication, page: Page, archive: string, ids: string[]) => Promise<void>
) {
  const directory = test.info().outputPath('portable')
  const archive = path.join(directory, 'archive')
  fs.mkdirSync(archive, { recursive: true })
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--user-data-dir=' + directory],
    cwd: root,
    env: {
      ...process.env,
      COC_E2E_BACKGROUND: '1',
      PORTABLE_EXECUTABLE_DIR: directory,
      TMP: directory,
      TEMP: directory
    }
  })
  try {
    const page = await mainWindow(app)
    await button(page, '导出表格').waitFor()
    const ids = await page.evaluate(async (archiveDirectory) => {
      await window.coc.settings.update({ archiveDirectory, autoBackup: { enabled: false } })
      const records = []
      for (const name of ['公开航线甲', '公开航线乙']) {
        const mod = await window.coc.modules.create({ name, playStatus: 'not_started' })
        for (let i = 0; i < 2; i++) {
          const record = await window.coc.records.create({
            moduleId: mod.id,
            manualContent: '第' + (i + 1) + '次靠岸。'
          })
          records.push(record.id)
        }
      }
      return records
    }, archive)
    await page.reload()
    await button(page, '导出表格').waitFor()
    await check(app, page, archive, ids)
  } finally {
    await app.close()
  }
}

test('DOCX 选项与标题对齐，展开过滤仍留白，查看文件指向本次实际文件', async () => {
  await isolated(async (_app, page, archive, ids) => {
    const files = () =>
      page.evaluate(
        async (id) =>
          (await window.coc.app.snapshot()).archiveEntries.filter((e) => e.ownerId === id).map((e) => e.path),
        ids[0]!
      )
    const row = page.locator('.row-actions').first()
    for (let i = 0; i < 2; i++) {
      await row.getByRole('button', { name: 'DOCX', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '导出 DOCX', exact: true })
      await dialog.getByText('判定描述', { exact: true }).waitFor()
      if (!i) {
        await dialog.screenshot({ path: test.info().outputPath('docx.png') })
        await dialog.locator('summary').click()
        await dialog.screenshot({ path: test.info().outputPath('docx-expanded.png') })
        const metrics = await dialog.evaluate((el) => {
          const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
          const frame = el.getBoundingClientRect()
          const heading = rect('header h2').left
          const first = rect('.ep-checks label'),
            tick = rect('.ep-checks input')
          return {
            inset: heading - frame.left,
            offsets: ['.ep-box strong', '.ep-row', '.ep-box small', '.ep-box summary', '.ep-checks'].map(
              (sel) => rect(sel).left - heading
            ),
            right: frame.right - rect('.ep-row').right,
            overflow: el.scrollWidth - el.clientWidth,
            dy: (first.top + first.bottom - tick.top - tick.bottom) / 2
          }
        })
        expect(metrics.inset).toBeGreaterThanOrEqual(18)
        expect(metrics.offsets.every((n) => Math.abs(n) < 1)).toBe(true)
        expect(Math.abs(metrics.right - metrics.inset)).toBeLessThan(2)
        expect(metrics.overflow).toBe(0)
        expect(Math.abs(metrics.dy)).toBeLessThan(2)
      }
      const before = await files()
      await dialog.getByRole('button', { name: '保存导出文件' }).click()
      const notice = page.locator('.notice.card-share-notice')
      await expect(notice).toContainText('DOCX 已保存')
      const created = (await files()).filter((f) => !before.includes(f))
      expect(created).toHaveLength(1)
      const saved = path.resolve(created[0]!)
      expect(saved.startsWith(archive + path.sep)).toBe(true)
      expect(fs.statSync(saved).size).toBeGreaterThan(0)
      if (!i) {
        await notice.screenshot({ path: test.info().outputPath('docx-notice.png') })
        await button(page, '查看文件').click()
        await expect(notice).toContainText('DOCX 已保存')
        await button(page, '关闭提示').click()
      } else {
        expect(before).toHaveLength(1)
        fs.renameSync(saved, saved + '.moved')
        await button(page, '查看文件').click()
        await expect(notice).toContainText('无法定位文件')
        await expect(button(page, '查看文件')).toHaveCount(0)
        expect(fs.existsSync(before[0]!)).toBeTruthy()
      }
    }
  })
})

test('表格、批量下载和合成由用户点击后才定位，多文件按实际范围打开目录', async () => {
  await isolated(async (app, page, archive) => {
    const events: string[] = []
    await app.evaluate(({ ipcMain }) => {
      for (const channel of ['files:show-item', 'files:open-directory']) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, (_event, args) => {
          ;(globalThis as typeof globalThis & { jumpTargets?: string[] }).jumpTargets?.push(
            args.targetPath ?? (args.moduleId ? args.kind + ':' + args.moduleId : args.kind)
          )
          return { ok: true, value: undefined }
        })
      }
      ;(globalThis as typeof globalThis & { jumpTargets?: string[] }).jumpTargets = []
    })
    const observed = () =>
      app.evaluate(() => (globalThis as typeof globalThis & { jumpTargets: string[] }).jumpTargets)
    const selected = page.getByRole('checkbox', { name: /^选择 / })
    await expect(selected).toHaveCount(4)
    const moduleId = await page.evaluate(async () => (await window.coc.app.snapshot()).modules[0]!.id)
    const cases = [
      ['导出表格', 'XLSX', 0, 'file'],
      ['批量下载', 'TXT', 1, 'file'],
      ['批量下载', 'TXT', 2, 'module:' + moduleId],
      ['批量合成', 'DOCX', 2, 'file'],
      ['批量下载', 'TXT', 4, 'archive'],
      ['批量合成', 'TXT', 4, 'combined']
    ] as const
    for (const [action, fmt, count, destination] of cases) {
      for (let n = 0; n < count; n++) await selected.nth(n).check()
      await button(page, action).click()
      const dialog = page.getByRole('dialog', { name: action, exact: true })
      await dialog.getByRole('button', { name: '导出 ' + fmt, exact: true }).click()
      const jump = button(page, destination === 'file' ? '查看文件' : '查看文件夹')
      await expect(jump).toBeVisible()
      expect(await observed()).toEqual(events)
      await jump.click()
      await expect.poll(async () => (await observed()).length).toBe(events.length + 1)
      const result = (await observed()).at(-1)!
      if (destination === 'file') {
        expect(result.startsWith(archive + path.sep)).toBeTruthy()
        expect(path.extname(result).toLowerCase()).toBe('.' + fmt.toLowerCase())
        expect(fs.statSync(result).size).toBeGreaterThan(0)
      } else expect(result).toBe(destination)
      events.push(result)
      await button(page, '关闭提示').click()
    }
  })
})

test('长短模组名及同模组多角色按真实字体绘制在个人长图同一行，状态与场数不移位', async () => {
  await isolated(async (_app, page, archive) => {
    const cases = [
      { name: '海岸来信，灯塔管理员的约定——第一部', roles: ['林岚'] },
      { name: '海岸来信，灯塔管理员的约定——第二部', roles: ['江禾', '沈星'] },
      { name: '旧车站', roles: ['宋迟'] }
    ]
    await page.evaluate(async (entries) => {
      for (const [i, item] of entries.entries()) {
        const mod = await window.coc.modules.create({
          name: item.name,
          playStatus: i ? 'running' : 'finished'
        })
        const manualContent = item.roles
          .flatMap((pc, k) => [
            pc + ' 2026-02-02 19:00:0' + k * 2,
            '.ra 聆听',
            '钟声 2026-02-02 19:00:0' + (k * 2 + 1),
            '<' + pc + '>的聆听检定 D100=42/60【成功】'
          ])
          .join('\n')
        await window.coc.records.create({
          moduleId: mod.id,
          playDate: '2026-02-02',
          manualContent,
          manualFormat: 'qq'
        })
      }
    }, cases)
    await page.reload()
    await button(page, '跑团档案').click()
    const panel = page.getByRole('region', { name: '跑团档案' })
    const picker = panel.getByRole('combobox', { name: '档案栏目' })
    if (await picker.isVisible()) {
      await picker.click()
      await page.getByRole('option', { name: '跑团报告', exact: true }).click()
    } else await button(page, '跑团报告').click()
    await button(page, '个人统计').click()
    for (const item of cases) {
      const group = panel.locator('.annual-pcs').filter({ hasText: item.name })
      for (const role of item.roles) await group.getByRole('checkbox', { name: role, exact: true }).check()
    }
    await button(page, '生成报告').click()
    await expect(panel.locator('.annual-row')).toHaveCount(cases.length)
    type Draw = { text: string; size: number; x: number; y: number; end: number }
    await page.evaluate(() => {
      const draws: Draw[] = []
      Object.assign(window, { reportDraws: draws })
      const proto = CanvasRenderingContext2D.prototype,
        draw = proto.fillText
      proto.fillText = function (text, x, y, maxWidth) {
        const width = this.measureText(text).width
        draws.push({
          text,
          x,
          y,
          size: Number(this.font.match(/([\d.]+)px/)?.[1]),
          end: x + Math.min(width, maxWidth ?? width)
        })
        if (maxWidth === undefined) draw.call(this, text, x, y)
        else draw.call(this, text, x, y, maxWidth)
      }
    })
    await button(page, '保存报告长图').click()
    await expect(page.locator('.notice.card-share-notice')).toContainText('查看文件')
    const png = fs.readdirSync(archive).filter((f) => f.endsWith('个人.png'))
    expect(png).toHaveLength(1)
    fs.copyFileSync(path.join(archive, png[0]!), test.info().outputPath('long-personal.png'))
    const draws = await page.evaluate(
      () => (window as Window & typeof globalThis & { reportDraws: Draw[] }).reportDraws
    )
    const sizes = []
    for (const item of cases) {
      const name = draws.find((d) => d.text === item.name)!
      expect(name).toBeDefined()
      const roles = draws.find((d) => d.y === name.y && item.roles.every((pc) => d.text.includes(pc)))!
      const status = draws.find((d) => d.y === name.y && ['已结团', '进行中'].includes(d.text))!
      const count = draws.find((d) => d.y === name.y && d.text === '1 场')!
      expect(roles.size).toBe(name.size)
      expect(roles.x).toBeGreaterThan(name.end)
      expect(roles.end).toBeLessThan(status.x - 20)
      expect(status.end).toBeLessThan(count.x)
      sizes.push(name.size)
    }
    expect(sizes).toHaveLength(3)
    expect(sizes[0]).toBeLessThan(37)
    expect(sizes[0]).toBeGreaterThan(0)
    expect(sizes[1]).toBe(sizes[0])
    expect(sizes[2]).toBe(sizes[0])
    fs.writeFileSync(test.info().outputPath('report-sizes.json'), JSON.stringify(sizes))
    await test
      .info()
      .attach('整张报告的实际字号', { body: JSON.stringify(sizes), contentType: 'application/json' })
  })
})

test('单场全部文档格式导出后可定位，普通错误不残留上一次的按钮', async () => {
  test.setTimeout(60000)
  await isolated(async (app, page, archive, ids) => {
    const row = page.locator('.row-actions').first()
    const files = () =>
      page.evaluate(
        async (id) =>
          (await window.coc.app.snapshot()).archiveEntries.filter((e) => e.ownerId === id).map((e) => e.path),
        ids[0]!
      )
    for (const fmt of ['原始文件', '带图 DOC', '对话 DOC', 'TXT', 'PDF']) {
      const before = await files()
      await row.getByRole('button', { name: fmt, exact: true }).click()
      if (fmt !== '原始文件') await button(page, '保存导出文件').click()
      await expect(page.getByRole('status')).toContainText(fmt + ' 已保存')
      const created = (await files()).filter((f) => !before.includes(f))
      expect(created).toHaveLength(1)
      expect(created[0]!.startsWith(archive + path.sep)).toBeTruthy()
      expect(fs.statSync(created[0]!).size).toBeGreaterThan(0)
      await button(page, '查看文件').click()
      if (fmt !== 'PDF') await button(page, '关闭提示').click()
    }
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('files:export-record')
      ipcMain.handle('files:export-record', () => ({
        ok: false,
        error: { code: 'FILE', message: '演示目录不可写' }
      }))
    })
    await row.getByRole('button', { name: 'TXT', exact: true }).click()
    await button(page, '保存导出文件').click()
    await expect(page.locator('.notice')).toContainText('演示目录不可写')
    await expect(button(page, '查看文件')).toHaveCount(0)
  })
})

test('跨模组合成中途失败保留已生成文件的入口，全失败时不提供错误入口', async () => {
  await isolated(async (_app, page, archive) => {
    const parent = path.join(archive, '批量合成')
    fs.mkdirSync(parent, { recursive: true })
    fs.writeFileSync(path.join(parent, '公开航线乙'), '占用目标目录', { flag: 'wx' })
    const selected = page.getByRole('checkbox', { name: /^选择 / })
    for (let i = 0; i < 4; i++) await selected.nth(i).check()
    const combine = async () => {
      await button(page, '批量合成').click()
      await button(page, '导出 TXT').click()
    }
    await combine()
    const feedback = page.getByRole('status')
    await expect(feedback).toContainText('已保存 1 份')
    await expect(feedback).toContainText('未全部完成')
    const results = fs.readdirSync(path.join(parent, '公开航线甲'))
    expect(results.filter((f) => f.endsWith('.txt'))).toHaveLength(1)
    await button(page, '查看文件').click()
    await expect(feedback).toContainText('已保存 1 份')
    await button(page, '关闭提示').click()
    for (let n = 0; n < 4; n++) await selected.nth(n).setChecked(n >= 2)
    await combine()
    await expect(feedback).toBeVisible()
    await expect(feedback).not.toContainText('已保存')
    await expect(feedback.getByRole('button', { name: /查看文件/ })).toHaveCount(0)
  })
})

test('导图大纲的保存通知在查看器中可见且能定位实际 Markdown 文件', async () => {
  await isolated(async (_app, page, archive) => {
    await page.evaluate(
      async (file) => {
        await window.coc.resources.create({ kind: 'mindmap', title: '导出示例', path: file })
      },
      syntheticMindmap(path.dirname(archive))
    )
    await page.reload()
    await button(page, '资料汇总').click()
    await page.locator('.resource-tile').filter({ hasText: '导出示例' }).dblclick()
    await button(page, '导出大纲').click()
    await expect(page.locator('.notice.card-share-notice')).toContainText('大纲已导出')
    const saved = fs.readdirSync(archive).filter((f) => f.endsWith('.md'))
    expect(saved).toHaveLength(1)
    expect(fs.readFileSync(path.join(archive, saved[0]!), 'utf8')).toContain('调查员的线索')
    await button(page, '查看文件').click()
    await expect(page.locator('.notice.card-share-notice')).toContainText('大纲已导出')
  })
})
