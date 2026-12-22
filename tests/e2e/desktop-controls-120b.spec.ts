import { _electron as electron, test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { syntheticMindmap } from './synthetic-mindmap'

const root = path.resolve(import.meta.dirname, '../..')
const controls = [
  'button',
  '[role="button"]',
  '[role="combobox"]',
  '[role="option"]',
  'input[type=submit]',
  'input[type=button]',
  'label.file-button',
  'select',
  'summary',
  'a[href]'
].join(',')
const button = (host: Page | Locator, name: string) => host.getByRole('button', { name, exact: true })

/** Count visible controls separately from the painted frame and the clickable area. */
async function measure(targets: Locator) {
  return targets.evaluateAll((elements) =>
    elements.flatMap((target) => {
      const el = target as HTMLElement
      const r = el.getBoundingClientRect()
      const css = getComputedStyle(el)
      if (!r.width || !r.height || css.visibility !== 'visible') return []
      let left = Math.max(0, r.left)
      let right = Math.min(innerWidth, r.right)
      let top = Math.max(0, r.top)
      let bottom = Math.min(innerHeight, r.bottom)
      for (let a = el.parentElement; a; a = a.parentElement) {
        const s = getComputedStyle(a)
        if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return []
        const b = a.getBoundingClientRect()
        if (s.overflowX !== 'visible') {
          left = Math.max(left, b.left)
          right = Math.min(right, b.right)
        }
        if (s.overflowY !== 'visible') {
          top = Math.max(top, b.top)
          bottom = Math.min(bottom, b.bottom)
        }
        if (s.position === 'fixed') break
      }
      if (right <= left || bottom <= top) return []
      const centerX = r.left + r.width / 2
      const centerY = r.top + r.height / 2
      const hit = (x: number, y: number) => el.contains(document.elementFromPoint(centerX + x, centerY + y))
      const bounds = [0, -11.99, 11.99]
      const frame = getComputedStyle(el, '::before')
      const inner =
        frame.content !== 'none' && frame.position === 'absolute' && frame.pointerEvents === 'none'
      const inset = inner ? (Number.parseFloat(frame.top) || 0) + (Number.parseFloat(frame.bottom) || 0) : 0
      const overflow = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
      const expanded = ['::before', '::after'].some((pseudo) => {
        const area = getComputedStyle(el, pseudo)
        return (
          area.content !== 'none' &&
          area.position === 'absolute' &&
          area.pointerEvents !== 'none' &&
          Number.parseFloat(area.top) < 0 &&
          Number.parseFloat(area.left) < 0
        )
      })
      return [
        {
          name: (el.getAttribute('aria-label') || el.innerText || el.title || el.className || el.tagName)
            .trim()
            .slice(0, 65),
          className: el.className,
          parent: el.parentElement?.className,
          width: r.width,
          height: r.height,
          frameHeight: r.height - inset,
          x: r.x,
          y: r.y,
          centerY,
          font: css.fontSize,
          lineHeight: css.lineHeight,
          disabled: el.matches(':disabled,[aria-disabled="true"]'),
          element: el.tagName,
          role: el.getAttribute('role'),
          inViewport: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
          inScrollPane:
            left <= r.left + 1 && right >= r.right - 1 && top <= r.top + 1 && bottom >= r.bottom - 1,
          clipped: overflow,
          expanded,
          labelOverflow: Boolean(el.innerText.trim()) && overflow,
          centerHit: hit(0, 0),
          hit24: bounds.every((x) => bounds.every((y) => hit(x, y))),
          expandedHit: hit(-12.5, 0) && hit(12.5, 0) && hit(0, 12.5) && hit(0, -12.5)
        }
      ]
    })
  )
}

type Sample = Awaited<ReturnType<typeof measure>>[number]

function aligned(rows: Sample[], count: number) {
  expect(rows, 'Missing controls in group').toHaveLength(count)
  for (const item of rows) {
    expect(item.inViewport, item.name + ' outside viewport').toBe(true)
    expect(item.inScrollPane, item.name + ' partly scrolled out of view').toBe(true)
    expect(item.clipped, item.name + ' overflow').toBe(false)
    expect(item.centerHit, item.name + ' obscured').toBe(true)
    expect(item.hit24, item.name + ' must cover all nine points in a 24px square').toBe(true)
    expect(item.width, item.name + ' width').toBeGreaterThanOrEqual(24)
    expect(item.height, item.name + ' height').toBeGreaterThanOrEqual(24)
    expect(Math.abs(item.height - rows[0]!.height), item.name + ' height difference').toBeLessThanOrEqual(1)
    // A second line is legitimate on a narrow screen. Within each line the centres must match.
    for (const other of rows) {
      if (other === item || Math.abs(item.centerY - other.centerY) >= item.height - 1) continue
      expect(Math.abs(item.centerY - other.centerY), item.name + ' vertical alignment').toBeLessThanOrEqual(1)
      expect(
        Math.min(item.x + item.width, other.x + other.width) - Math.max(item.x, other.x),
        item.name + ' overlap'
      ).toBeLessThanOrEqual(1)
    }
  }
}

async function prepare(page: Page, folder: string) {
  const archive = path.join(folder, 'archive')
  const file = path.join(folder, 'control-fixture.txt')
  fs.mkdirSync(archive)
  fs.writeFileSync(file, 'Sample file for the resources controls')
  await page.evaluate(
    async ({ archive, file }) => {
      const coc = window.coc
      const empty = await coc.app.snapshot()
      if (empty.modules.length || empty.characters.length || empty.notes.length || empty.resources.length) {
        throw new Error('The control test must start with an empty store')
      }
      await coc.settings.update({ archiveDirectory: archive })
      const module = await coc.modules.create({ name: '公开样本·港口来信', playStatus: 'running' })
      await coc.records.create({
        moduleId: module.id,
        name: '雾中往事',
        manualFormat: 'qq',
        manualContent: '甲 2026-01-10 12:00:00\n风暴来了。\n乙 2026-01-10 12:00:02\n我去收网。'
      })
      await coc.characters.create({ name: '公开样本·观察员', edition: 7 })
      const canvas = document.createElement('canvas')
      canvas.width = 240
      canvas.height = 65
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#7653cf'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = 'white'
      ctx.font = '16px sans-serif'
      ctx.fillText('公开测试图片', 18, 37)
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]!), (c) => c.charCodeAt(0))
      const image = await coc.files.pasteNoteImage({ name: '公开示例.png', bytes })
      await coc.notes.create({
        moduleName: module.name,
        noteDate: '2026-01-10',
        content: '今日闲记',
        images: [image]
      })
      await coc.resources.create({ moduleId: module.id, kind: 'file', title: '公开附件', path: file })
    },
    { archive, file }
  )
  await page.reload()
}

