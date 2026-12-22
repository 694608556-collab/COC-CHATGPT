import { expect, it } from 'vitest'
import { countRecord, emptyStats } from '../src/shared/insights'
import { applyLogFilters } from '../src/shared/log-filter'
import { renderLogText } from '../src/shared/document-renderer'
import { DEFAULT_FILTER_PRESET, type LogMessage, type SessionRecord } from '../src/shared/types'

const wide = {
  ...DEFAULT_FILTER_PRESET,
  hideDiceCommands: false,
  hideImages: false,
  hideTime: false,
  hidePlatformAccount: false,
  simplifyRolls: true
}
const result = '<纸鸢> D100=96/50【大失败】'
const media = [{ url: 'https://example.invalid/private.png', alt: 'private' }]
let seq = 0
function line(displayName: string, text: string, extra: Partial<LogMessage> = {}): LogMessage {
  return {
    id: String(++seq),
    displayName,
    text,
    type: 'text',
    order: seq,
    images: [],
    isOffTopic: false,
    isDiceCommand: text.startsWith('.'),
    ...extra
  }
}
function dice(text: string, images: LogMessage['images'] = []) {
  return line('青钟', text, { raw: { isDice: true }, images, platformAccount: '87654321' })
}
function evaluate(...messages: LogMessage[]) {
  const log = { parserVersion: 2, messages }
  const record = { id: 'r', moduleId: 'm', sourceType: 'online', rawContent: log } as SessionRecord
  const stats = emptyStats()
  const rolls: { actor: string; value: number }[] = []
  countRecord(stats, record, { member: () => {}, roll: (r) => rolls.push(r) })
  return { stats, rolls, view: applyLogFilters(log, wide), log }
}

it.each([
  '设想：' + result,
  '设想 ' + result,
  '我设想一种可能：' + result + '，那我们就撤退。',
  '有一种可能：' + result,
  '倘使 ' + result + '，会怎样？',
  '假设：' + result,
  '复盘：' + result + '，那是上周的事。',
  'KP补充：回顾昨晚的结果：\n' + result,
  '上周那次：' + result,
  result + '，那是上周的事。'
])('保留设想与复盘，不取走后续回执 %s', (text) => {
  const talk = line('KP', text)
  const alone = evaluate(talk)
  expect(alone.stats).toMatchObject({ total: 0, d100: 0, failure: 0, messages: 1 })
  expect(alone.stats.people.get('KP')).toBe(1)
  expect(alone.view[0]?.text).toBe(text)
  expect(renderLogText(alone.log, wide)).toContain(text.replaceAll('\n', '\r\n'))
  const pending = evaluate(line('纸鸢', '.ra 侦查'), talk, dice('D100=45/50【成功】'))
  expect(pending.stats).toMatchObject({ total: 1, d100: 1, failure: 0, normalSuccess: 1 })
  expect(pending.rolls).toMatchObject([{ actor: '纸鸢', value: 45 }])
  expect(pending.view[1]?.text).toBe(text)
  const secret = evaluate(line('纸鸢', '.rh'), talk, dice(result))
  expect(secret.stats.total).toBe(0)
  expect(secret.view[1]?.text).toBe(text)
  expect(secret.view[2]).toMatchObject({ privateRoll: true, text: 'D100=96' })
})

it.each([
  result,
  '我代报：' + result,
  '<复盘>的设想检定 D100=96/50【大失败】',
  '复盘师的侦查检定 D100=96/50【大失败】',
  '<纸鸢>的【复盘】检定 D100=96/50【大失败】',
  result + '，下周再复盘。',
  '先来复盘。实际掷骰：' + result
])('实际代报、角色、技能、另句不被误杀 %s', (text) => {
  const { stats } = evaluate(line('KP', text))
  expect(stats).toMatchObject({ total: 1, d100: 1, failure: 1 })
})
it.each(['设想：' + result + '。', '复盘：' + result + '，那是上周的事。'])(
  '同一条消息分别保留语境并计入真骰 %s',
  (text) => {
    const actual = '本场实际结果：<纸鸢> D100=45/50【成功】。'
    for (const source of [text + actual, actual + text]) {
      const { stats, view } = evaluate(line('KP', source))
      expect(stats).toMatchObject({ total: 1, d100: 1, failure: 0, normalSuccess: 1 })
      expect(view[0]?.text).toContain(text)
      expect(view[0]?.text).toContain('D100=45/50（成功）')
    }
  }
)
it.each([
  '96',
  '96[图片]',
  '96 [图片]',
  '96\n[图片已过期]',
  '96[闪照]',
  '96[图片链接]',
  '９６[图片] [闪照]',
  '96[CQ:image,file=private.png]',
  '96【CQ:image,file=private.png】',
  '96&#91;CQ:image&#44;file=private.png&#93;',
  '96![private](https://example.invalid/private.png)',
  '96 {"type":"image","file":"private.png"}',
  '96<img src="https://example.invalid/private.png">'
])('仅向简化路径交付出目，附件、头与身份不回流 %s', (text) => {
  for (const images of [[], media]) {
    const receipt = dice(text, images)
    const raw = JSON.stringify(receipt)
    const { stats, log } = evaluate(line('纸鸢', '.rh'), receipt, dice(result))
    expect(stats).toMatchObject({ total: 1, d100: 1, failure: 1 })
    for (const hideImages of [true, false]) {
      const preset = { ...wide, hideImages }
      const row = applyLogFilters(log, preset)[1]
      expect(row).toMatchObject({ privateRoll: true, text: '96', header: '', images: [] })
      const single = { ...log, messages: log.messages.slice(0, 2) }
      expect(renderLogText(single, preset)).not.toMatch(/青钟|87654321|private|图片|CQ:|闪照/i)
    }
    const original = applyLogFilters(log, { ...wide, simplifyRolls: false })[1]
    expect(original?.header).toContain('青钟')
    expect(original?.images).toEqual(images)
    expect(original?.text).toBe(text)
    expect(JSON.stringify(receipt)).toBe(raw)
  }
})

it('无角色历史媒体可保密，数字对白、日期、含说明文字和独立媒体保持原样', () => {
  const text = '96[图片]'
  const legacy = line('未标记', text)
  const commentary = [line('KP', text), dice('96[图片]还有说明'), dice('96[图片]97'), dice('2026[图片]')]
  const { view } = evaluate(line('纸鸢', '.rh'), ...commentary, legacy, dice(result))
  expect(view.slice(1, 5).map((m) => m.text)).toEqual(commentary.map((m) => m.text))
  expect(view[5]).toMatchObject({ privateRoll: true, header: '', images: [], text: '96' })
  expect(view.at(-1)?.privateRoll).toBeFalsy()
  expect(evaluate(dice(text, media)).view[0]).toMatchObject({ text, images: media })
})
