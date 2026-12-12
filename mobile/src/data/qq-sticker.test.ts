import { describe, expect, it } from 'vitest'
import { readingPreset } from '../../../src/shared/reading-preset'
import { DEFAULT_FILTER_PRESET, type NormalizedLog, type SessionRecord } from '../../../src/shared/types'
import { applyLogFilters, plainMessages, sourceMessageForEdit } from '../../../src/shared/log-filter'
import { parseManual } from '../../../src/shared/logbook-manual'
import { renderLogText } from '../../../src/shared/document-renderer'
import { recordMessages } from './search'
import { projectSearchTuples } from './search-projection-messages'
import { createExport } from './export'
import type { ModuleRecord } from '../../../src/shared/types'

const tag =
  '<img src="file://D:\\QQ file\\123456\\nt_qq\\nt_data\\Emoji\\emoji-recv\\2026-01\\Ori\\abc.jpg" />'
const photo = '<img src="file:///D:/QQ%20file/123456/nt_qq/nt_data/Pic/2026-01/Ori/photo.jpg" />'
const preset = { ...DEFAULT_FILTER_PRESET, hideTime: true, hideEmpty: false, hideStickers: true }
function log(text: string): NormalizedLog {
  return {
    parserVersion: 2,
    messages: [
      {
        id: 'a',
        order: 0,
        displayName: '甲',
        type: 'text',
        text,
        isDiceCommand: false,
        isOffTopic: false,
        images: []
      }
    ]
  }
}
describe('QQ 本地表情标签', () => {
  it('已保存 QQ 正文和导出保留同条文字，再次显示时能取回完整原文', () => {
    const source = '甲: 01-18 20:10:00\r\n线索\r\n\r\n' + tag + '\r\n\r\n乙: 01-18 20:11:00\r\n' + tag
    const parsed = parseManual(source, 'qq').log!
    const original = JSON.stringify(parsed)
    expect(applyLogFilters(parsed, preset).map((m) => m.text)).toEqual(['线索'])
    expect(renderLogText(parsed, preset)).toBe('甲\r\n线索')
    expect(applyLogFilters(parsed, { ...preset, hideStickers: false }).map((m) => m.text)).toEqual(
      parsed.messages.map((m) => m.text)
    )
    expect(JSON.stringify(parsed)).toBe(original)
  })
  it('不依赖隐藏空白开关，兼容旧记录、斜杠、大小写、属性以及空格', () => {
    const variant = "<IMG alt='表情' SRC = 'file:///E:/QQ%20file/Emoji/EMOJI-RECV/Ori/a.WeBP' width='25'>"
    for (const parserVersion of [1, 2]) {
      expect(applyLogFilters({ ...log(' \u200b' + variant + tag), parserVersion }, preset)).toEqual([])
    }
    expect(applyLogFilters(log('前' + variant + '中' + tag + '后'), preset)[0]?.text).toBe('前中后')
  })
  it('只去掉标签所在行，保留其他段落、换行和文字', () => {
    const text = tag + '\r\n甲\r\n\r\n乙\r\n' + tag + '\r\n丙\r\n\r\n' + tag
    expect(applyLogFilters(log(text), preset)[0]?.text).toBe('甲\r\n\r\n乙\r\n丙')
  })
  it('收取、收藏、商城表情均按标签和目录识别，不依赖后缀', () => {
    for (const dir of ['emoji-recv', 'personal_emoji', 'personal-emoji', 'marketface', 'other-cache']) {
      for (const ext of ['.jpg', '.JPEG', '.png', '.gif', '.webp', '.bmp', '.apng', '.dat', '.new', '']) {
        const img = tag.replace('emoji-recv', dir).replace('abc.jpg', 'abc' + ext)
        expect(applyLogFilters(log(img), preset)).toEqual([])
        expect(applyLogFilters(log(img), { ...preset, hideStickers: false })[0]?.text).toBe(img)
      }
    }
    const encoded = '<img src="file:///D:/nt_data%5CEmoji%5Cmarketface%5C22%5Cabcdef?x=1">'
    expect(applyLogFilters(log(encoded), preset)).toEqual([])
    expect(applyLogFilters(log(photo.replace('photo.jpg', 'photo.gif')), preset)).toHaveLength(1)
    expect(
      applyLogFilters(log(photo.replace('photo.jpg', 'photo?ref=/nt_data/Emoji/emoji-recv/a.jpg')), preset)
    ).toHaveLength(1)
  })
  it('纯文本编辑取回原行全部内容，保留被隐藏的标签', () => {
    const manualContent = tag + '\r\n\r\n前' + tag + '后'
    const record = { manualContent } as SessionRecord
    const visible = plainMessages(manualContent, preset)
    expect(visible.map((row) => row.text)).toEqual(['前后'])
    expect(sourceMessageForEdit(record, visible[0]!.id)?.text).toBe('前' + tag + '后')
    expect(sourceMessageForEdit(record, 'manual-9')).toBeUndefined()
  })
  it('底层仍兼容旧版分开的筛选参数', () => {
    const mixed = log('文字' + photo + tag)
    expect(applyLogFilters(mixed, preset)[0]?.text).toBe('文字' + photo)
    expect(applyLogFilters(mixed, { ...preset, hideStickers: false, hideImages: true })[0]?.text).toBe(
      '文字' + tag
    )
    expect(applyLogFilters(mixed, { ...preset, hideImages: true })[0]?.text).toBe('文字')
    mixed.messages[0]!.images.push({ url: 'https://example.org/photo.jpg' })
    mixed.messages[0]!.text = tag
    expect(applyLogFilters(mixed, preset)[0]?.images).toEqual(mixed.messages[0]!.images)
  })
  it('文字、远程地址、其他属性和不完整标签不受影响', () => {
    const text = [
      '线索.jpg',
      'D:/Emoji/emoji-recv/test.jpg',
      '<img src="https://example.org/Emoji/emoji-recv/a.jpg">',
      '<img alt=" src=\'file:///D:/Emoji/emoji-recv/a.jpg\'" src="note.jpg">',
      tag.replace('src=', 'data-src='),
      tag.slice(0, -1)
    ].join('\n')
    expect(applyLogFilters(log(text), preset)[0]?.text).toBe(text)
  })
  it('纯文本中的标签也服从筛选，并保持定位正确', () => {
    const record = { manualContent: '一\n' + tag + '\n二' } as SessionRecord
    expect(recordMessages(record, preset).map((m) => m.id)).toEqual(['manual-0', 'manual-2'])
  })
  it('原生搜索消息与阅读器一致', () => {
    const rows = [tag, '前\n' + tag + '\n后'].map((text) => [null, '甲', null, text, false, false, false])
    expect(projectSearchTuples(rows, preset, 2)).toEqual([{ header: '甲', text: '前\n后' }])
  })
  it('普通 TXT 导出遵循选项，原始 JSON 保留标签', async () => {
    const module = { name: '测试模组' } as ModuleRecord
    const record = { name: '第一场', manualContent: '一\n' + tag + '\n二' } as SessionRecord
    const txt = await createExport(module, [record], preset, 'txt')
    const raw = await createExport(module, [record], preset, 'raw')
    expect(new TextDecoder().decode(txt.bytes)).toBe('一\n二')
    expect(JSON.parse(new TextDecoder().decode(raw.bytes)).messages[0].text).toBe(record.manualContent)
  })
})

