import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const capture = (page: Page, file: string) =>
  page.screenshot({ path: test.info().outputPath(file), animations: 'disabled' })

function temporaryData() {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'visual-120b-'))
  fs.mkdirSync(path.join(directory, 'archive'))
  return directory
}

// 每次独立启动真实 Electron，只有同一用例的重启才复用其临时数据目录。
async function withDesktop(directory: string, run: (page: Page, app: ElectronApplication) => Promise<void>) {
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      '--user-data-dir=' + directory,
      ...(process.env.COC_E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
    ],
    cwd: root,
    env: {
      ...process.env,
      COC_E2E_BACKGROUND: '1',
      PORTABLE_EXECUTABLE_DIR: directory,
      TEMP: directory,
      TMP: directory
    }
  })
  try {
    const page = await mainWindow(app)
    await run(page, app)
  } finally {
    await app.close()
  }
}

async function rect(locator: Locator) {
  await expect(locator).toBeVisible()
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return {
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      height: r.height,
      width: r.width,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      radius: style.borderRadius,
      border: style.borderColor,
      background: style.backgroundColor
    }
  })
}

async function assertOneRow(targets: Locator[]) {
  const positions = await Promise.all(targets.map(rect))
  const first = positions[0]!
  for (const [i, p] of positions.entries()) {
    expect(Math.abs(first.top - p.top)).toBeLessThanOrEqual(1)
    expect(Math.abs(first.height - p.height)).toBeLessThanOrEqual(1)
    if (i) expect(p.left).toBeGreaterThan(positions[i - 1]!.right)
  }
  return positions
}

async function savedImage(page: Page, directory: string, ownerId: string, file: string) {
  const entry = await page.evaluate(
    async (id) =>
      (await window.coc.app.snapshot()).archiveEntries.find((e) => e.format === 'png' && e.ownerId === id),
    ownerId
  )
  expect(entry).toBeDefined()
  expect(path.dirname(entry!.path)).toBe(path.join(directory, 'archive'))
  const bytes = fs.readFileSync(entry!.path)
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry!.hash)
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(bytes.readUInt32BE(16)).toBe(2160)
  expect(bytes.readUInt32BE(20) % 2).toBe(0)
  fs.writeFileSync(test.info().outputPath(file), bytes)
  return bytes
}

