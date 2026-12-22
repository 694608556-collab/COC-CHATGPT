import { acceptAppConfirmations } from './helpers'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { searchSample } from '../src/dev/sample'
import { createEmptyCharacter } from '../../src/shared/coc-rules'

async function ready(page: Page, second = false) {
  page.on('dialog', (dialog) => dialog.accept())
  await acceptAppConfirmations(page)
  await page.setViewportSize({ width: 393, height: 915 })
  const sample = searchSample()
  const character = createEmptyCharacter({
    edition: 7,
    name: '分区测试调查员',
    moduleIds: sample.modules.map((m) => m.id)
  })
  character.occupationFormula = '旧公式原文'
  character.derived.db = '+1D4'
  character.weapons = [
    {
      name: '马格南',
      hit: '60',
      damage: '1D6',
      range: '20米',
      times: 1,
      ammo: 6,
      durability: '10',
      自定义武器字段: '保留'
    }
  ]
  character.items = ['钱包', '卫生纸', '刀', '记录本']
  character.story = '第一段经历\n第二段经历'
  character.background = {
    description: '描述',
    treasure: '怀表',
    secret: '秘密',
    wound: '疤痕',
    phobia: '恐高',
    自定义背景: '保留'
  }
  sample.characters = second
    ? [character, createEmptyCharacter({ name: '海岛信使', edition: 6 })]
    : [character]
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '选择备份并预览' }).click()
  await (
    await chooser
  ).setFiles({
    name: 'public-followup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(sample))
  })
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  return page.getByRole('button', { name: /分区测试调查员/ })
}

test('角色名关联多模组、武器仅名称、全背景和独立调查员经历', async ({ page }, info) => {
  const card = await ready(page)
  await expect(card.locator('.character-modules')).toHaveText('· 雾港调查（公开测试）、山间旅馆（公开测试）')
  await card.click()
  await expect(page.locator('h2 .character-modules')).toContainText('山间旅馆')
  for (const name of ['武器', '财产与装备', '背景', '调查员经历']) {
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  }
  const weapons = page.locator('.weapon-display')
  await expect(weapons).toHaveText('马格南')
  await expect(weapons.locator('h3, dl')).toHaveCount(0)
  for (const name of [
    '个人描述',
    '思想与信念',
    '重要之人',
    '意义非凡之地',
    '宝贵之物',
    '特质',
    '难言之隐',
    '伤口和疤痕',
    '恐惧症/狂躁症',
    '自定义背景'
  ]) {
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  }
  const story = page
    .locator('section.panel')
    .filter({ has: page.getByRole('heading', { name: '调查员经历', exact: true }) })
  await expect(story.locator('p')).toHaveText('第一段经历\n第二段经历')
  await page.locator('.weapon-display').screenshot({ path: info.outputPath('complete-weapons.png') })
})

