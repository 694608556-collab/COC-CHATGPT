import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { mainWindow } from './main-window'

const root = path.resolve(import.meta.dirname, '../..')
const option = '保存时联网获取完整正文'
const logUrl = 'https://log.weizaima.com/?key=public-autofetch-'
const apiUrl = 'https://dice-api.weizaima.com/dice/api/load_data?key=public-autofetch-'
const messages = [
  { id: 'a', displayName: '测试团员甲', text: '公开测试正文第一段。\n换行后仍在同一条发言中。' },
  { id: 'b', displayName: '测试团员乙', text: '公开测试正文最后一条。' }
]

type NetworkLog = { requests: string[]; blocked: string[] }

// 重启只复用本用例独立的资料目录。所有 HTTP 请求都截断，保留实际 IPC、解析和持久化流程。
async function withDesktop(directory: string, run: (page: Page, app: ElectronApplication) => Promise<void>) {
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      '--user-data-dir=' + directory,
      '--disable-background-networking',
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
    await app.evaluate(async ({ app, net, session }, fixture) => {
      await app.whenReady()
      const log: NetworkLog = { requests: [], blocked: [] }
      Object.assign(globalThis, { __autofetchLog: log })
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*'] },
        (details, respond) => {
          log.blocked.push(details.url)
          respond({ cancel: true })
        }
      )
      net.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        log.requests.push((init?.method || 'GET') + ' ' + url)
        if (url === fixture.failure) throw new TypeError('模拟断网')
        if (url !== fixture.success) throw new Error('未预期的测试请求')
        return new Response(JSON.stringify({ messages: fixture.messages }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
    }, { success: apiUrl + 'ok', failure: apiUrl + 'offline', messages })
    await run(await mainWindow(app), app)
  } finally {
    await app.close()
  }
}

async function expectRequests(app: ElectronApplication, keys: string[]) {
  const log = await app.evaluate(() =>
    (globalThis as typeof globalThis & { __autofetchLog: NetworkLog }).__autofetchLog
  )
  expect(log).toEqual({ requests: keys.map(key => 'GET ' + apiUrl + key), blocked: [] })
}

function recordRow(page: Page, name: string) {
  return page.locator('tbody tr').filter({ has: page.getByRole('button', { name, exact: true }) })
}