test('已有角色的模组归属跨重启保持，零场次模组也计入调查员生涯', async () => {
  const dir = temporaryData()
  const cardName = '灯塔修复师'
  const played = '岛屿来信'
  const empty = '尚无场次的海湾'
  const findCard = (page: Page) => page.locator('article.character-card').filter({ hasText: cardName })
  const editor = (page: Page) => page.getByRole('dialog', { name: '调查员角色卡', exact: true })
  const check = (page: Page, name: string) => editor(page).getByRole('checkbox', { name, exact: true })
  async function list(page: Page) {
    await button(page, '调查员角色卡').click()
    const card = findCard(page)
    await expect(card).toBeVisible()
    return card
  }
  async function save(page: Page) {
    await button(editor(page), '保存').click()
    await expect(editor(page)).toHaveCount(0)
  }
  async function career(page: Page, count: string, image: string) {
    await button(findCard(page), '编辑角色卡 ' + cardName).click()
    await button(editor(page), '调查员生涯').click()
    await expect(editor(page)).toBeHidden()
    const panel = page.getByRole('region', { name: '跑团档案' })
    await expect(panel.getByRole('combobox', { name: '调查员', exact: true })).toContainText(cardName)
    await expect(panel.locator('article').filter({ hasText: cardName }).locator('small')).toHaveText(count)
    await capture(page, image)
    await button(panel, '关闭跑团档案').click()
    await expect(editor(page)).toBeVisible()
    await button(editor(page), '取消').click()
    await expect(editor(page)).toHaveCount(0)
    await expect(findCard(page)).toBeVisible()
  }
  await withDesktop(dir, async (page) => {
    await page.evaluate(
      async ({ archiveDirectory, cardName, played, empty }) => {
        await window.coc.settings.update({ archiveDirectory })
        const mod = await window.coc.modules.create({ name: played, playStatus: 'running' })
        await window.coc.records.create({
          moduleId: mod.id,
          name: '第一封信',
          manualContent: '密封的蜡印。',
          playDate: '2026-02-17'
        })
        await window.coc.modules.create({ name: empty, playStatus: 'running' })
        await window.coc.characters.create({ name: cardName, edition: 7 })
      },
      { archiveDirectory: path.join(dir, 'archive'), cardName, played, empty }
    )
    await page.reload()
    const card = await list(page)
    await expect(card.locator('.character-card-head')).toContainText('未关联模组')
    await expect(card.getByRole('button')).toHaveCount(1)
    await expect(button(card, '调查员生涯')).toHaveCount(0)
    await expect(card.getByRole('button', { name: /删除角色卡/ })).toHaveCount(0)
    await expect(card.locator('.module-remove, .character-card-actions')).toHaveCount(0)
    const title = await rect(button(card, '编辑角色卡 ' + cardName))
    const heading = await rect(card.locator('.character-card-heading'))
    expect(Math.abs(title.left - heading.left)).toBeLessThanOrEqual(2)
    expect(Math.abs(title.right - heading.right)).toBeLessThanOrEqual(2)
    expect((await rect(card.locator('.character-skills'))).top).toBeGreaterThan(
      (await rect(card.locator('.attribute-summary'))).bottom
    )
    await capture(page, 'character-actions.png')
    // 点击姓名以外的属性摘要也应进入编辑，且不会误触生涯或删除。
    const summary = await rect(card.locator('.attribute-summary'))
    await page.mouse.click((summary.left + summary.right) / 2, (summary.top + summary.bottom) / 2)
    await expect(editor(page)).toBeVisible()
    const dialog = editor(page)
    const life = button(dialog, '调查员生涯')
    const draw = button(dialog, '生成长图')
    const remove = button(dialog, '删除角色卡')
    const cancel = button(dialog, '取消')
    const submit = button(dialog, '保存')
    await expect(life).toHaveText('调查员生涯')
    await expect(remove).toHaveText('删除角色卡')
    await page.mouse.move(8, 8)
    const editions = dialog.locator('.character-edition-row .segmented')
    const [careerButton, drawButton] = await assertOneRow([life, draw, editions])
    expect(drawButton!.left - careerButton!.right).toBeLessThanOrEqual(16)
    const sameStyle = ['width', 'height', 'fontSize', 'fontWeight', 'radius', 'border', 'background'] as const
    for (const key of sameStyle) {
      expect(careerButton![key], key).toBe(drawButton![key])
    }
    const [danger, back, confirm] = await assertOneRow([remove, cancel, submit])
    const footer = await rect(dialog.locator('footer.modal-actions'))
    expect(danger!.left - footer.left).toBeGreaterThan(0)
    expect(danger!.left - footer.left).toBeLessThanOrEqual(28)
    expect(footer.right - confirm!.right).toBeLessThanOrEqual(28)
    expect(back!.left - danger!.right).toBeGreaterThan(40)
    expect([danger!.fontSize, back!.fontSize]).toEqual([confirm!.fontSize, confirm!.fontSize])
    expect(danger!.top).toBeGreaterThan(drawButton!.bottom)
    for (const control of [life, draw, remove, cancel, submit]) {
      expect(
        await control.evaluate((b) => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1)
      ).toBe(true)
    }
    await capture(page, 'character-editor-actions.png')
    await check(page, played).check()
    await check(page, empty).check()
    // 跳转再返回时，尚未保存的关联仍留在草稿，持久化内容只有明确保存才更新。
    await life.click()
    await expect(editor(page)).toBeHidden()
    await button(page, '关闭跑团档案').click()
    await expect(check(page, played)).toBeChecked()
    await expect(check(page, empty)).toBeChecked()
    expect(await page.evaluate(async () => (await window.coc.app.snapshot()).characters[0]!.moduleIds)).toEqual([])
    await save(page)
    for (const name of [played, empty]) await expect(card.locator('.character-card-head')).toContainText(name)
  })
  await withDesktop(dir, async (page) => {
    const card = await list(page)
    await career(page, '关联 2 个模组 · 1 场记录', 'career-two-modules.png')
    await card.locator('.character-card-main').click()
    await expect(check(page, played)).toBeChecked()
    await expect(check(page, empty)).toBeChecked()
    await check(page, played).uncheck()
    await save(page)
    await expect(card.locator('.character-card-head')).not.toContainText(played)
    await expect(card.locator('.character-card-head')).toContainText(empty)
    await card.locator('.character-card-main').click()
    await check(page, empty).uncheck()
    await button(editor(page), '取消').click()
    await expect(editor(page)).toHaveCount(0)
  })
  await withDesktop(dir, async (page) => {
    const card = await list(page)
    await career(page, '关联 1 个模组 · 0 场记录', 'career-linked-empty.png')
    await card.locator('.character-card-main').click()
    await expect(check(page, played)).not.toBeChecked()
    await expect(check(page, empty)).toBeChecked()
    await check(page, empty).uncheck()
    await save(page)
    await expect(card.locator('.character-card-head')).toContainText('未关联模组')
    await career(page, '关联 0 个模组 · 0 场记录', 'career-detached.png')
    const snapshot = await page.evaluate(async () => window.coc.app.snapshot())
    expect(snapshot.characters[0]!.moduleIds).toEqual([])
    expect(snapshot.characters[0]!.moduleId).toBeUndefined()
    expect(snapshot.records.map((r) => r.manualContent)).toEqual(['密封的蜡印。'])
  })
})

