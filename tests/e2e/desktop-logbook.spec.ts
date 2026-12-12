import { test, expect, _electron as electron, type Locator } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')

async function launchLogbook() {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'organize-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']), '--no-sandbox', '--user-data-dir=' + directory],
    cwd: root,
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: directory, TEMP: directory, TMP: directory }
  })
  return { app, directory }
}

test('QQ preview, roster, reading filters, restore and deletion use the packaged desktop bridge', async () => {
  const { app, directory } = await launchLogbook()
  const clue = String.raw`线索<img src="file://D:\QQ file\123\nt_qq\nt_data\Emoji\emoji-recv\2026-01\Ori\test.jpg" /><img src="file:///D:/nt_qq/nt_data/Emoji/marketface/42/abcdef"><img src="file:///D:/nt_qq/nt_data/Emoji/personal_emoji/Ori/anim.gif"><img src="file:///D:/nt_qq/nt_data/Pic/Ori/photo.webp">[图片]保留[表情]`
  const body = [
    '(55555001) 2026/01/01 19:01:01',
    '第一段',
    '第二段',
    '',
    '(55555001) 2026/01/01 19:01:10',
    clue,
    '',
    '访客(55555002) 2026/01/01 19:01:20',
    '',
    '',
    '访客(55555002) 2026/01/01 19:01:35',
    '最后一段',
    ''
  ].join('\n')
  try {
    const page = await mainWindow(app)
    await page.evaluate(async () => {
      await window.coc.modules.create({
        name: '公开团员名册',
        playStatus: 'running',
        kps: ['云舟'],
        pairs: [
          { pc: '青禾', pl: '星野' },
          { pc: '叶澄', pl: '月白' }
        ]
      })
    })
    await page.reload()
    const menu = page.getByRole('listbox')
    const option = (name: string) => menu.getByRole('option', { name, exact: true })
    async function openMenu(field: Locator) {
      await field.click()
      await expect(field).toHaveAttribute('aria-expanded', 'true')
      await expect(menu).toBeVisible()
      await expect(menu).toBeInViewport({ ratio: 0.99 })
      // 短窗口里也要能点到实际菜单两端，避免被上层对话框或滚动容器遮挡。
      await expect
        .poll(() =>
          menu.evaluate((list) => {
            const box = list.getBoundingClientRect()
            const x = box.left + box.width / 2
            return [box.top + 4, box.bottom - 4].every((y) => list.contains(document.elementFromPoint(x, y)))
          })
        )
        .toBe(true)
    }
    await page.getByRole('button', { name: '+ 添加场次', exact: true }).click()
    const create = page.getByRole('dialog', { name: '新增场次' })
    const moduleField = create.getByRole('combobox', { name: '所属模组', exact: true })
    await openMenu(moduleField)
    await option('公开团员名册').click()
    await expect(moduleField).toContainText('公开团员名册')
    await expect(menu).toBeHidden()
    await create.getByLabel('手动记录正文').fill(body)
    const format = create.getByRole('combobox', { name: '正文格式', exact: true })
    await expect(format).toContainText('自动识别')
    await openMenu(format)
    await expect(option('自动识别')).toHaveAttribute('aria-selected', 'true')
    await option('QQ 聊天记录').click()
    await expect(format).toContainText('QQ 聊天记录')
    await openMenu(format)
    await option('自动识别').click()
    await expect(format).toContainText('自动识别')
    await create.getByRole('button', { name: '预览正文' }).click()
    await expect(create.locator('.lb-speech')).toHaveCount(4)
    await create.getByRole('button', { name: '保存场次' }).click()
    await expect(create).toHaveCount(0)
    await page.locator('.row-actions').getByRole('button', { name: '编辑', exact: true }).click()
    const edit = page.getByRole('dialog', { name: '编辑场次' })
    await expect(edit.getByRole('combobox', { name: '所属模组', exact: true })).toBeDisabled()
    await edit.getByRole('button', { name: '关闭对话框' }).click()
    await expect(edit).toHaveCount(0)
    await page.getByRole('button', { name: '团员名册', exact: true }).click()
    const sheet = page.locator('.lb-dialog')
    await expect(sheet.locator('.lb-member')).toHaveCount(2)
    await expect(sheet).not.toContainText('55555001')
    await sheet.screenshot({ path: path.join(directory, 'roster.png') })
    await sheet
      .locator('.lb-member')
      .filter({ hasText: '未署名' })
      .getByRole('button', { name: '编辑' })
      .click()
    const nameInput = sheet.getByLabel('团内称呼')
    const names = sheet.getByRole('combobox', { name: '从模组或角色卡选择', exact: true })
    const role = sheet.getByRole('combobox', { name: '团内身份', exact: true })
    await expect(names).toContainText('选择已有名称')
    await nameInput.fill('待确认')
    await openMenu(names)
    await expect(menu.getByRole('option')).toHaveCount(5)
    const candidate = option('青禾')
    await candidate.hover()
    const radius = await menu.evaluate((list) => parseFloat(getComputedStyle(list).borderTopLeftRadius))
    expect(radius).toBeGreaterThanOrEqual(6)
    await expect(menu).not.toHaveCSS('box-shadow', 'none')
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
      }, theme)
      const panel = await sheet.evaluate((node) => getComputedStyle(node).backgroundColor)
      const highlight = await candidate.evaluate((node) =>
        getComputedStyle(node).getPropertyValue('--accent-soft').trim()
      )
      await expect(menu).toHaveCSS('background-color', panel)
      await expect(candidate).toHaveCSS('background-color', highlight)
      const dialogBox = (await sheet.boundingBox())!
      const menuBox = (await menu.boundingBox())!
      const y = Math.min(dialogBox.y, menuBox.y)
      await page.screenshot({
        path: path.join(directory, 'existing-name-' + theme + '.png'),
        clip: {
          x: dialogBox.x - 12,
          y: y - 12,
          width: dialogBox.width + 24,
          height: Math.max(dialogBox.y + dialogBox.height, menuBox.y + menuBox.height) - y + 24
        }
      })
    }
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light'
    })
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(sheet).toHaveAccessibleName('编辑团员')
    await expect(names).toBeFocused()
    await expect(nameInput).toHaveValue('待确认')
    await openMenu(names)
    await nameInput.click()
    await expect(menu).toBeHidden()
    await expect(sheet).toHaveAccessibleName('编辑团员')
    await expect(nameInput).toHaveValue('待确认')
    await openMenu(names)
    await candidate.click()
    await expect(menu).toBeHidden()
    await expect(nameInput).toHaveValue('青禾')
    await expect(names).toContainText('青禾')
    await openMenu(names)
    await expect(candidate).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await expect(nameInput).toHaveValue('云舟')
    await expect(menu).toBeHidden()
    await nameInput.fill('主持')
    await openMenu(role)
    await expect(option('骰子')).toHaveCount(1)
    await option('KP').click()
    await expect(role).toContainText('KP')
    await sheet.getByRole('button', { name: '保存称呼' }).click()
    await sheet.getByRole('button', { name: '确认应用' }).click()
    await expect(sheet).toHaveAccessibleName('团员名册')
    const members = sheet.locator('.lb-member')
    await expect(members.first().locator('strong')).toHaveText('主持')
    await expect(members.first().locator('.lb-tag')).toHaveText('KP')
    // 在短窗口中展开另一位团员的发言，验证连续保存后仍能从原处往下看。
    await sheet.evaluate((dialog) => {
      dialog.style.maxHeight = '320px'
    })
    await members.last().locator('summary').click()
    const pane = sheet.locator('.lb-body')
    const top = await pane.evaluate((body) => {
      body.scrollTop = body.scrollHeight
      return body.scrollTop
    })
    expect(top).toBeGreaterThan(0)
    const editLast = members.last().getByRole('button', { name: '编辑' })
    await editLast.click()
    await sheet.getByLabel('团内称呼').fill('调查员')
    await openMenu(role)
    await option('PL').click()
    await sheet.getByRole('button', { name: '保存称呼' }).click()
    await sheet.getByRole('button', { name: '取消' }).click()
    await expect(sheet.getByLabel('团内称呼')).toHaveValue('调查员')
    await expect(role).toContainText('PL')
    await sheet.getByRole('button', { name: '保存称呼' }).click()
    await sheet.getByRole('button', { name: '确认应用' }).click()
    await expect(sheet).toHaveAccessibleName('团员名册')
    await expect(members.last().locator('strong')).toHaveText('调查员')
    await expect(members.last().locator('.lb-tag')).toHaveText('PL')
    await expect(members.last().locator('details')).toHaveJSProperty('open', true)
    await expect(editLast).toBeFocused()
    await expect(pane).toHaveJSProperty('scrollTop', top)
    await sheet.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(sheet).toHaveCount(0)
    await page.locator('.record-name').first().click()
    const cards = page.locator('.log-preview article')
    await expect(cards).toHaveCount(3)
    await expect(cards.first().locator('strong')).toContainText('主持')
    await expect(cards.first().locator('p')).toHaveText('第一段\n第二段')
    await expect(cards.last().locator('strong')).toContainText('调查员')
    await page.getByRole('button', { name: '正文整理', exact: true }).click()
    await sheet.getByRole('button', { name: '本场团员' }).click()
    for (const [index, alias] of ['本场主持', '本场调查员'].entries()) {
      const member = members.nth(index)
      await member.getByRole('button', { name: '编辑' }).click()
      await sheet.getByLabel('团内称呼').fill(alias)
      await expect(sheet.getByLabel('同时应用到整个模组')).not.toBeChecked()
      await sheet.getByRole('button', { name: '保存称呼' }).click()
      await sheet.getByRole('button', { name: '确认应用' }).click()
      await expect(sheet).toHaveAccessibleName('本场团员')
      await expect(member.locator('strong')).toHaveText(alias)
    }
    await sheet.getByRole('button', { name: '返回' }).click()
    await expect(sheet).toHaveAccessibleName('正文整理')
    await sheet.getByRole('button', { name: '阅读设置' }).click()
    await sheet.getByLabel('隐藏时间').check()
    await expect(sheet.getByLabel('隐藏图片链接', { exact: true })).toHaveCount(0)
    await expect(sheet.getByLabel('隐藏表情包', { exact: true })).toHaveCount(0)
    await expect(sheet.getByText(/群通知.*撤回/)).toBeVisible()
    const media = sheet.getByRole('checkbox', { name: '隐藏图片和表情包', exact: true })
    await expect(media).not.toBeChecked()
    await expect(cards.nth(1).locator('p')).toHaveText(clue)
    await media.check()
    await expect(cards.nth(1).locator('p')).toHaveText('线索保留')
    await media.uncheck()
    await expect(cards.nth(1).locator('p')).toHaveText(clue)
    await media.check()
    await expect(cards.nth(1).locator('p')).toHaveText('线索保留')
    await sheet.getByLabel('合并同一团员的连续发言').check()
    await expect(cards.nth(1)).toHaveAttribute('data-continued', 'true')
    await sheet.screenshot({ path: path.join(directory, 'reading-options.png') })
    await sheet.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(cards.first().locator('strong')).toHaveText('本场主持')
    await expect(cards.last().locator('strong')).toHaveText('本场调查员')
    await expect(cards.nth(1).locator('p')).toHaveText('线索保留')
    await cards.nth(1).dblclick()
    const editor = page.getByRole('dialog', { name: '编辑正文', exact: true })
    await expect(editor.getByLabel('正文内容')).toHaveValue(clue)
    await editor.getByRole('button', { name: '删除此条' }).click()
    await page.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(cards).toHaveCount(2)
    await page.getByRole('button', { name: '正文整理', exact: true }).click()
    await sheet.getByRole('button', { name: '已删除的消息' }).click()
    await sheet.getByRole('button', { name: '恢复此条' }).click()
    await sheet.getByRole('button', { name: '确认应用' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(cards).toHaveCount(3)
    await expect(cards.nth(1)).toHaveText('线索保留')
    const saved = await page.evaluate(async () => (await window.coc.app.snapshot()).records[0]!)
    expect(saved.manualContent).toBe(body)
    expect(saved.rawContent!.messages).toHaveLength(4)
    expect(saved.rawContent!.messages[1]!.text).toBe(clue)
    expect(saved.rawContent!.messages.map((m) => m.displayName)).toEqual([
      '本场主持',
      '本场主持',
      '本场调查员',
      '本场调查员'
    ])

    // 另一个窗口先提交时不能沿用旧版本覆盖它，也不能丢弃未保存的团员草稿。
    await page.getByRole('button', { name: '正文整理', exact: true }).click()
    await sheet.getByRole('button', { name: '本场团员' }).click()
    await editLast.click()
    await sheet.getByLabel('团内称呼').fill('未保存草稿')
    await sheet.getByRole('button', { name: '保存称呼' }).click()
    await page.evaluate(async () => {
      const { moduleId, id, updatedAt } = (await window.coc.app.snapshot()).records[0]!
      await window.coc.records.organize(
        moduleId,
        id,
        { kind: 'rename', key: 'qq:55555002', name: '另一窗口', role: 'PL', scope: 'session' },
        [{ id, updatedAt }]
      )
    })
    await sheet.getByRole('button', { name: '确认应用' }).click()
    await expect(sheet.getByRole('alert')).toContainText('数据已变化')
    await sheet.getByRole('button', { name: '取消' }).click()
    await expect(sheet.getByLabel('团内称呼')).toHaveValue('未保存草稿')
    await sheet.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(sheet).toHaveCount(0)
    const current = await page.evaluate(async () => (await window.coc.app.snapshot()).records[0]!)
    expect(current.rawContent!.messages[3]!.displayName).toBe('另一窗口')
  } finally {
    await app.close()
  }
})