describe('统一阅读设置', () => {
  it('旧开关任一开启就隐藏图片和表情，手动关闭可完整恢复，保留混排原文', () => {
    const text = '线索' + photo + '[图片]' + tag + '[表情包]🌙'
    const source = log(text)
    source.messages[0]!.images = [{ url: 'https://example.invalid/photo.png' }]
    for (const legacy of [
      { hideImages: true },
      { hideImages: false, hideStickers: true },
      { hideImages: true, hideStickers: false },
      { hideImages: true, hideStickers: true }
    ]) {
      const preset = readingPreset({ ...DEFAULT_FILTER_PRESET, ...legacy })
      expect(preset).toMatchObject({ hideImages: true, hideStickers: true })
      for (const parserVersion of [1, 2]) {
        const input = { ...source, parserVersion }
        expect(applyLogFilters(input, preset)).toMatchObject([{ text: '线索🌙', images: [] }])
        expect(renderLogText(input, preset)).toBe('甲\r\n线索🌙')
        const reset = readingPreset(preset, { hideImages: false })
        expect(reset).toMatchObject({ hideImages: false, hideStickers: false })
        expect(applyLogFilters(input, reset)).toMatchObject([{ text, images: source.messages[0]!.images }])
        expect(readingPreset(reset, { hideImages: true })).toEqual(preset)
      }
    }
    expect(source.messages[0]!.text).toBe(text)
    expect(source.messages[0]!.images).toHaveLength(1)
  })
  it('系统消息仅隐藏明确通知，保留骰子检定和提及撤回的普通台词', () => {
    const settings = readingPreset(DEFAULT_FILTER_PRESET, { hideSystem: true })
    for (const text of [
      '[系统消息]你已被邀请加入群聊', '[群通知]今晚跑团', '你撤回了一条消息',
      '“团员”撤回了一条消息', '团员加入了本群', '团员退出了本群'
    ]) {
      expect(applyLogFilters(log(text), settings)).toEqual([])
      expect(applyLogFilters(log(text), DEFAULT_FILTER_PRESET)[0]?.text).toBe(text)
    }
    for (const text of ['D100=15/50 成功', '他说你撤回了一条消息', 'KP 提到了[群通知]', '她加入了本群，正要说话'])
      expect(applyLogFilters(log(text), settings)[0]?.text).toBe(text)
  })
})