test('生成长图紧邻第七版，右下角归档提示允许查看和关闭，未保存草稿不写回角色', async () => {
  const dir = temporaryData()
  await withDesktop(dir, async (page) => {
    const id = await page.evaluate(
      async (archiveDirectory) => {
        await window.coc.settings.update({ archiveDirectory })
        return (await window.coc.characters.create({ name: '公开调查员', edition: 7 })).id
      },
      path.join(dir, 'archive')
    )
    await page.reload()
    await button(page, '调查员角色卡').click()
    await page.locator('.character-card-main').filter({ hasText: '公开调查员' }).click()
    const dialog = page.getByRole('dialog', { name: '调查员角色卡', exact: true })
    const draw = button(dialog, '生成长图')
    const edition = dialog.locator('.character-edition-row .segmented')
    const [image, group] = await assertOneRow([draw, edition])
    const seventh = await rect(button(edition, '第七版'))
    expect(image!.height).toBeGreaterThanOrEqual(38)
    expect(seventh.left - image!.right).toBeGreaterThan(0)
    expect(seventh.left - image!.right).toBeLessThanOrEqual(24)
    expect(
      Math.abs(group!.right - (await rect(dialog.locator('.character-edition-row'))).right)
    ).toBeLessThanOrEqual(2)
    await dialog.locator('.story-textarea').fill('夜色里，渡船正穿过薄雾。')
    await draw.click()
    const toast = dialog.getByRole('status').filter({ hasText: '长图已保存至归档目录' })
    await expect(toast).toBeVisible()
    await expect(toast).toHaveCSS('position', 'fixed')
    await expect
      .poll(() =>
        toast.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return Math.max(
            Math.abs(window.innerWidth - r.right - 18),
            Math.abs(window.innerHeight - r.bottom - 18)
          )
        })
      )
      .toBeLessThanOrEqual(2)
    const view = button(toast, '查看文件')
    const close = button(toast, '关闭提示')
    await expect(view).toBeEnabled()
    await expect(close).toBeEnabled()
    expect((await rect(view)).right).toBeLessThan((await rect(close)).left)
    // 只检查命中区域，不打开资源管理器。
    await view.click({ trial: true })
    await capture(page, 'character-image-feedback.png')
    await close.click()
    await expect(toast).toHaveCount(0)
    const png = await savedImage(page, dir, id, 'investigator.png')
    expect(png.readUInt32BE(20)).toBeGreaterThan(1200 * 2)
    await button(dialog, '取消').click()
    expect(await page.evaluate(async () => (await window.coc.app.snapshot()).characters[0]!.story)).toBe('')
  })
})

