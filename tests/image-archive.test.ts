import fs from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { archiveImage, checkImage } from '../src/main/image-archive'
import { starCredit } from '../src/shared/image-png'
import type { AppRepository } from '../src/main/repository'

function makeFixture(credits: string[] = [], trailing = false, width = 1080) {
  function block(name: string, bytes: Buffer) {
    const frame = Buffer.alloc(bytes.length + 12)
    frame.writeUInt32BE(bytes.length)
    frame.write(name, 4)
    bytes.copy(frame, 8)
    frame.writeUInt32BE(crc32(frame.subarray(4, 8 + bytes.length)), 8 + bytes.length)
    return frame
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(1, 4)
  header[8] = 8
  header[9] = 2
  const notes = credits.map((text) => block('tEXt', Buffer.from(text, 'latin1')))
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    block('IHDR', header),
    ...(trailing ? [] : notes),
    block('IDAT', deflateSync(Buffer.alloc(1 + width * 3))),
    ...(trailing ? notes : []),
    block('IEND', Buffer.alloc(0))
  ])
}

it('只接受原版 1080 与高清版 2160 两种长图宽度', () => {
  for (const width of [1080, 2160]) {
    expect(checkImage(makeFixture([], false, width))).toBe(true)
    expect(checkImage(makeFixture([starCredit], false, width))).toBe(true)
  }
  for (const width of [0, 1079, 1081, 1620, 2159, 2161, 3240]) {
    expect(checkImage(makeFixture([starCredit], false, width))).toBe(false)
  }
})

it('仅接受完整的应用长图，校验每个 PNG 块和结尾', () => {
  const png = makeFixture()
  expect(checkImage(png)).toBe(true)
  expect(checkImage(png.subarray(0, -1))).toBe(false)
  expect(checkImage(Buffer.concat([png, Buffer.of(1)]))).toBe(false)
  const changed = Buffer.from(png)
  changed[42] = changed[42]! ^ 1
  expect(checkImage(changed)).toBe(false)
})

it('星轨长图只接收紧随图片头、内容固定且不重复的署名', () => {
  const good = makeFixture([starCredit])
  expect(checkImage(good)).toBe(true)
  expect(checkImage(makeFixture([starCredit, starCredit]))).toBe(false)
  expect(checkImage(makeFixture([starCredit], true))).toBe(false)
  expect(checkImage(makeFixture([starCredit + 'x']))).toBe(false)
  expect(checkImage(makeFixture(['Comment\0other']))).toBe(false)
  good[41] = good[41]! ^ 1
  expect(checkImage(good)).toBe(false)
})

it('当天导出报告按范围区分，同名文件和已登记的路径都避让', () => {
  const root = path.resolve(import.meta.dirname, '../work')
  fs.mkdirSync(root, { recursive: true })
  const archiveDirectory = fs.mkdtempSync(path.join(root, 'image-repeat-'))
  const entries: { path: string }[] = []
  const repo = {
    getSettings: () => ({ archiveDirectory }),
    archiveEntriesFor: () => entries,
    addArchiveEntry: (entry: { path: string }) => {
      entries.push(entry)
      return entry
    }
  } as unknown as AppRepository
  const title = '跑团报告 · 2022 年-全桌'
  const png = makeFixture([starCredit])
  try {
    const first = archiveImage(repo, title, png)
    expect(path.basename(first.path)).toMatch(/^\d{8}-COC-跑团报告 · 2022 年-全桌\.png$/)
    const second = archiveImage(repo, title, png)
    expect(second.path).toBe(first.path.replace('.png', ' (2).png'))
    expect(fs.readFileSync(first.path)).toEqual(png)
    fs.unlinkSync(second.path)
    expect(archiveImage(repo, title, png).path).toBe(first.path.replace('.png', ' (3).png'))
    expect(archiveImage(repo, '我的跑团报告 · 2022 年-个人', png).path).toBe(
      first.path.replace('跑团报告', '我的跑团报告').replace('全桌', '个人')
    )
  } finally {
    for (const entry of entries) {
      if (path.dirname(entry.path) === archiveDirectory && fs.existsSync(entry.path))
        fs.unlinkSync(entry.path)
    }
    fs.rmdirSync(archiveDirectory)
  }
})

it('归档登记失败回滚本次新建文件，保留相同名称的原图', () => {
  const root = path.resolve(import.meta.dirname, '../work')
  fs.mkdirSync(root, { recursive: true })
  const archiveDirectory = fs.mkdtempSync(path.join(root, 'image-archive-'))
  const file = path.join(archiveDirectory, 'COC-公开场次.png')
  fs.writeFileSync(file, 'old', { flag: 'wx' })
  let tried = false
  const repo = {
    getSettings: () => ({ archiveDirectory }),
    archiveEntriesFor: () => [],
    addArchiveEntry: () => {
      tried = true
      throw new Error('写入数据库失败')
    }
  } as unknown as AppRepository
  try {
    expect(() => archiveImage(repo, '公开场次', makeFixture())).toThrow('长图未保存')
    expect(tried).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('old')
    expect(fs.readdirSync(archiveDirectory)).toEqual(['COC-公开场次.png'])
  } finally {
    fs.unlinkSync(file)
    fs.rmdirSync(archiveDirectory)
  }
})