test('手填伤害不被属性及版次覆盖；短物品三列、长名称加宽并同步展示', async ({ page }, info) => {
  await (await ready(page)).click()
  await page.getByRole('button', { name: '编辑角色卡' }).click()
  await expect(page.getByLabel('职业技能点公式')).toHaveCount(0)
  await page.getByLabel('伤害加值', { exact: true }).fill('+2D6（自填）')
  await page.getByLabel('STR', { exact: true }).fill('90')
  await expect(page.getByLabel('伤害加值', { exact: true })).toHaveValue('+2D6（自填）')
  await page.getByRole('combobox', { name: '角色规则版次' }).click()
  await page.getByRole('option', { name: '第六版', exact: true }).click()
  await expect(page.getByLabel('伤害加值', { exact: true })).toHaveValue('+2D6（自填）')
  await page.getByRole('combobox', { name: '角色规则版次' }).click()
  await page.getByRole('option', { name: '第七版', exact: true }).click()
  const boxes = await page
    .locator('.item-edit-row')
    .evaluateAll((nodes) =>
      nodes.map((node) => ({ y: node.getBoundingClientRect().y, width: node.getBoundingClientRect().width }))
    )
  expect(boxes[0]!.y).toBe(boxes[1]!.y)
  expect(boxes[1]!.y).toBe(boxes[2]!.y)
  const longName = '一把长度较长的公开测试武器保养工具'
  await page.getByLabel('物品4', { exact: true }).fill(longName)
  expect((await page.locator('.item-edit-row').nth(3).boundingBox())!.width).toBeGreaterThan(
    boxes[0]!.width * 2
  )
  await page.locator('.item-editor-grid').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await page
    .locator('.item-editor-grid')
    .screenshot({ path: info.outputPath('three-items-adaptive-edit.png') })
  await page.getByRole('button', { name: '保存修改' }).click()
  // Wait for the committed revision before reloading. Reloading a pending draft accepts the leave warning.
  await expect(page.getByRole('status', { name: '普通保存状态', exact: true })).toHaveText('已保存')
  await expect(page.locator('.editor')).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  await page.getByRole('button', { name: /分区测试调查员/ }).click()
  await expect(page.getByText('伤害加值 +2D6（自填） · 幸运 50', { exact: true })).toBeVisible()
  await expect(page.locator('.items-display-grid li').nth(3)).toHaveText(longName)
  const display = await page
    .locator('.items-display-grid li')
    .evaluateAll((nodes) =>
      nodes.map((node) => ({ y: node.getBoundingClientRect().y, width: node.getBoundingClientRect().width }))
    )
  expect(display[0]!.y).toBe(display[1]!.y)
  expect(display[1]!.y).toBe(display[2]!.y)
  expect(display[3]!.width).toBeGreaterThan(display[0]!.width * 2)
  await page.locator('.items-display-grid').evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await page
    .locator('.items-display-grid')
    .screenshot({ path: info.outputPath('three-items-adaptive-display.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(393)
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  await page.getByRole('button', { name: '保存安卓备份', exact: true }).click()
  await expect(page.locator('.operation-feedback .notice')).toContainText('备份已保存')
  await page.getByRole('button', { name: '刷新测试文件列表' }).click()
  await page.getByText(/测试文件（/).click()
  const download = page.waitForEvent('download')
  await page
    .locator('.dev-banner')
    .getByRole('button', { name: /^[0-9]{8}COC跑团记录簿[0-9]*/ })
    .click()
  const backup = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
  expect(backup.snapshot.characters[0].occupationFormula).toBe('旧公式原文')
  expect(backup.snapshot.characters[0].derived.db).toBe('+2D6（自填）')
  expect(backup.snapshot.characters[0].weapons[0]).toEqual({
    name: '马格南',
    hit: '60',
    damage: '1D6',
    range: '20米',
    times: 1,
    ammo: 6,
    durability: '10',
    自定义武器字段: '保留'
  })
})

test('成功提示可关闭或三秒后渐隐；已移除备份警告，保存错误关闭不改草稿', async ({ page }) => {
  await ready(page)
  const notice = page.locator('.operation-feedback .notice')
  await expect(notice.getByRole('button', { name: '关闭提示' })).toBeVisible()
  await notice.getByRole('button', { name: '关闭提示' }).click()
  await expect(notice).toHaveCount(0)
  await page.getByRole('button', { name: '数据与设置', exact: true }).click()
  const warning = page.locator('.system-message.warning')
  await expect(warning).toHaveCount(0)
  await expect(page.getByRole('button', { name: '保存安卓备份', exact: true })).toBeEnabled()
  await page.getByLabel('隐藏骰指令').check()
  await expect(page.getByRole('button', { name: '保存安卓备份', exact: true })).toBeEnabled()
  await expect(notice).toHaveCount(0)
  await page.getByRole('button', { name: '保存安卓备份', exact: true }).click()
  await expect(notice).toContainText('备份已保存')
  // Capture the 300 ms fade transition rather than relying on a slow assertion poll.
  await notice.evaluate((node) => {
    const state = window as Window & { feedbackFadeSeen?: boolean }
    state.feedbackFadeSeen = false
    const observer = new MutationObserver(() => {
      if (node.classList.contains('fading')) {
        state.feedbackFadeSeen = true
        observer.disconnect()
      }
    })
    observer.observe(node, { attributes: true, attributeFilter: ['class'] })
  })
  expect(await notice.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe('0.3s')
  await expect
    .poll(() => page.evaluate(() => (window as Window & { feedbackFadeSeen?: boolean }).feedbackFadeSeen), {
      timeout: 4500,
      intervals: [50]
    })
    .toBe(true)
  await expect(notice).toHaveCount(0)
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  await page.getByRole('button', { name: /分区测试调查员/ }).click()
  await page.getByRole('button', { name: '编辑角色卡' }).click()
  await page.getByLabel('姓名', { exact: true }).fill('')
  await page.getByLabel('伤害加值', { exact: true }).fill('+3D6 草稿')
  await page.getByRole('button', { name: '保存修改' }).click()
  await expect(page.getByRole('alert')).toContainText('请填写角色姓名')
  await page.getByRole('button', { name: '关闭错误提示' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('伤害加值', { exact: true })).toHaveValue('+3D6 草稿')
  await page.getByRole('button', { name: '取消编辑' }).click()
  await expect(page.getByText('伤害加值 +1D4 · 幸运 50', { exact: true })).toBeVisible()
})

test('角色卡列表无底栏，生涯与详情标题同行靠右，手机和 iPad 横竖屏四项操作等宽同高，版次与标题同排，关联单独保存并重新打开', async ({
  page
}, info) => {
  const card = await ready(page)
  const actions = page.locator('.character-detail-heading')
  const life = actions.getByRole('button', { name: '调查员生涯', exact: true })
  const remove = page.getByRole('button', { name: '删除此角色卡', exact: true })
  for (const [width, height] of [
    [320, 690],
    [393, 852],
    [820, 1180],
    [1180, 820]
  ] as const) {
    await page.setViewportSize({ width, height })
    await card.evaluate((n) => n.scrollIntoView({ block: 'center' }))
    const create = await page
      .locator('.card-new-actions button')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().y))
    expect(create).toHaveLength(4)
    const toolbar = page.locator('.card-new-actions')
    const controls = await toolbar.locator('button').evaluateAll((nodes) =>
      nodes.map((n) => {
        const r = n.getBoundingClientRect()
        return {
          label: n.getAttribute('aria-label') || n.textContent?.trim(),
          w: r.width,
          h: r.height,
          overflow: n.scrollWidth - n.clientWidth
        }
      })
    )
    expect(controls.map((c) => c.label)).toEqual([
      '新建六版角色',
      '新建七版角色',
      '导入七版角色卡',
      '生成长图'
    ])
    for (const control of controls) {
      expect(Math.abs(control.w - controls[0]!.w)).toBeLessThan(1)
      expect(control.h).toBe(controls[0]!.h)
      expect(control.h).toBeGreaterThanOrEqual(44)
      expect(control.overflow).toBeLessThanOrEqual(1)
    }
    expect(new Set(create).size).toBe(1)
    await expect(page.getByRole('button', { name: '调查员生涯', exact: true })).toHaveCount(0)
    await expect(remove).toHaveCount(0)
    await expect(page.locator('.gesture-main .neutral-delete, .character-card-controls')).toHaveCount(0)
    await expect(page.locator('.gesture-row .swipe-delete')).toHaveAttribute('aria-hidden', 'true')
    expect(await card.evaluate(n => Math.abs(n.parentElement!.clientHeight - n.getBoundingClientRect().height))).toBeLessThan(2)
    await page.screenshot({ path: info.outputPath('character-list-' + width + '.png') })
    await card.click()
    await expect(life).toBeVisible()
    await expect(page.getByRole('button', { name: '调查员生涯', exact: true })).toHaveCount(1)
    await expect(remove).toHaveCount(0)
    await expect(page.locator('.character-card-controls, .panel .neutral-delete')).toHaveCount(0)
    await actions.evaluate(n => n.scrollIntoView({ block: 'center' }))
    const titleBox = (await actions.locator('h2.character-title').boundingBox())!
    const lifeBox = (await life.boundingBox())!
    const headingBox = (await actions.boundingBox())!
    expect(lifeBox.height).toBeGreaterThanOrEqual(44)
    expect(lifeBox.width).toBeGreaterThanOrEqual(44)
    expect(titleBox.x + titleBox.width).toBeLessThan(lifeBox.x)
    expect(Math.abs(lifeBox.x + lifeBox.width - headingBox.x - headingBox.width)).toBeLessThan(1)
    const firstLine = await actions.locator('h2').evaluate(n => {
      const range = document.createRange()
      range.selectNodeContents(n.firstChild!)
      const rect = range.getClientRects()[0]!
      return rect.top + rect.height / 2
    })
    expect(Math.abs(firstLine - lifeBox.y - lifeBox.height / 2)).toBeLessThan(5)
    const frame = await life.evaluate(n => {
      const css = getComputedStyle(n, '::before')
      const rect = n.getBoundingClientRect()
      return {
        height: rect.height - parseFloat(css.top) - parseFloat(css.bottom),
        radius: css.borderRadius, overflow: n.scrollWidth - n.clientWidth,
        hit: n.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
      }
    })
    expect(frame.height).toBe(32)
    expect(frame.radius).toBe(await page.locator('.card-commands button').first().evaluate(n => getComputedStyle(n, '::before').borderRadius))
    expect(frame.overflow).toBeLessThanOrEqual(1)
    expect(frame.hit).toBe(true)
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath('character-detail-' + width + '.png') })
    await page.getByRole('button', { name: '返回角色列表', exact: true }).click()
  }
  await card.click()
  await page.getByRole('button', { name: '编辑角色卡', exact: true }).click()
  const edition = page.getByRole('combobox', { name: '角色规则版次' })
  const title = page.getByRole('heading', { name: '编辑角色卡', exact: true })
  await expect(page.locator('.editor .card-image-button')).toHaveCount(0)
  for (const [width, height] of [
    [320, 690],
    [393, 852],
    [820, 1180],
    [1180, 820]
  ] as const) {
    await page.setViewportSize({ width, height })
    await edition.evaluate((n) => n.scrollIntoView({ block: 'center' }))
    await expect(edition).toContainText('第七版')
    const left = (await title.boundingBox())!,
      right = (await edition.boundingBox())!
    expect(left.x + left.width).toBeLessThan(right.x)
    expect(Math.abs(left.y + left.height / 2 - right.y - right.height / 2)).toBeLessThan(1)
    expect(right.height).toBeGreaterThanOrEqual(44)
    expect(right.x + right.width).toBeLessThanOrEqual(width)
    await expect(page.getByRole('button', { name: '生成长图', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath('character-editor-' + width + '.png') })
  }
  await page.getByRole('checkbox', { name: /雾港调查/ }).uncheck()
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(page.locator('.editor')).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  await expect(card.locator('.character-modules')).toHaveText('· 山间旅馆（公开测试）')
  await card.click()
  await page.getByRole('button', { name: '编辑角色卡', exact: true }).click()
  await page.getByRole('checkbox', { name: /雾港调查/ }).check()
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(page.locator('.editor')).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  await expect(card.locator('.character-modules')).toHaveText('· 雾港调查（公开测试）、山间旅馆（公开测试）')
})

test('列表长图只使用最新已保存的角色名，取消草稿不影响长图，最近保存提示保留查看、分享与关闭入口', async ({
  page
}, info) => {
  const card = await ready(page)
  await card.click()
  await page.getByRole('button', { name: '编辑角色卡', exact: true }).click()
  const field = page.getByLabel('姓名', { exact: true })
  await field.fill('临时调查员')
  await page.getByRole('heading', { name: '模组归属' }).click()
  await expect(page.locator('.editor')).toBeVisible()
  await expect(page.getByRole('button', { name: '生成长图', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(page.getByRole('status', { name: '普通保存状态', exact: true })).toHaveText('已保存')
  await expect(page.locator('.editor')).toHaveCount(0)
  await page.getByRole('button', { name: '编辑角色卡', exact: true }).click()
  await field.fill('尚未保存的角色名')
  await page.getByRole('button', { name: '取消编辑', exact: true }).click()
  await expect(page.getByRole('heading', { name: /临时调查员/ })).toBeVisible()
  await page.getByRole('button', { name: '返回角色列表', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '生成长图', exact: true }).click()
  await expect(page.getByText('点选一张角色卡生成长图')).toBeVisible()
  await page.getByRole('button', { name: /临时调查员/ }).click()
  const exportedName = (await download).suggestedFilename()
  expect(exportedName).toMatch(/^\d{8}-COC-临时调查员-角色卡\.png$/)
  const prompt = page.getByRole('status', { name: '长图导出提示' })
  await expect(prompt).toContainText('已请求下载')
  await prompt.getByRole('button', { name: '关闭提示' }).click()
  // Exercise the native completion event contract without opening a real share sheet or touching user files.
  await page.evaluate((name) =>
    window.dispatchEvent(
      new CustomEvent('logbook:image-saved', {
        detail: {
          name,
          uri: 'content://public-test/readback',
          bytes: 42,
          sha256: '0'.repeat(64)
        }
      })
    ), exportedName
  )
  const saved = page.locator('.recent-image')
  await expect(saved.getByRole('button', { name: '查看长图' })).toBeVisible()
  await expect(saved.getByRole('button', { name: '分享长图' })).toBeVisible()
  await expect(saved).toContainText('含背景详情与经历')
  await expect(saved).toHaveCSS('position', 'absolute')
  const box = (await saved.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual((await page.locator('.navigation-dock').boundingBox())!.y)
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(393)
  await page.screenshot({ path: info.outputPath('editor-image-notice.png') })
  const savedBoxes = await saved.locator(':scope > button').evaluateAll((nodes) =>
    nodes.map((el) => {
      const b = el.getBoundingClientRect()
      return { left: b.left, right: b.right, height: b.height, y: b.y }
    })
  )
  expect(savedBoxes).toHaveLength(2)
  expect(savedBoxes[0]!.height).toBeGreaterThanOrEqual(44)
  expect(savedBoxes[1]!.height).toBe(savedBoxes[0]!.height)
  expect(savedBoxes[1]!.y).toBe(savedBoxes[0]!.y)
  expect(savedBoxes[1]!.left - savedBoxes[0]!.right).toBeGreaterThanOrEqual(6)
  await saved.getByRole('button', { name: '关闭最近保存' }).click()
  await expect(saved).toHaveCount(0)
  await expect(page.getByRole('button', { name: '生成长图', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: /临时调查员/ }).click()
  await expect(page.getByRole('heading', { name: /临时调查员/ })).toBeVisible()
})

test('长图入口在临界屏宽和特大字号下保持四个按钮同排同尺寸，取消、返回后能单独导出第二张卡', async ({
  page
}, info) => {
  const card = await ready(page, true)
  const menu = page.locator('.card-new-actions')
  const generate = menu.getByRole('button', { name: '生成长图', exact: true })
  const settings = page.getByRole('button', { name: '数据与设置', exact: true })
  const cards = page.getByRole('button', { name: '角色卡', exact: true })
  await expect(card).toBeVisible()
  const sizes = []
  for (const scale of ['标准', '特大']) {
    if (scale === '特大') {
      await settings.click()
      await page
        .getByRole('group', { name: '显示字号' })
        .getByRole('button', { name: '特大', exact: true })
        .click()
      await cards.click()
      await expect(menu).toHaveAttribute('data-large-type', 'true')
    }
    for (const width of [
      320, 339, 340, 360, 369, 370, 375, 389, 390, 393, 412, 437, 438, 439, 440, 559, 560, 820
    ]) {
      await page.setViewportSize({ width, height: 844 })
      await menu.evaluate((n) => n.scrollIntoView({ block: 'center' }))
      const boxes = await menu.locator('button').evaluateAll((nodes) =>
        nodes.map((node) => {
          const r = node.getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(node)
          const t = range.getBoundingClientRect()
          const css = getComputedStyle(node)
          const frame = getComputedStyle(node, '::before')
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            label: (node as HTMLElement).innerText,
            ink: t.width,
            frameHeight: r.height - parseFloat(frame.top) - parseFloat(frame.bottom),
            frameWidth: r.width - parseFloat(frame.left) - parseFloat(frame.right),
            line: frame.borderTopWidth,
            left: t.left - r.left,
            right: r.right - t.right,
            border: css.borderRadius,
            font: css.fontSize,
            overflow: node.scrollWidth - node.clientWidth
          }
        })
      )
      sizes.push({ width, scale, boxes })
      expect(boxes).toHaveLength(4)
      for (const [index, box] of boxes.entries()) {
        const tag = [scale, width, box.label].join(' ')
        expect(box.y, tag).toBe(boxes[0]!.y)
        expect(box.h, tag).toBe(boxes[0]!.h)
        expect(box.h, tag).toBeGreaterThanOrEqual(44)
        expect(Math.abs(box.w - boxes[0]!.w), tag).toBeLessThan(1)
        expect(box.border, tag).toBe(boxes[0]!.border)
        expect(box.font, tag).toBe(boxes[0]!.font)
        expect(box.ink, tag).toBeGreaterThan(0)
        expect(box.line, tag).toBe('1px')
        expect(box.frameHeight, tag).toBe(32)
        expect(Math.abs(box.frameWidth - boxes[0]!.frameWidth), tag).toBeLessThan(1)
        expect(box.frameWidth - box.ink, tag).toBeGreaterThanOrEqual(2)
        expect(Math.min(box.left, box.right), tag).toBeGreaterThanOrEqual(1)
        expect(box.overflow, tag).toBeLessThanOrEqual(1)
        expect(box.x + box.w, tag).toBeLessThanOrEqual(width)
        if (index > 0) {
          const prev = boxes[index - 1]!
          const gap = box.x - prev.x - prev.w
          expect(gap, tag).toBeGreaterThanOrEqual(3.9)
          expect(Math.abs(gap - (boxes[1]!.x - boxes[0]!.x - boxes[0]!.w)), tag).toBeLessThan(1)
        }
      }
      if (width === 393 || width === 320 || width === 438) {
        await page.screenshot({ path: info.outputPath('toolbar-' + scale + '-' + width + '.png') })
      }
    }
  }
  await writeFile(info.outputPath('toolbar-layout.json'), JSON.stringify(sizes, null, 2))
  await info.attach('toolbar-layout.json', {
    body: JSON.stringify(sizes, null, 2),
    contentType: 'application/json'
  })
  await page.setViewportSize({ width: 393, height: 852 })
  await generate.click()
  await expect(page.locator('.card-image-choice')).toHaveCount(2)
  await expect(page.locator('.character-card-controls, .card-image-choice .neutral-delete')).toHaveCount(0)
  await expect(menu.getByRole('button', { name: '新建六版角色' })).toBeDisabled()
  await menu.getByRole('button', { name: '取消选择' }).click()
  await expect(page.locator('.card-image-choice')).toHaveCount(0)
  await generate.click()
  await page.getByRole('button', { name: '测试系统返回键' }).click()
  await expect(generate).toBeEnabled()
  await generate.click()
  await settings.click()
  await cards.click()
  await expect(generate).toBeEnabled()
  await generate.click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /海岛信使/ }).click()
  expect((await download).suggestedFilename()).toMatch(/^\d{8}-COC-海岛信使-角色卡\.png$/)
  await expect(generate).toBeEnabled()
  await expect(page.locator('.gesture-main > .record-card')).toHaveCount(2)
  await expect(page.locator('.gesture-row .swipe-delete[aria-hidden=true]')).toHaveCount(2)
  await expect(page.locator('.character-card-controls, .character-detail-heading')).toHaveCount(0)
  await expect(card).toBeVisible()
})

test('空列表禁用长图按钮，创建入口可用且新建页仅保留版次选择', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept())
  await acceptAppConfirmations(page)
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '角色卡', exact: true }).click()
  await expect(page.getByRole('button', { name: '生成长图', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '新建六版角色', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '角色规则版次' })).toHaveText(/第六版/)
  await expect(page.getByRole('button', { name: '生成长图', exact: true })).toHaveCount(0)
})