const night = [
  '青禾 2026-05-05 18:59:00',
  '.sc 0/1D6',
  '钟声 2026-05-05 18:59:01',
  '幕布慢慢升起，远处传来钟声。',
  '<青禾>的理智检定结果为 D100=5/70【成功】',
  '理智变化: 70 => 68 (扣除2点)',
  '青禾 2026-05-05 18:59:02',
  '.rh',
  '钟声 2026-05-05 18:59:03',
  '来自群 测试房间（123456789） D100=100/35【失败】',
  '青禾 2026-05-05 18:59:04',
  '[CQ:reply,id=5000000001]这里还有一封信。'
].join('\n')

test('阅读布局六个选项同排，沉浸保留指令、应用桌规、隐藏暗骰来源，原文可切回', async () => {
  const dir = temporaryData()
  await withDesktop(dir, async (page) => {
    await page.evaluate(async (body) => {
      const mod = await window.coc.modules.create({ name: '公开阅读样例', playStatus: 'running' })
      await window.coc.records.create({
        moduleId: mod.id,
        name: '黄昏来信',
        manualContent: body,
        manualFormat: 'qq'
      })
    }, night)
    await page.reload()
    await button(page, '黄昏来信').click()
    await button(page, '排版与阅读').click()
    const panel = page.getByRole('dialog', { name: '排版与阅读', exact: true })
    const row = (labels: string[]) => assertOneRow(labels.map((label) => button(panel, label)))
    await expect(button(panel, '检定复盘')).toHaveCount(0)
    await row(['卡片', '紧凑', '小说', '跟随应用', '暖纸', '夜读'])
    await row(['原始记录', '跑团阅读', '沉浸阅读'])
    await row(['跟随全局', '本模组沿用', '完成'])
    expect(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
    await button(panel, '紧凑').click()
    await button(panel, '暖纸').click()
    await button(panel, '沉浸阅读').click()
    await expect(button(panel, '紧凑')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(panel, '暖纸')).toHaveAttribute('aria-pressed', 'true')
    const simplify = panel.getByRole('checkbox', { name: '简化判定描述', exact: true })
    await expect(simplify).toBeChecked()
    await capture(page, 'reading-layout.png')
    await button(panel, '完成').click()
    const body = page.locator('.log-preview')
    await expect(body).toContainText('.sc 0/1D6')
    await expect(body).toContainText('D100=5/70（大成功）')
    await expect(body).toContainText('理智 70 → 68')
    await expect(body).toContainText('.rh')
    await expect(body).toContainText('D100=100')
    await expect(body).toContainText('这里还有一封信。')
    await expect(body).not.toContainText(/幕布慢慢升起|测试房间|123456789|100\/35|CQ:reply/)
    await capture(page, 'reading-immersive.png')
    await button(page, '排版与阅读').click()
    await simplify.uncheck()
    await button(panel, '完成').click()
    await expect(body).toContainText('幕布慢慢升起')
    await expect(body).toContainText('D100=5/70【成功】')
    await expect(body).toContainText('D100=100/35【失败】')
    expect(await page.evaluate(async () => (await window.coc.app.snapshot()).records[0]!.manualContent)).toBe(
      night
    )
  })
})

test('年度多模组预览与实际长图展示状态和本年场数，未开始、跨年、暗骰不混入统计', async () => {
  const dir = temporaryData()
  await withDesktop(dir, async (page) => {
    const running = '海湾回声'
    const finished = '旧信封与雪夜的无名车站'
    const waiting = '未开的剧本'
    await page.evaluate(
      async ({ archiveDirectory, running, finished, waiting, night }) => {
        await window.coc.settings.update({ archiveDirectory })
        const a = await window.coc.modules.create({ name: running, playStatus: 'running' })
        const b = await window.coc.modules.create({ name: finished, playStatus: 'finished' })
        const c = await window.coc.modules.create({ name: waiting, playStatus: 'not_started' })
        await window.coc.records.create({
          moduleId: a.id,
          playDate: '2026-05-05',
          manualContent: night,
          manualFormat: 'qq'
        })
        await window.coc.records.create({
          moduleId: a.id,
          playDate: '2026-05-09',
          manualContent: 'D100=36/70 成功'
        })
        await window.coc.records.create({
          moduleId: b.id,
          playDate: '2026-02-10',
          manualContent: 'D100=96/99 成功'
        })
        await window.coc.records.create({
          moduleId: b.id,
          playDate: '2025-12-05',
          manualContent: 'D100=1/65 大成功'
        })
        await window.coc.records.create({
          moduleId: c.id,
          playDate: '2026-04-02',
          manualContent: 'D100=3/60 大成功'
        })
      },
      { archiveDirectory: path.join(dir, 'archive'), running, finished, waiting, night }
    )
    await page.reload()
    await button(page, '跑团档案').click()
    const panel = page.getByRole('region', { name: '跑团档案' })
    await button(panel, '跑团报告').click()
    const scope = panel.locator('.annual-scope')
    await scope.locator('summary').click()
    await expect(scope.getByRole('checkbox', { name: waiting })).toHaveCount(0)
    for (const name of [running, finished])
      await expect(scope.getByRole('checkbox', { name, exact: true })).toBeChecked()
    await scope.locator('summary').click()
    const year = panel.getByRole('combobox', { name: '年份', exact: true })
    await year.click()
    await page.getByRole('option', { name: '2026', exact: true }).click()
    await button(panel, '生成报告').click()
    const report = panel.locator('.annual-preview')
    const title = report.locator('h3')
    await expect(title).toHaveText('跑团报告 · 2026 年')
    const titleSize = await title.evaluate((el) => getComputedStyle(el).fontSize)
    await expect(title.locator('span')).toHaveCSS('font-size', titleSize)
    await expect(report.locator('.annual-row')).toHaveCount(2)
    for (const [name, status, count] of [
      [running, '进行中', '2 场'],
      [finished, '已结团', '1 场']
    ] as const) {
      const row = report.locator('.annual-row').filter({ hasText: name })
      await expect(row.locator('strong')).toHaveText(name)
      await expect(row.locator('strong')).toHaveCSS('font-weight', '700')
      await expect(row.locator('span')).toHaveText([status, count])
      const badge = await rect(row.locator('span').first())
      expect(badge.left).toBeGreaterThan((await rect(row.locator('strong'))).right)
      expect(badge.right).toBeLessThan((await rect(row.locator('span').last())).left)
    }
    await expect(report).not.toContainText(/未开的剧本|非指令发言|未判定|缺少正文|日期不详|个模组|号码已隐藏/)
    await expect(report.locator('.annual-rule')).toContainText('1–5 大成功 · 96–100 大失败')
    await expect(report).toContainText('共 3 场 · 3 次 D100 明骰')
    await expect(report.locator('.annual-score')).toHaveText(
      /大成功\s*1 次\s*33\.3%\s*大失败\s*1 次\s*33\.3%/
    )
    await expect(report.locator('.annual-grades')).not.toContainText('·')
    await expect(report.locator('.annual-divider')).toBeVisible()
    await expect(report.locator('.annual-normal b')).toHaveText(['成功 1 次', '失败 0 次'])
    await expect(report.locator('.annual-normal span')).toHaveText(['33.3%', '0.0%'])
    await expect(report).toContainText('发言最多的人员')
    await expect(report.locator('.annual-peak .annual-stat-value')).toHaveText('2026年5月 · 2 场')
    const scores = report.locator('.annual-score b')
    const [good, bad] = await assertOneRow([scores.first(), scores.last()])
    expect(good!.background).not.toBe(bad!.background)
    expect(await report.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await report.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await capture(page, 'annual-report-window.png')
    await report.screenshot({ path: test.info().outputPath('annual-preview.png'), animations: 'disabled' })
    await button(report, '保存报告长图').click()
    const feedback = page.locator('.notice.card-share-notice').filter({ hasText: '长图已保存至归档目录' })
    await expect(feedback).toBeVisible()
    await expect(feedback).toHaveCSS('position', 'fixed')
    await expect(panel.locator('.jr-feedback')).toHaveCount(0)
    await expect.poll(() => feedback.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return Math.max(Math.abs(innerWidth - r.right - 18), Math.abs(innerHeight - r.bottom - 18))
    })).toBeLessThanOrEqual(2)
    const view = button(feedback, '查看文件')
    const closeNotice = button(feedback, '关闭提示')
    expect((await rect(view)).right).toBeLessThan((await rect(closeNotice)).left)
    await capture(page, 'annual-report-feedback.png')
    // COC_E2E_BACKGROUND validates the target without opening Explorer.
    await view.click()
    await closeNotice.click()
    await expect(feedback).toHaveCount(0)
    const png = await savedImage(page, dir, 'long-image', 'annual-report.png')
    expect(png.toString('ascii', 37, 41)).toBe('tEXt')
    const archive = path.join(dir, 'archive')
    const annualFile = fs.readdirSync(archive).find((name) => /^\d{8}-COC-跑团报告 · 2026 年-全桌\.png$/.test(name))
    expect(annualFile).toBeDefined()
    await button(report, '保存报告长图').click()
    await expect(feedback).toBeVisible()
    const next = path.join(archive, annualFile!.replace('.png', ' (2).png'))
    expect(fs.readFileSync(next).equals(png)).toBe(true)
    // Exercise the real missing-file fallback. The first PNG stays in place, so this also tests targeting the latest one.
    fs.renameSync(next, next + '.moved')
    try {
      await view.click()
      await expect(page.locator('.notice.card-share-notice')).toContainText('无法定位文件，请查看归档目录。')
      await expect(view).toHaveCount(0)
    } finally {
      fs.renameSync(next + '.moved', next)
    }
    // 回读归档文件，在实际像素中分别检查状态标识和并排的两个重点色块。
    const counts = await page.evaluate(async (source) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(source), (c) => c.charCodeAt(0))], { type: 'image/png' })
      )
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const result = { running: 0, finished: 0, success: 0, failure: 0 }
      for (let i = 0; i < data.length; i += 4) {
        const x = (i / 4) % canvas.width
        const rgb = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
        if (x > canvas.width / 2 && rgb === 0xfff2d8) result.running++
        if (x > canvas.width / 2 && rgb === 0xe2f6ec) result.finished++
        if (x < canvas.width / 2 && rgb === 0xe2f6ec) result.success++
        if (x > canvas.width / 2 && rgb === 0xffebf0) result.failure++
      }
      return result
    }, png.toString('base64'))
    const areaScale = 2 ** 2
    expect(counts.running).toBeGreaterThan(2000 * areaScale)
    expect(counts.finished).toBeGreaterThan(2000 * areaScale)
    expect(counts.success).toBeGreaterThan(24000 * areaScale)
    expect(counts.failure).toBeGreaterThan(24000 * areaScale)
  })
})

