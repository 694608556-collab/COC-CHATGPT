import { test, expect, _electron as electron } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createInflate } from 'node:zlib'
import { mainWindow } from './main-window'

test('角色卡长图单击归档并回读，重复导出不覆盖原图', async () => {
  const root = path.resolve(import.meta.dirname, '../..')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  const directory = fs.mkdtempSync(path.join(root, 'work', 'image-e2e-'))
  const app = await electron.launch({
    executablePath:
      process.env.COC_E2E_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [
      ...(process.env.COC_E2E_EXECUTABLE ? [] : ['.']),
      '--user-data-dir=' + directory,
      ...(process.env.COC_E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
    ],
    cwd: root,
    env: { ...process.env, TEMP: directory, TMP: directory, PORTABLE_EXECUTABLE_DIR: directory }
  })
  try {
    const page = await mainWindow(app)
    const archiveDirectory = path.join(directory, 'archive')
    const cardId = await page.evaluate(async (archiveDirectory) => {
      await window.coc.settings.update({ archiveDirectory, autoBackup: { enabled: false } })
      const card = await window.coc.characters.create({ name: '公开调查员', edition: 6 })
      return card.id
    }, archiveDirectory)
    await page.reload()
    await page.getByRole('button', { name: '调查员角色卡', exact: true }).click()
    await page.locator('.character-card-main').filter({ hasText: '公开调查员' }).click()
    const dialog = page.getByRole('dialog', { name: '调查员角色卡' })
    await dialog.getByRole('button', { name: '+ 添加物品', exact: true }).click()
    const fields = dialog.locator('.character-detail-grid')
    await fields.locator('.item-row input').first().fill('随身笔记本')
    await fields.locator('.background-description input').fill('公开测试的个人描述')
    const samples = await fields.evaluate((node) => {
      const inspectText = (el: Element) => {
        const s = getComputedStyle(el)
        return [s.fontSize, s.fontWeight, s.fontFamily, s.lineHeight]
      }
      const item = node.querySelector('.item-row input')!
      return {
        reference: inspectText(item),
        height: item.getBoundingClientRect().height,
        rows: Array.from(node.querySelectorAll('.background-field'), (label) => {
          const input = label.querySelector('input')!
          return { label: inspectText(label), value: inspectText(input), height: input.getBoundingClientRect().height }
        })
      }
    })
    expect(samples.rows).toHaveLength(9)
    for (const row of samples.rows) {
      expect(row.label).toEqual(samples.reference)
      expect(row.value).toEqual(samples.reference)
      expect(row.height).toBe(samples.height)
    }
    await fields.screenshot({ path: test.info().outputPath('character-fields.png'), animations: 'disabled' })
    const save = dialog.getByRole('button', { name: '生成长图' })
    const firstPath: string[] = []
    for (const story of ['短故事', '故事超过一页。\n'.repeat(95) + '完整保留！']) {
      await dialog.locator('.story-textarea').fill(story)
      await save.click()
      await expect(dialog.getByRole('status')).toContainText('长图已保存至归档目录')
      const entries = await page.evaluate(
        async (id) =>
          (await window.coc.app.snapshot()).archiveEntries.filter(
            (entry) => entry.ownerId === id && entry.format === 'png'
          ),
        cardId
      )
      expect(entries.length).toBe(firstPath.length + 1)
      const entry = entries.find((e) => !firstPath.includes(e.path))!
      firstPath.push(entry.path)
      expect(path.dirname(entry.path)).toBe(archiveDirectory)
      expect(path.basename(entry.path)).toMatch(/^\d{8}-COC-公开调查员-角色卡(?: \(2\))?\.png$/)
      const png = fs.readFileSync(entry.path)
      expect(createHash('sha256').update(png).digest('hex')).toBe(entry.hash)
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      expect(png.toString('ascii', 37, 41)).toBe('tEXt')
      expect(png.toString('latin1', 41, 41 + png.readUInt32BE(33))).toContain(
        'Comment\0Adapted from 4 Point Stars by Steve Schoger, https://heropatterns.com/ (CC BY 4.0'
      )
      const width = png.readUInt32BE(16),
        height = png.readUInt32BE(20)
      expect(width).toBe(2160)
      expect(height % 2).toBe(0)
      expect(height).toBeGreaterThan((firstPath.length === 1 ? 1200 : 5500) * 2)
      const chunks: Buffer[] = []
      for (let pos = 8; pos < png.length; ) {
        const end = pos + 8 + png.readUInt32BE(pos)
        if (png.toString('ascii', pos + 4, pos + 8) === 'IDAT') chunks.push(png.subarray(pos + 8, end))
        pos = end + 4
      }
      const stride = 1 + width * 3
      let decoded = 0
      for await (const block of Readable.from(chunks).pipe(createInflate({ chunkSize: 65536 }))) {
        for (let offset = (stride - (decoded % stride)) % stride; offset < block.length; offset += stride) {
          if (block[offset] !== 1) throw new Error('角色卡长图的行过滤标记有误')
        }
        decoded += block.length
      }
      expect(decoded).toBe(height * stride)
    }
    expect(firstPath[0]).not.toBe(firstPath[1])
    expect(firstPath[1]).toBe(firstPath[0]!.replace('.png', ' (2).png'))
    expect(fs.existsSync(firstPath[0]!)).toBe(true)
    expect(
      await page.evaluate(
        async (id) => (await window.coc.app.snapshot()).characters.find((c) => c.id === id)?.story,
        cardId
      )
    ).toBe('')
  } finally {
    await app.close()
  }
})