for (const [width, height, font, mode] of [
  [960, 640, '特大', '深色'],
  [1440, 900, '标准', '浅色']
] as const) {
  test(
    '桌面操作区·' + width + '·' + font + '·' + mode + '·通知、行操作、批量、删除与图标可点击',
    async () => {
      const home = fs.mkdtempSync(path.join(process.env.COC_BUTTON_AUDIT_DIR || os.tmpdir(), 'buttons-'))
      const executable = process.env.COC_E2E_EXECUTABLE
      const noSandbox = process.env.COC_E2E_NO_SANDBOX === '1'
      const data: { name: string; samples: Sample[] }[] = []
      const errors: string[] = []
      const asar = executable && path.join(path.dirname(executable), 'resources', 'app.asar')
      const proof = {
        viewport: [width, height],
        font,
        mode,
        asarSha256: asar ? createHash('sha256').update(fs.readFileSync(asar)).digest('hex') : undefined,
        noSandbox,
        data,
        errors
      }
      const app = await electron.launch({
        cwd: root,
        executablePath: executable || path.join(root, 'node_modules/electron/dist/electron.exe'),
        args: [
          ...(executable ? [] : ['.']),
          '--user-data-dir=' + home,
          ...(noSandbox ? ['--no-sandbox'] : [])
        ],
        env: { ...process.env, COC_E2E_BACKGROUND: '1', PORTABLE_EXECUTABLE_DIR: home, TEMP: home, TMP: home }
      })
      try {
        await expect
          .poll(() => app.windows().some((w) => w.url().includes('/renderer/index.html')), { timeout: 25000 })
          .toBe(true)
        const page = app.windows().find((w) => w.url().includes('/renderer/index.html'))!
        page.on('pageerror', (err) => errors.push(err.message))
        await app.evaluate(
          ({ BrowserWindow }, [w, h]) => {
            const win = BrowserWindow.getAllWindows().find((x) =>
              x.webContents.getURL().includes('/renderer/index.html')
            )!
            if (win.isVisible() || win.isFocusable())
              throw Error('Expected a hidden, non-focusable QA window')
            win.setSize(w!, h!)
          },
          [width, height]
        )
        await prepare(page, home)
        const collect = async (name: string, targets?: Locator, screenshot = true) => {
          await page.evaluate(async () => {
            await document.fonts.ready
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
          })
          const samples = await measure(page.locator(controls))
          data.push({ name, samples })
          const requested = targets ? await measure(targets) : samples
          if (targets) data.push({ name: name + '-selected', samples: requested })
          if (screenshot)
            await page.screenshot({
              path: test.info().outputPath(name + '.png'),
              animations: 'disabled',
              scale: 'css'
            })
          // Dialog backdrops, disabled actions and scroll edges are reported separately.
          // Also verify every fully exposed control outside the targeted group.
          for (const sample of samples) {
            if (!sample.inScrollPane || !sample.centerHit || sample.disabled) continue
            expect(sample.hit24, name + ' · ' + sample.name + ' incomplete 24px target').toBe(true)
            expect(sample.labelOverflow, name + ' · ' + sample.name + ' text overflow').toBe(false)
          }
          return requested
        }
        const click = async (name: string, owner: Page | Locator = page) => button(owner, name).click()
        await click('数据与设置')
        await click(mode)
        await expect(button(page, mode)).toHaveClass(/active/)
        await click(font)
        await expect(button(page, font)).toHaveAttribute('aria-pressed', 'true')
        await collect('settings', undefined, false)
        await click('跑团记录汇总')
        const row = page.locator('.row-actions').first()
        await expect(row).toBeVisible()
        const module = page.locator('.module-actions').first().locator('button')
        aligned(await collect('module', module), 5)
        const records = row.locator('button')
        expect(await records.count()).toBeGreaterThanOrEqual(7)
        aligned(await collect('record', records, false), await records.count())
        const search = page.getByPlaceholder('全模组正文搜索')
        await search.fill('风暴')
        const clear = page.locator('.module-search-clear')
        await expect(clear).toBeVisible()
        const clearBox = await collect('module-search-clear', clear)
        aligned(clearBox, 1)
        expect(clearBox[0]!.height).toBeGreaterThanOrEqual(27)
        expect(clearBox[0]!.width).toBeGreaterThanOrEqual(27)
        const searchRect = (await search.boundingBox())!
        expect(clearBox[0]!.x + clearBox[0]!.width).toBeLessThan(searchRect.x + searchRect.width)
        expect(Math.abs(clearBox[0]!.centerY - (searchRect.y + searchRect.height / 2))).toBeLessThan(1)
        await clear.click()
        await expect(search).toHaveValue('')
        await expect(clear).toHaveCount(0)
        await click('批量检测')
        const batch = page.getByRole('dialog', { name: '批量检测' })
        await expect(batch).toBeVisible()
        aligned(await collect('batch', batch.locator('.dialog-tabs button')), 2)
        await click('单链接检测', batch)
        aligned(await collect('batch-single', batch.locator('.modal-actions button')), 2)
        await click('取消', batch)
        await page.locator('.record-name').first().click()
        await page.locator('.log-preview article').first().dblclick()
        const edit = page.locator('.modal-actions').filter({ has: page.locator('.delete-line') })
        await expect(edit).toBeVisible()
        aligned(await collect('edit-message', edit.locator('button')), 3)
        await click('取消', edit)
        await click('关闭对话框')
        await click('调查员角色卡')
        await page.locator('.character-card-main').first().click()
        const card = page.getByRole('dialog', { name: '调查员角色卡', exact: true })
        await expect(card).toBeVisible()
        const headerButtons = await collect(
          'character-career-image',
          card.getByRole('button', { name: /^(调查员生涯|生成长图)$/ }),
          false
        )
        aligned(headerButtons, 2)
        expect(headerButtons[0]!.width).toBeCloseTo(headerButtons[1]!.width, 0)
        expect(headerButtons[0]!.centerY).toBeCloseTo(headerButtons[1]!.centerY, 0)
        aligned(await collect('editor-' + width, card.locator('.modal-actions button')), 3)
        const inside = async (target: Locator) => {
          await target.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
        }
        for (const [section, add, target] of [
          ['weapon', '.add-weapon', '.weapon-row'],
          ['skill', '.add-skill', '.skill-row'],
          ['item', '.add-item', '.item-row']
        ] as const) {
          const rows = card.locator(target).filter({ has: page.locator('.neutral-delete') })
          const initial = await rows.count()
          await card.locator(add).click()
          await expect(rows).toHaveCount(initial + 1)
          const last = rows.last()
          const remove = last.locator('.neutral-delete')
          await inside(remove)
          const [box] = await collect('character-' + section, remove)
          expect(box).toBeDefined()
          expect(box!.hit24, section + ' must cover the full 24px square').toBe(true)
          expect(box!.expandedHit, section + ' must accept points beyond the visible frame').toBe(true)
          const input = last.locator('input').last()
          expect(
            await input.evaluate((el) => {
              const r = el.getBoundingClientRect()
              return el.contains(document.elementFromPoint(r.right - 2, r.top + r.height / 2))
            }),
            section + ' input right edge remains usable'
          ).toBe(true)
          await page.mouse.click(box!.x + box!.width / 2 + 12.5, box!.centerY)
          await expect(rows).toHaveCount(initial)
        }
        await click('生成长图', card)
        const cardToast = page.locator('.notice.card-share-notice')
        await expect(button(cardToast, '查看文件')).toBeVisible()
        const [closeCard] = await collect('character-toast', button(cardToast, '关闭提示'))
        expect(closeCard?.hit24).toBe(true)
        await click('关闭提示', cardToast)
        await expect(cardToast).toHaveCount(0)
        await click('取消', card)
        await click('跑团闲记')
        await page.locator('.note-card-main').first().click()
        const note = page.locator('.note-card-editing')
        const image = note.locator('.note-image-item img')
        await expect.poll(() => image.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBe(240)
        const removeImage = note.locator('.note-image-item button')
        await inside(removeImage)
        const [imageButton] = await collect('note-image', removeImage)
        expect(imageButton?.hit24).toBe(true)
        await removeImage.click()
        await expect(removeImage).toHaveCount(0)
        await inside(note.locator('.note-card-actions'))
        aligned(await collect('note-actions', note.locator('.note-card-actions button')), 3)
        await click('保存', note)
        const dismiss = button(page.locator('.notice'), '关闭提示')
        await expect(dismiss).toBeVisible()
        const [notification] = await collect('note-toast', dismiss)
        expect(notification?.hit24).toBe(true)
        await dismiss.click()
        await expect(dismiss).toHaveCount(0)
        await click('资料汇总')
        const tile = page.locator('.resource-tile').first()
        await expect(tile).toBeVisible()
        await tile.hover()
        const actions = tile.locator('.resource-tile-actions')
        await expect(actions).toHaveCSS('pointer-events', 'auto')
        await expect(actions).toHaveCSS('opacity', '1')
        const tools = await collect('resource-actions', actions.locator('button'))
        aligned(tools, 4)
        const pencil = tile.getByRole('button', { name: /修改 .* 的信息/ })
        await pencil.click()
        const dialog = page.getByRole('dialog', { name: '修改资料信息' })
        await expect(dialog).toBeVisible()
        await collect('resource-editor')
        await click('取消', dialog)
        await expect(dialog).toBeHidden()
        await page.evaluate(async (file) => {
          await window.coc.resources.create({ kind: 'mindmap', title: '公开导图', path: file })
        }, syntheticMindmap(home))
        await page.reload()
        await click('资料汇总')
        await page.locator('.resource-tile').filter({ hasText: '公开导图' }).dblclick()
        await page.getByLabel('在当前导图内搜索节点文字').fill('调查员')
        const hits = page.locator('.mindmap-hits .mindmap-hit')
        await expect(hits).toHaveCount(40)
        const list = page.locator('.mindmap-hits')
        expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
        const first = await collect('mindmap-first', hits.first())
        aligned(first, 1)
        expect(first[0]!.height).toBeGreaterThanOrEqual(27)
        await hits.last().scrollIntoViewIfNeeded()
        const last = await collect('mindmap-last', hits.last())
        aligned(last, 1)
        expect(last[0]!.height).toBeGreaterThanOrEqual(27)
        expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
        await hits.last().click()
        await expect(hits.last()).toHaveClass(/active/)
        await click('关闭预览')
        expect(
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().every((w) => !w.isVisible())
          )
        ).toBe(true)
        expect(errors).toEqual([])
      } finally {
        fs.writeFileSync(test.info().outputPath('buttons.json'), JSON.stringify(proof, null, 2))
        await app.close()
      }
    }
  )
}