test('沉浸目录跳转只滚动正文，标题关闭键与退出按钮保持完整可点', async () => {
  await withDesktop(temporaryData(), async (page, app) => {
    await page.evaluate(async () => {
      const m = await window.coc.modules.create({ name: '沿岸记录', playStatus: 'running' })
      await window.coc.records.create({
        moduleId: m.id,
        name: '灯塔夜话',
        manualFormat: 'plain',
        manualContent: Array.from({ length: 130 }, (_, i) => '第' + (i + 1) + '盏灯还亮着。').join('\n')
      })
    })
    await page.reload()
    await button(page, '灯塔夜话').click()
    await button(page, '沉浸').click()
    for (const [w, h] of [[1440, 900], [960, 640]] as const) {
      await app.evaluate(({ BrowserWindow }, [width, height]) => {
        const win = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('/renderer/index.html'))!
        if (win.isVisible()) throw new Error('必须在后台运行')
        win.setSize(width, height)
      }, [w, h] as [number, number])
      await button(page, '目录').click()
      await page.getByRole('dialog', { name: '目录' }).getByRole('button', { name: /第 101 条/ }).click()
      const line = page.locator('.log-preview [data-message-index="100"]')
      await expect(line).toContainText('第101盏灯还亮着。')
      await expect(line).toBeInViewport()
      const modal = page.getByRole('dialog', { name: '灯塔夜话', exact: true })
      const close = button(modal, '关闭对话框')
      const geometry = await close.evaluate((b) => {
        const container = b.closest('.modal')!
        const box = container.getBoundingClientRect()
        const outer = container.querySelector('.modal-rounded-scroll__viewport')!
        const main = container.querySelector('.log-preview')!
        const row = container.querySelector('.rc-exit')!.getBoundingClientRect()
        const rect = b.getBoundingClientRect()
        const xs = [rect.x + 3, rect.x + rect.width / 2, rect.right - 3]
        const ys = [rect.y + 3, rect.y + rect.height / 2, rect.bottom - 3]
        return {
          left: box.x,
          right: innerWidth - box.right,
          extra: outer.scrollHeight - outer.clientHeight,
          scrolled: outer.scrollTop + container.scrollTop,
          reading: main.scrollTop,
          gap: row.top - rect.bottom,
          covered: xs.some(x => ys.some(y => !b.contains(document.elementFromPoint(x, y))))
        }
      })
      expect(Math.min(geometry.left, geometry.right)).toBeGreaterThanOrEqual(29)
      expect(Math.abs(geometry.left - geometry.right)).toBeLessThanOrEqual(1)
      expect(geometry.extra).toBeLessThanOrEqual(1)
      expect(geometry.scrolled).toBe(0)
      expect(geometry.reading).toBeGreaterThan(0)
      expect(geometry.gap).toBeGreaterThan(0)
      expect(geometry.covered).toBe(false)
      await capture(page, 'immersive-navigation-' + w + '.png')
    }
    const close = button(page, '关闭对话框')
    const bounds = (await close.boundingBox())!
    await close.click({ position: { x: bounds.width / 2, y: bounds.height - 3 } })
    await expect(page.locator('.log-preview')).toHaveCount(0)
  })
})