test('本场团员按原昵称同步身份，保留各场称呼和已有身份，同模组新导入也可沿用', async () => {
  const { app, directory } = await launchLogbook()
  try {
    const page = await mainWindow(app)
    const manualContent = [
      '云舟: 01-18 20:01:02',
      '夜雾渐散。',
      '青禾: 01-18 20:02:15',
      '我推开了门。',
      '星盘: 01-18 20:02:18',
      'D100=26'
    ].join('\n')
    const moduleId = await page.evaluate(async (content) => {
      const group = await window.coc.modules.create({ name: '雾港来信', playStatus: 'running' })
      const other = await window.coc.modules.create({ name: '远山别卷', playStatus: 'running' })
      for (const name of ['灯塔', '栈桥', '渡口']) {
        await window.coc.records.create({ moduleId: group.id, name, manualContent: content })
      }
      await window.coc.records.create({ moduleId: other.id, name: '山道', manualContent: content })
      return group.id
    }, manualContent)
    await page.reload()
    const sheet = page.locator('.lb-dialog')
    const members = sheet.locator('.lb-member')
    async function openRoster(name: string) {
      await page.getByRole('button', { name, exact: true }).click()
      await page.getByRole('button', { name: '正文整理', exact: true }).click()
      await sheet.getByRole('button', { name: '本场团员', exact: true }).click()
      await expect(sheet).toHaveAccessibleName('本场团员')
      await expect(members).toHaveCount(3)
    }
    async function closeRoster() {
      await sheet.getByRole('button', { name: '关闭', exact: true }).click()
      await page.getByRole('button', { name: '关闭对话框', exact: true }).click()
    }
    async function editMember(index: number, name: string, role?: string) {
      const member = members.nth(index)
      await expect(member).toContainText('仅有昵称')
      await member.getByRole('button', { name: '编辑', exact: true }).click()
      await sheet.getByLabel('团内称呼').fill(name)
      if (role) {
        await sheet.getByRole('combobox', { name: '团内身份', exact: true }).click()
        await page.getByRole('option', { name: role, exact: true }).click()
      }
      await sheet.getByRole('button', { name: '保存称呼' }).click()
      await sheet.getByRole('button', { name: '确认应用' }).click()
      await expect(sheet).toHaveAccessibleName('本场团员')
      await expect(member.locator('strong')).toHaveText(name)
      if (role) await expect(member.locator('.lb-tag')).toHaveText(role)
    }
    await openRoster('栈桥')
    await editMember(0, '守灯人')
    await editMember(1, '青禾', 'PL')
    await closeRoster()
    await openRoster('灯塔')
    await editMember(0, '讲述人', 'KP')
    await editMember(1, '青禾', 'PC')
    await editMember(2, '星盘', '骰子')
    const snapshot = () => page.evaluate(async () => (await window.coc.app.snapshot()).records)
    const before = await snapshot()
    const sync = sheet.getByRole('button', { name: '同步身份到手动场次', exact: true })
    await sync.click()
    await expect(sheet).toHaveAccessibleName('同步团员身份')
    await sheet.getByRole('button', { name: '返回', exact: true }).click()
    await expect(sheet).toHaveAccessibleName('本场团员')
    expect(await snapshot()).toEqual(before)
    await sync.click()
    await expect(sheet).toHaveAccessibleName('同步团员身份')
    const future = sheet.getByLabel('后续手动导入也沿用这些身份')
    await expect(future).not.toBeChecked()
    await future.check()
    await sheet.screenshot({ path: path.join(directory, 'role-sync.png') })
    await sheet.getByRole('button', { name: '确认同步', exact: true }).click()
    await expect(sheet).toHaveAccessibleName('本场团员')
    await expect(members.locator('strong')).toHaveText(['讲述人', '青禾', '星盘'])
    await closeRoster()

    // 重新读取持久化的设置，确保后来导入的场次也只继承身份。
    await page.reload()
    await page.evaluate(async (input) => window.coc.records.create(input), {
      moduleId,
      manualContent,
      name: '归航'
    })
    await page.reload()
    await openRoster('栈桥')
    await expect(members.locator('strong')).toHaveText(['守灯人', '青禾', '星盘'])
    await expect(members.locator('.lb-tag')).toHaveText(['KP', 'PL', '骰子'])
    await closeRoster()
    for (const name of ['渡口', '归航']) {
      await openRoster(name)
      await expect(members.locator('strong')).toHaveText(['云舟', '青禾', '星盘'])
      await expect(members.locator('.lb-tag')).toHaveText(['KP', 'PC', '骰子'])
      await closeRoster()
    }
    const after = await snapshot()
    for (const original of before) {
      const saved = after.find((record) => record.id === original.id)!
      if (original.moduleId !== moduleId) expect(saved).toEqual(original)
      expect(saved.manualContent).toBe(manualContent)
      expect(saved.rawContent!.messages.map(({ displayName, text }) => [displayName, text])).toEqual(
        original.rawContent!.messages.map(({ displayName, text }) => [displayName, text])
      )
    }
  } finally {
    await app.close()
  }
})
