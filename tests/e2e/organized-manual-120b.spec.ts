import { expect, test, _electron as electron, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const ARTICLE_SELECTOR = '.log-preview article'
const HEADER_SELECTOR = 'strong'

const oldContent = '上一场手动正文。\n\n它和这次要整理的内容在同一个模组。'
const preface = '【序幕】夜里的雾港。'
const paragraphs = '“先听一听。”\n\n叩门\n门没有锁。'
const source = [
  preface,
  '',
  '蔚蓝',
  '',
  paragraphs,
  '',
  '长风旅行者',
  '“接着走。”',
  '',
  '蔚蓝',
  '“到了。”'
].join('\n')
const names = '蔚蓝\n长风旅行者'
const speakers = ['未署名', '蔚蓝', '长风旅行者', '蔚蓝']
const bodies = [preface, paragraphs, '“接着走。”', '“到了。”']
const edited = paragraphs + '\n\n“我先进去。”'
const button = (within: Page | Locator, name: string) => within.getByRole('button', { name, exact: true })

async function openOrganizer(page: Page) {
  await button(page, '正文整理').click()
  const tools = page.locator('.lb-dialog')
  await button(tools, '整理手动正文').click()
  await expect(tools).toHaveAccessibleName('整理手动正文')
  const field = tools.getByRole('combobox', { name: '正文格式', exact: true })
  await expect(field).not.toHaveJSProperty('tagName', 'SELECT')
  await field.click()
  await page.getByRole('option', { name: '已整理跑团日志', exact: true }).click()
  await expect(field).toContainText('已整理跑团日志')
  return tools
}

async function organize(page: Page) {
  const tools = await openOrganizer(page)
  const roster = tools.getByRole('textbox', { name: '团员名单', exact: true })
  await expect(roster).toHaveValue(/蔚蓝/)
  const suggested = await roster.inputValue()
  // 没有时间或冒号的短动作「叩门」应留在原发言内。即使推断名单有误，也允许手动纠正。
  await roster.fill('勘误之前')
  await button(tools, '重新识别名单').click()
  await expect(roster).toHaveValue(suggested)
  await roster.fill(names)
  await expect(roster).toBeFocused()
  await roster.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: test.info().outputPath('organized-names.png') })
  await expect(roster).toBeInViewport({ ratio: 0.99 })
  expect(
    await roster.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const css = getComputedStyle(el)
      const label = el.closest('label')!.getBoundingClientRect()
      return (
        parseFloat(css.borderTopLeftRadius) >= 6 &&
        parseFloat(css.paddingLeft) >= 8 &&
        Math.abs(box.width - label.width) < 2 &&
        el.scrollWidth <= el.clientWidth + 1 &&
        [box.left + 5, box.right - 5].every(
          (x) => document.elementFromPoint(x, box.top + box.height / 2) === el
        )
      )
    })
  ).toBe(true)
  await expect(tools).toContainText('首条发言之前的内容已单独保留')
  await expect(tools.locator('.lb-summary')).toContainText('4 条发言')
  await expect(tools.locator('.lb-summary')).toContainText('1 条多段发言')
  await button(tools, '预览正文').click()
  await expect(tools.locator('.lb-sample pre')).toHaveJSProperty('textContent', source)
  await expect(tools.locator('.lb-speech strong')).toHaveText(speakers)
  await expect(tools.locator('.lb-speech p')).toHaveText(bodies)
  await expect(tools.locator('.lb-speech p').nth(1)).toHaveJSProperty('textContent', paragraphs)
  await tools.locator('.lb-speech').nth(1).scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('organized-preview.png') })
  expect(
    await tools.evaluate((el) =>
      [el, ...el.querySelectorAll('.lb-body,.lb-preview,.lb-organized,.lb-compare')].every(
        (box) => box.scrollWidth <= box.clientWidth + 1
      )
    )
  ).toBe(true)
  await button(tools, '应用整理').click()
  await expect(tools).toHaveAccessibleName('确认操作')
  await expect(tools).toContainText('按「已整理跑团日志」整理本场正文？保留完整原文。')
  await button(tools, '取消').click()
  await expect(roster).toHaveValue(names)
  await button(tools, '应用整理').click()
  await button(tools, '确认应用').click()
  await expect(tools).toHaveCount(0)
}