test('查看生涯期间角色卡被更新，删除保留草稿，重新打开能看到新版本', async () => {
  const dir = temporaryData()
  await withDesktop(dir, async (page) => {
    await page.evaluate(async (archiveDirectory) => {
      await window.coc.settings.update({ archiveDirectory })
      await window.coc.characters.create({ edition: 7, name: '观测员' })
    }, path.join(dir, 'archive'))
    await page.reload()
    await button(page, '调查员角色卡').click()
    const edit = button(page, '编辑角色卡 观测员')
    await edit.click()
    const editor = page.getByRole('dialog', { name: '调查员角色卡', exact: true })
    const field = editor.getByLabel('职业', { exact: true })
    await field.fill('尚未提交的草稿')
    await button(editor, '调查员生涯').click()
    const panel = page.getByRole('region', { name: '跑团档案' })
    await expect(panel).toBeVisible()
    const saved = await page.evaluate(async () => {
      const [card] = (await window.coc.app.snapshot()).characters
      if (!card) throw new Error('Missing test card')
      card.basic.occupation = '已保存的新职业'
      return window.coc.characters.update(card.id, card, card.updatedAt)
    })
    await button(panel, '关闭跑团档案').click()
    await expect(field).toHaveValue('尚未提交的草稿')
    await button(editor, '删除角色卡').click()
    await button(page.getByRole('dialog', { name: '删除角色卡', exact: true }), '确认删除').click()
    await expect(editor.getByRole('alert')).toContainText('角色卡已有更新')
    await expect(field).toHaveValue('尚未提交的草稿')
    expect(await page.evaluate(async () => (await window.coc.app.snapshot()).characters)).toEqual([saved])
    await button(editor, '取消').click()
    await edit.click()
    await expect(field).toHaveValue('已保存的新职业')
  })
})