async function addOnline(page: Page, name: string, key: string, optOut = false) {
  await page.getByRole('button', { name: '+ 添加场次', exact: true }).click()
  const form = page.getByRole('dialog', { name: '新增场次', exact: true })
  const box = form.getByRole('checkbox', { name: option, exact: true })
  await expect(box).toHaveCount(0)
  await form.getByLabel('场次名称').fill(name)
  await form.getByLabel('海豹完整网址').fill(logUrl + key)
  await expect(box).toBeChecked()
  if (optOut) {
    await box.uncheck()
    await expect(box).not.toBeChecked()
  }
  await form.getByRole('button', { name: '保存场次', exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(recordRow(page, name).locator('.record-link')).toHaveText(logUrl + key)
}

async function readRecords(page: Page) {
  return page.evaluate(async () => (await window.coc.app.snapshot()).records)
}

test('新增在线场次默认只取一次完整正文，取消和编辑不请求，断网仍保留链接，重启可读', async () => {
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'autofetch-'))
  let beforeRestart: Awaited<ReturnType<typeof readRecords>>
  await withDesktop(directory, async (page, app) => {
    await page.evaluate(async () => {
      await window.coc.modules.create({ name: '自动获取测试模组', playStatus: 'running', kps: [], pairs: [] })
    })
    await page.reload()
    await expectRequests(app, [])

    await addOnline(page, '自动保存场次', 'ok')
    await expect(recordRow(page, '自动保存场次').locator('.status-valid')).toBeVisible()
    await expectRequests(app, ['ok'])
    const [first] = await readRecords(page)
    expect(first).toMatchObject({
      name: '自动保存场次',
      link: logUrl + 'ok',
      sourceType: 'online',
      status: 'valid',
      cacheSourceUrl: logUrl + 'ok',
      fetchedAt: expect.any(String),
      rawContent: { sourceUrl: logUrl + 'ok', messages }
    })

    await addOnline(page, '仅存链接场次', 'unchecked', true)
    await expect(recordRow(page, '仅存链接场次').locator('.status-pending')).toBeVisible()
    await expectRequests(app, ['ok'])
    const pending = (await readRecords(page)).find(row => row.link === logUrl + 'unchecked')
    expect(pending).toMatchObject({ status: 'pending', sourceType: 'online', name: '仅存链接场次' })
    expect(pending?.rawContent).toBeUndefined()
    expect(pending?.fetchedAt).toBeUndefined()

    // 上一场的取消勾选不得改变下一场默认值。网络失败只更新状态，不丢失新建场次。
    await addOnline(page, '断网场次', 'offline')
    await expect(recordRow(page, '断网场次').locator('.status-fetch_failed')).toBeVisible()
    await expectRequests(app, ['ok', 'offline'])
    const failed = (await readRecords(page)).find(row => row.link === logUrl + 'offline')
    expect(failed).toMatchObject({
      name: '断网场次', status: 'fetch_failed', sourceType: 'online', lastError: '网络连接失败'
    })
    expect(failed?.rawContent).toBeUndefined()
    expect(failed?.fetchedAt).toBeUndefined()

    await recordRow(page, '自动保存场次').getByRole('button', { name: '编辑', exact: true }).click()
    const edit = page.getByRole('dialog', { name: '编辑场次', exact: true })
    await expect(edit.getByLabel('海豹完整网址')).toHaveValue(logUrl + 'ok')
    await expect(edit.getByRole('checkbox', { name: option, exact: true })).toHaveCount(0)
    await edit.getByLabel('场次名称').fill('改名后的场次')
    await edit.getByRole('button', { name: '保存场次', exact: true }).click()
    await expect(edit).toHaveCount(0)
    await expect(recordRow(page, '改名后的场次').locator('.status-valid')).toBeVisible()
    await expectRequests(app, ['ok', 'offline'])
    beforeRestart = await readRecords(page)
    expect(beforeRestart).toHaveLength(3)
    const renamed = beforeRestart.find(row => row.id === first!.id)
    expect(renamed?.name).toBe('改名后的场次')
    expect(renamed?.rawContent).toEqual(first!.rawContent)
    expect(renamed?.fetchedAt).toBe(first!.fetchedAt)
  })

  // 刚保存就退出，不能将最新修改留在 1.5 秒的空闲计时器里。
  const folder = path.join(directory, 'data', 'auto-backups')
  const backups = fs.readdirSync(folder).filter(name => name.endsWith('.json'))
  expect(backups.length).toBeGreaterThan(0)
  const latest = backups.map(name => path.join(folder, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]!
  expect(JSON.parse(fs.readFileSync(latest, 'utf8')).records).toEqual(JSON.parse(JSON.stringify(beforeRestart!)))

  await withDesktop(directory, async (page, app) => {
    await expect(recordRow(page, '断网场次').locator('.record-link')).toHaveText(logUrl + 'offline')
    await expect(recordRow(page, '仅存链接场次').locator('.status-pending')).toBeVisible()
    expect(await readRecords(page)).toEqual(beforeRestart)
    await recordRow(page, '改名后的场次').locator('.record-name').click()
    const paragraphs = page.locator('.log-preview article')
    await expect(paragraphs).toHaveCount(messages.length)
    for (const [i, message] of messages.entries()) {
      await expect(paragraphs.nth(i)).toContainText(message.displayName)
      await expect(paragraphs.nth(i)).toContainText(message.text)
    }
    await expectRequests(app, [])
  })
})
