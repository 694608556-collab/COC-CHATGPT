import { expect, test, type Page } from '@playwright/test'
import { expandModules } from './helpers'

const qq = [
  '(234567) 2026/01/02 13:00:00',
  '星空',
  '第二段[动画表情]',
  '',
  '(234567) 2026/01/02 13:00:15',
  '保留后半段',
  '',
  '甲(345678) 2026/01/02 13:01:30',
  '',
  '',
  '示例乙(456789) 2026/01/02 13:02:10',
  '线索[图片]保留',
  ''
].join('\n')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

const combo = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })

async function openMenu(page: Page, label: string) {
  const trigger = combo(page, label)
  await expect(trigger).not.toHaveJSProperty('tagName', 'SELECT')
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const menu = page.getByRole('listbox')
  await expect(menu).toBeVisible()
  return menu
}

async function choose(page: Page, label: string, choice: string) {
  const menu = await openMenu(page, label)
  await menu.getByRole('option', { name: choice, exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(combo(page, label)).toHaveAttribute('aria-expanded', 'false')
  await expect(combo(page, label)).toContainText(choice)
}

async function open(page: Page, text = qq, count = 4, candidates: string[] = []) {
  page.on('dialog', (dialog) => dialog.accept())
  await page.addLocatorHandler(page.locator('.confirm-dialog'), async (dialog) => {
    await dialog.getByRole('button', { name: '确认', exact: true }).click()
  })
  await page.goto('/')
  await page.evaluate((platform) => {
    document.documentElement.dataset.platform = platform
  }, process.env.COC_E2E_PLATFORM ?? 'ios')
  await button(page, '选择并确认保存位置').click()
  await button(page, '新增模组').click()
  await page.getByLabel('模组名称', { exact: true }).fill('公开团员名册')
  for (const [i, name] of candidates.entries()) {
    await page.getByRole('button', { name: /添加 KP$/ }).click()
    await page.getByLabel('KP' + (i + 1), { exact: true }).fill(name)
  }
  await button(page, '保存修改').click()
  await expandModules(page)
  await button(page, '新增手动场次').click()
  await page.getByLabel('手动正文', { exact: true }).fill(text)
  if (count === 0) {
    await expect(page.locator('.lb-preview')).toContainText('保留普通文本及原有换行')
    await button(page, '保存修改').click()
    await expect(page.locator('.record-card')).toHaveCount(1)
    return
  }
  await expect(page.locator('.lb-preview')).toContainText(`${count} 条发言`)
  await button(page, '预览正文').click()
  await expect(page.locator('.lb-speech')).toHaveCount(count)
  await page.locator('.lb-preview').screenshot({ path: test.info().outputPath('manual-preview.png') })
  await button(page, '保存修改').click()
  await expect(page.locator('.record-card')).toHaveCount(1)
}

test('手动导入、名册改称呼、阅读过滤与合并、分条删除、重开恢复', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await button(page, '团员名册').click()
  await page.locator('.lb-dialog').screenshot({ path: test.info().outputPath('roster.png') })
  await page
    .locator('.lb-member')
    .filter({ hasText: '未署名' })
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  await page.getByLabel('团内称呼', { exact: true }).fill('测试甲')
  await choose(page, '团内身份', '骰子')
  await button(page, '保存称呼').click()
  await button(page, '确认应用').click()
  const roster = page.getByRole('dialog', { name: '团员名册', exact: true })
  await expect(roster.locator('.lb-member').filter({ hasText: '测试甲' })).toContainText('骰子')
  await roster
    .locator('.lb-member')
    .filter({ hasText: '示例乙' })
    .getByRole('button', { name: '编辑' })
    .click()
  await page.getByLabel('团内称呼', { exact: true }).fill('测试乙')
  await button(page, '保存称呼').click()
  await button(page, '确认应用').click()
  await expect(roster.locator('.lb-member strong')).toHaveText(['测试甲', '甲', '测试乙'])
  await roster.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('.lb-dialog')).toHaveCount(0)
  await page.locator('.record-card').click()
  await expect(page.locator('.message')).toHaveCount(3)
  await expect(page.locator('.message header').first()).toContainText('测试甲')
  await expect(page.locator('.message header').last()).toContainText('测试乙')
  await expect(page.locator('.message p').first()).toHaveText('星空\n第二段[动画表情]')
  await button(page, '正文整理').click()
  await page.locator('.lb-dialog').screenshot({ path: test.info().outputPath('tools.png') })
  await button(page, '阅读设置').click()
  const tools = page.locator('.lb-dialog')
  await expect(tools.getByLabel('隐藏图片链接', { exact: true })).toHaveCount(0)
  await expect(tools.getByLabel('隐藏表情包', { exact: true })).toHaveCount(0)
  await expect(tools.getByText(/群通知.*撤回/)).toBeVisible()
  for (const label of ['隐藏时间', '隐藏图片和表情包', '合并同一团员的连续发言'])
    await tools.getByLabel(label, { exact: true }).check()
  await expect(tools.getByLabel('隐藏空白消息', { exact: true })).toBeChecked()
  await tools.screenshot({ path: test.info().outputPath('reading-options.png') })
  await page.setViewportSize({ width: 820, height: 1180 })
  await tools.getByRole('button', { name: '关闭', exact: true }).click()
  // 骰子结果应各自保留独立卡片，改为 KP 后普通连续发言合并。
  await expect(page.locator('.message')).toHaveCount(3)
  await expect(page.locator('.message-group')).toHaveCount(0)
  await button(page, '正文整理').click()
  await button(page, '本场团员').click()
  const named = page.locator('.lb-member').filter({ hasText: '测试甲' })
  await expect(named).toContainText('骰子')
  await named.getByRole('button', { name: '编辑', exact: true }).click()
  await choose(page, '团内身份', 'KP')
  await button(page, '保存称呼').click()
  await button(page, '确认应用').click()
  await expect(page.getByRole('dialog', { name: '本场团员', exact: true })).toBeVisible()
  await expect(named.locator('.lb-tag')).toHaveText('KP')
  await tools.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('.message')).toHaveCount(2)
  await expect(page.locator('.message-group .message-part')).toHaveCount(2)
  await expect(page.locator('.message-group header')).toHaveText('测试甲')
  await expect(page.locator('.message p').first()).toHaveText('星空\n第二段')
  await expect(page.locator('.message p').last()).toHaveText('线索保留')
  await page.locator('.message-part').last().dblclick()
  await expect(page.getByRole('textbox', { name: '正文内容', exact: true })).toHaveValue('保留后半段')
  await button(page, '删除此条').click()
  await expect(page.locator('.messages')).not.toContainText('保留后半段')
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  await expect(page.locator('.messages')).not.toContainText('保留后半段')
  await button(page, '正文整理').click()
  await button(page, '已删除的消息').click()
  await expect(tools).toContainText('保留后半段')
  await button(page, '恢复此条').click()
  await button(page, '确认应用').click()
  await expect(page.locator('.message-part').last()).toContainText('保留后半段')
  await expect(page.locator('.message p').first()).toHaveText('星空\n第二段')
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('已有名称和团内身份下拉沿用主题，窄屏可选末项，收起菜单不会丢失编辑', async ({ page }, info) => {
  const names = ['雾港', '北辰', '白鹭', '晨星', '流萤', '云杉', '小满', '海棠', '青岚']
  await open(page, qq, 4, names)
  await page.setViewportSize({ width: 320, height: 680 })
  const editor = page.getByRole('dialog', { name: '编辑团员', exact: true })
  const field = page.getByLabel('团内称呼', { exact: true })
  async function edit(name: string) {
    await button(page, '团员名册').click()
    await page
      .locator('.lb-member')
      .filter({ hasText: name })
      .getByRole('button', { name: '编辑', exact: true })
      .click()
    await expect(editor).toBeVisible()
  }
  async function inspectMenu(label: string, screenshot: string) {
    const menu = await openMenu(page, label)
    await expect(menu).toBeInViewport({ ratio: 0.99 })
    // 视口范围内的菜单仍可能被弹窗的滚动区或遮罩裁掉，实际命中上下两端才算可用。
    await expect
      .poll(() =>
        menu.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            [rect.top + 12, rect.bottom - 12].every((y) =>
              el.contains(document.elementFromPoint(rect.left + rect.width / 2, y))
            )
          )
        })
      )
      .toBe(true)
    const panelColor = await editor.evaluate((el) => getComputedStyle(el).backgroundColor)
    await expect(menu).toHaveCSS('background-color', panelColor)
    const radius = await menu.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius))
    expect(radius).toBeGreaterThan(0)
    await page.screenshot({ path: info.outputPath(screenshot) })
    return menu
  }

  await edit('示例乙')
  const source = '从模组或角色卡选择'
  await field.fill('待选称呼')
  await expect(combo(page, source)).toContainText('选择已有名称')
  const menu = await inspectMenu(source, 'dropdown-names-light.png')
  await expect(menu.getByRole('option')).toHaveCount(names.length)
  await expect(menu.getByRole('option', { name: '选择已有名称', exact: true })).toHaveCount(0)
  await expect(menu.getByRole('option', { name: '雾港', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(editor).toBeVisible()
  await expect(field).toHaveValue('待选称呼')
  await openMenu(page, source)
  await menu.getByRole('option', { name: '青岚', exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(field).toHaveValue('青岚')
  await expect(combo(page, source)).toContainText('青岚')
  await choose(page, '团内身份', 'KP')
  await button(page, '保存称呼').click()
  await button(page, '确认应用').click()
  const roster = page.getByRole('dialog', { name: '团员名册', exact: true })
  await expect(roster.locator('.lb-member').filter({ hasText: '青岚' }).locator('.lb-tag')).toHaveText('KP')
  await roster.getByRole('button', { name: '关闭', exact: true }).click()
  await button(page, '数据与设置').click()
  await button(page, '深色模式').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await button(page, '跑团记录').click()
  await expandModules(page)
  await edit('青岚')
  const roles = await inspectMenu('团内身份', 'dropdown-role-dark.png')
  await expect(roles.getByRole('option', { name: '暂不设置', exact: true })).toHaveCount(1)
  const kp = roles.getByRole('option', { name: 'KP', exact: true })
  await expect(kp).toHaveAttribute('aria-selected', 'true')
  await expect(kp).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.mouse.click(4, 4)
  await expect(roles).toBeHidden()
  await expect(editor).toBeVisible()
  await expect(field).toHaveValue('青岚')
  await expect(combo(page, '团内身份')).toContainText('KP')
})

test('本场团员连续修改两位仅有昵称的团员，保留名册滚动位置，重开后两次修改都生效', async ({ page }) => {
  const entries = Array.from({ length: 10 }, (_, i) => `团员${i}: 01-18 20:14:0${i}\n线索${i}\n`)
  await open(page, entries.join('\n'), entries.length)
  await page.locator('.record-card').click()
  await button(page, '正文整理').click()
  await button(page, '本场团员').click()
  const roster = page.getByRole('dialog', { name: '本场团员', exact: true })
  const pane = roster.locator('.lb-body')
  const member = (name: string) => roster.locator('.lb-member').filter({ hasText: name })
  await expect(roster.locator('.lb-member')).toHaveCount(entries.length)
  await member('团员8').locator('summary').click()
  await expect(member('团员8').locator('details p')).toBeVisible()
  await member('团员9').scrollIntoViewIfNeeded()
  const position = await pane.evaluate((el) => el.scrollTop)
  expect(position).toBeGreaterThan(0)
  for (const [oldName, newName, role] of [
    ['团员8', '调查员甲', 'PL'],
    ['团员9', '主持人乙', 'KP']
  ] as const) {
    await member(oldName).getByRole('button', { name: '编辑', exact: true }).click()
    const nameField = page.getByLabel('团内称呼', { exact: true })
    await nameField.fill(newName)
    await choose(page, '团内身份', role)
    await button(page, '保存称呼').click()
    if (oldName === '团员8') {
      await page.getByRole('dialog', { name: '确认操作' }).getByRole('button', { name: '取消' }).click()
      await expect(nameField).toHaveValue(newName)
      await expect(combo(page, '团内身份')).toContainText(role)
      await button(page, '保存称呼').click()
    }
    await button(page, '确认应用').click()
    await expect(member(newName).locator('.lb-tag')).toHaveText(role)
    await expect(member(newName).getByRole('button', { name: '编辑', exact: true })).toBeFocused()
    await expect(member('调查员甲').locator('details p')).toBeVisible()
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(position)
  }
  await expect(member('调查员甲')).toBeVisible()
  await roster.getByRole('button', { name: '关闭', exact: true }).click()
  const headers = page.locator('.message header')
  await expect(headers.nth(8)).toContainText('调查员甲')
  await expect(headers.nth(9)).toContainText('主持人乙')
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  await expect(headers.nth(8)).toContainText('调查员甲')
  await expect(headers.nth(9)).toContainText('主持人乙')
})

test('本场团员按原始昵称向全部手动场次同步身份，保留称呼和已有身份，重开后可继续沿用', async ({
  page
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const transcript = (hint: string) =>
    ['乘风: 01-18 20:14:01', hint, '', '小满: 01-18 20:14:02', '寻找线索'].join('\n')
  await open(page, transcript('起点'), 2)
  const cards = page.locator('.record-card')
  const source = await cards.getAttribute('data-record-id')
  expect(source).toBeTruthy()
  const roster = page.getByRole('dialog', { name: '本场团员', exact: true })
  const member = (name: string) =>
    roster.locator('.lb-member').filter({ has: page.getByText(name, { exact: true }) })
  async function add(name: string) {
    await button(page, '新增手动场次').click()
    await page.getByLabel('场次名称', { exact: true }).fill(name)
    await page.getByLabel('手动正文', { exact: true }).fill(transcript(name))
    await expect(page.locator('.lb-preview')).toContainText('2 条发言')
    await button(page, '保存修改').click()
    await expect(cards.filter({ hasText: name })).toBeVisible()
  }
  async function enter(name?: string) {
    const card = name
      ? cards.filter({ hasText: name })
      : page.locator('.record-card[data-record-id="' + source + '"]')
    await card.click()
    await expect(page.locator('.message p')).toHaveText([name ?? '起点', '寻找线索'])
    await button(page, '正文整理').click()
    await button(page, '本场团员').click()
    await expect(roster).toBeVisible()
  }
  async function leave() {
    await roster.getByRole('button', { name: '关闭', exact: true }).click()
    await button(page, '返回场次').click()
    await expandModules(page)
  }
  async function save(name: string, alias: string, role?: string) {
    await member(name).getByRole('button', { name: '编辑', exact: true }).click()
    await page.getByLabel('团内称呼', { exact: true }).fill(alias)
    if (role) await choose(page, '团内身份', role)
    await button(page, '保存称呼').click()
    await button(page, '确认应用').click()
    await expect(member(alias)).toBeVisible()
    if (role) await expect(member(alias).locator('.lb-tag')).toHaveText(role)
    else await expect(member(alias).locator('.lb-tag')).toHaveCount(0)
  }

  await add('沿岸调查')
  await add('灯塔调查')
  await enter('沿岸调查')
  await save('乘风', '旅人')
  await save('小满', '小满', 'PL')
  await leave()
  await enter()
  await save('乘风', '守秘人', 'KP')
  await save('小满', '小满', 'PC')
  await roster.getByRole('button', { name: '同步身份到手动场次', exact: true }).click()
  const sync = page.getByRole('dialog', { name: '同步团员身份', exact: true })
  await expect(sync).toBeVisible()
  await expect(sync).toContainText('KP')
  await expect(sync).toContainText('PC')
  const future = sync.getByRole('checkbox', { name: /后续手动导入也沿用这些身份/ })
  await expect(future).not.toBeChecked()
  await future.check()
  await expect.poll(() => sync.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath('role-sync.png') })
  await sync.getByRole('button', { name: '确认同步', exact: true }).click()
  await expect(roster).toBeVisible()
  await expect(member('守秘人').locator('.lb-tag')).toHaveText('KP')
  await expect(member('小满').locator('.lb-tag')).toHaveText('PC')
  await page.reload()
  await expandModules(page)
  await enter('沿岸调查')
  await expect(member('旅人').locator('.lb-tag')).toHaveText('KP')
  await expect(member('小满').locator('.lb-tag')).toHaveText('PL')
  await leave()
  await enter('灯塔调查')
  await expect(member('乘风').locator('.lb-tag')).toHaveText('KP')
  await expect(member('小满').locator('.lb-tag')).toHaveText('PC')
  await leave()
  await add('港口调查')
  await enter('港口调查')
  await expect(member('乘风').locator('.lb-tag')).toHaveText('KP')
  await expect(member('小满').locator('.lb-tag')).toHaveText('PC')
})

test('旧版只隐藏表情包的偏好合并后可以关闭，系统消息开关仅过滤群提示', async ({ page }) => {
  const lines = [
    '前段[图片][动画表情]后段',
    '[群通知]维护完成',
    '“乘风”撤回了一条消息',
    '飞鸟加入了本群',
    '飞鸟退出了本群',
    '他提到昨天的群通知。',
    'D100=32/40 成功'
  ]
  await open(
    page,
    lines.map((text, i) => '消息源: 01-18 20:14:0' + i + '\n' + text).join('\n\n'),
    lines.length
  )
  await page.evaluate(() => localStorage.setItem('coc-reading-v1', JSON.stringify({ hideStickers: true })))
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  const body = page.locator('.message p')
  await expect(body).toHaveText(['前段后段', ...lines.slice(1)])
  await button(page, '正文整理').click()
  await button(page, '阅读设置').click()
  const tools = page.getByRole('dialog', { name: '阅读设置', exact: true })
  const media = tools.getByLabel('隐藏图片和表情包', { exact: true })
  const notices = tools.getByRole('checkbox', { name: /隐藏系统消息/ })
  await expect(media).toBeChecked()
  await media.uncheck()
  await notices.check()
  await tools.getByRole('button', { name: '关闭', exact: true }).click()
  const visible = [lines[0]!, ...lines.slice(-2)]
  await expect(body).toHaveText(visible)
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  await expect(body).toHaveText(visible)
  await button(page, '正文整理').click()
  await button(page, '阅读设置').click()
  await expect(media).not.toBeChecked()
  await expect(notices).toBeChecked()
  await notices.uncheck()
  await tools.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(body).toHaveText(lines)
})

test('同一开关过滤 QQ 表情和普通图片，保留前后文字、恢复能力和编辑原文', async ({ page }) => {
  const sticker = String.raw`<img src="file://D:\QQ file\123456\nt_qq\nt_data\Emoji\emoji-recv\2026-01\Ori\0123456789abcdef0123456789abcdef.jpg" />`
  const photo = String.raw`<img src="file://D:\QQ file\123456\nt_qq\nt_data\Pic\2026-01\Ori\photo.jpg" />`
  const saved = '<img src="file:///D:/nt_qq/nt_data/Emoji/personal_emoji/Ori/anim.gif">'
  const shop = '<img src="file:///D:/nt_qq/nt_data/Emoji/marketface/42/abcdef">'
  const mixed = `前段\n${sticker}\n${saved}\n${shop}\n后段`
  const text = [
    '甲: 01-18 20:14:01',
    mixed,
    '',
    '乙: 01-18 20:14:02',
    sticker,
    '',
    '丙: 01-18 20:14:03',
    photo
  ].join('\n')
  await open(page, text, 3)
  await page.locator('.record-card').click()
  const body = page.locator('.message p')
  await expect(body).toHaveText([mixed, sticker, photo])
  const search = page.getByRole('searchbox', { name: '搜索整场正文' })
  const status = page.locator('.search-results [role=status]')
  await search.fill('emoji-recv')
  await search.press('Enter')
  await expect(status).toContainText('匹配 2 条')
  async function hideMedia(enabled: boolean) {
    await button(page, '正文整理').click()
    await button(page, '阅读设置').click()
    const tools = page.getByRole('dialog', { name: '阅读设置', exact: true })
    const toggle = tools.getByLabel('隐藏图片和表情包', { exact: true })
    await expect(toggle).toBeChecked({ checked: !enabled })
    await toggle.setChecked(enabled)
    await expect(toggle).toBeChecked({ checked: enabled })
    await tools.getByRole('button', { name: '关闭', exact: true }).click()
  }
  await hideMedia(true)
  await expect(body).toHaveText(['前段\n后段'])
  await expect(page.locator('.message')).toHaveCount(1)
  await expect(status).toContainText('匹配 0 条')
  await search.fill('photo.jpg')
  await search.press('Enter')
  await expect(status).toContainText('匹配 0 条')
  await search.fill('后段')
  await search.press('Enter')
  await expect(status).toContainText('匹配 1 条')
  await expect(page.locator('.search-target mark')).toHaveText('后段')
  await body.first().dblclick()
  await expect(page.getByRole('textbox', { name: '正文内容', exact: true })).toHaveValue(mixed)
  await page.locator('.body-editor').getByRole('button', { name: '取消', exact: true }).click()
  await hideMedia(false)
  await expect(body).toHaveText([mixed, sticker, photo])
})

test('普通文本只改称呼时不丢失隐藏的表情，重开后能原样显示', async ({ page }) => {
  const tag = '<img src="file:///D:/nt_qq/nt_data/Emoji/marketface/42/abcdef">'
  const mixed = '前段' + tag + '后段'
  await open(page, tag + '\n\n' + mixed, 0)
  await page.locator('.record-card').click()
  async function hide(enabled: boolean) {
    await button(page, '正文整理').click()
    await button(page, '阅读设置').click()
    const dialog = page.getByRole('dialog', { name: '阅读设置', exact: true })
    await dialog.getByLabel('隐藏图片和表情包', { exact: true }).setChecked(enabled)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  }
  await hide(true)
  await expect(page.locator('.message p')).toHaveText(['前段后段'])
  await page.locator('.message p').dblclick()
  await expect(page.getByRole('textbox', { name: '正文内容', exact: true })).toHaveValue(mixed)
  await page.getByLabel('团内称呼', { exact: true }).fill('测试员')
  await button(page, '保存正文').click()
  await expect(page.locator('.message header')).toContainText('测试员')
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  await hide(false)
  await expect(page.locator('.message p')).toHaveText([tag, mixed])
})

test('单条编辑同步称呼仅改选中发言的正文，恢复原文后能按模组重新整理', async ({ page }) => {
  await open(page)
  await page.locator('.record-card').click()
  await page.locator('.message').first().dblclick()
  await page.getByLabel('团内称呼', { exact: true }).fill('示例主持人')
  await page.getByRole('textbox', { name: '正文内容', exact: true }).fill('替换后的第一段')
  await page.getByLabel('同步修改其他发言中的称呼', { exact: true }).check()
  await page.getByLabel('整个模组', { exact: true }).check()
  await page.locator('.body-editor').screenshot({ path: test.info().outputPath('body-editor.png') })
  await button(page, '保存正文').click()
  await expect(page.locator('.message header').nth(1)).toContainText('示例主持人')
  await expect(page.locator('.message p').first()).toHaveText('替换后的第一段')
  await expect(page.locator('.message p').nth(1)).toHaveText('保留后半段')
  await button(page, '正文整理').click()
  await button(page, '恢复原始正文').click()
  await button(page, '确认应用').click()
  await expect(page.locator('.messages')).toContainText('(234567) 2026/01/02 13:00:00')
  await button(page, '返回场次').click()
  await button(page, '团员名册').click()
  await button(page, '批量整理手动正文').click()
  await button(page, '整理选中场次（1）').click()
  await button(page, '确认应用').click()
  await expect(page.locator('.lb-dialog')).toHaveCount(0)
  await page.locator('.record-card').click()
  await expect(page.locator('.message')).toHaveCount(3)
  await expect(page.locator('.message header').first()).toContainText('未署名')
})

test('编辑场次保留团员称呼与手工改写，切换解析格式不丢本地编辑', async ({ page }) => {
  await open(page)
  await page.locator('.record-card').click()
  await page.locator('.message').first().dblclick()
  await page.getByLabel('团内称呼', { exact: true }).fill('手工改名')
  await page.getByRole('textbox', { name: '正文内容', exact: true }).fill('本地改写')
  await button(page, '保存正文').click()
  await expect(page.locator('.message p').first()).toHaveText('本地改写')
  await button(page, '编辑场次').click()
  await page.getByLabel('场次名称', { exact: true }).fill('公开新名称')
  await button(page, '保存修改').click()
  await expect(page.locator('.record-card')).toContainText('公开新名称')
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  await expect(page.locator('.message p').first()).toHaveText('本地改写')
  await expect(page.locator('.message header').first()).toContainText('手工改名')
  await button(page, '编辑场次').click()
  await choose(page, '正文格式', '普通文本')
  await button(page, '保存修改').click()
  await expect(page.getByRole('alert')).toContainText('本场有本地修改')
  await page.reload()
  await expandModules(page)
  await page.locator('.record-card').click()
  await expect(page.locator('.message p').first()).toHaveText('本地改写')
  await expect(page.locator('.message header').first()).toContainText('手工改名')
})