async function verifyReader(page: Page, changed = false) {
  const articles = page.locator(ARTICLE_SELECTOR)
  const headers = articles.locator(HEADER_SELECTOR)
  await expect(articles).toHaveCount(4)
  await expect(headers).toHaveText(changed ? ['未署名', '蓝舟', '长风旅行者', '蔚蓝'] : speakers)
  await expect(articles.locator('p')).toHaveText(changed ? [preface, edited, ...bodies.slice(2)] : bodies)
  await expect(articles.nth(1).locator('p')).toHaveJSProperty('textContent', changed ? edited : paragraphs)
}

async function editAndGuard(page: Page) {
  await verifyReader(page)
  await page.locator(ARTICLE_SELECTOR).nth(1).dblclick()
  const editor = page.getByRole('dialog', { name: '编辑正文', exact: true })
  const name = editor.getByLabel('团内称呼', { exact: true })
  const body = editor.getByRole('textbox', { name: '正文内容', exact: true })
  await expect(name).toHaveValue('蔚蓝')
  await expect(body).toHaveValue(paragraphs)
  await name.fill('蓝舟')
  await body.fill(edited)
  await button(editor, '保存正文').click()
  await expect(editor).toHaveCount(0)
  await verifyReader(page, true)
  const tools = await openOrganizer(page)
  await expect(tools).toContainText('已有修改不会自动覆盖')
  await tools.getByLabel('团员名单', { exact: true }).fill(names)
  await button(tools, '预览正文').click()
  await expect(tools.locator('.lb-sample pre')).toHaveJSProperty('textContent', source)
  await button(tools, '应用整理').click()
  await button(tools, '确认应用').click()
  await expect(tools.getByRole('alert')).toContainText('恢复原始正文')
  await button(tools, '关闭').click()
  await verifyReader(page, true)
}

test('已整理跑团日志可修正名单，重开保留前言与多段发言并保护本地编辑和同模组旧场次', async () => {
  const root = path.resolve(import.meta.dirname, '../..')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'organized-120b-'))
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
    const old = await page.evaluate(
      async ({ source, oldContent, directory }) => {
        await window.coc.settings.update({ archiveDirectory: directory })
        const group = await window.coc.modules.create({ name: '公开测试 · 夜港', playStatus: 'running' })
        await window.coc.records.create({ moduleId: group.id, name: '上一场', manualContent: oldContent })
        await window.coc.records.create({ moduleId: group.id, name: '待整理场次', manualContent: source })
        return (await window.coc.app.snapshot()).records.find((r) => r.name === '上一场')!
      },
      { source, oldContent, directory }
    )
    expect(old.manualContent).toBe(oldContent)
    const open = async () => {
      await page.reload()
      await button(page, '待整理场次').click()
    }
    await open()
    await organize(page)
    await verifyReader(page)
    await open()
    await editAndGuard(page)
    await open()
    await verifyReader(page, true)
    const records = await page.evaluate(async () => (await window.coc.app.snapshot()).records)
    expect(records).toHaveLength(2)
    expect(records.find((r) => r.id === old.id)).toEqual(old)
    const saved = records.find((r) => r.name === '待整理场次')!
    expect(saved.manualContent).toBe(source)
    expect(saved.rawContent!.messages.map((m) => m.text)).toEqual([preface, edited, ...bodies.slice(2)])
    expect(saved.rawContent!.messages.map((m) => m.displayName)).toEqual([
      '未署名',
      '蓝舟',
      '长风旅行者',
      '蔚蓝'
    ])
  } finally {
    await app.close()
  }
})
