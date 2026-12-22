import { expect, describe, it } from 'vitest'
import {
  applyLogFilters,
  filterManualText,
  plainMessages,
  createLogTextProjector
} from '../../src/shared/log-filter'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { DEFAULT_FILTER_PRESET, type NormalizedLog, type SessionRecord } from '../../src/shared/types'
import { readingProfile } from '../../src/shared/reading-state'
import { visibleMark, visibleCategories, type Mark } from '../../src/shared/journal'

const simple = readingProfile(DEFAULT_FILTER_PRESET, '沉浸阅读')
const make = (...lines: string[]): NormalizedLog => ({
  parserVersion: 2,
  messages: lines.map((text, i) => ({
    id: String(i),
    order: i,
    displayName: i % 2 ? '回声' : '调查员甲',
    isDiceCommand: /^\./.test(text),
    isOffTopic: false,
    type: 'text',
    images: [],
    text
  }))
})
describe('阅读与报告共用的骰点、回复代码与兼容性', () => {
  it('原始记录保留措辞，沉浸模式保留指令和数值变化，按桌规修正大成功', () => {
    const raw =
      '远方传来一阵风。\n<沈鹭>的理智检定:\nD100=4/70\n//：=成功=\n离开。\n理智变化: 70 => 70 (扣除0=0点)\n帷幕落下。'
    const log = make('.sc 0/1d6', raw)
    const before = JSON.stringify(log)
    const result = applyLogFilters(log, simple)
    expect(result.map((r) => r.text)).toEqual([
      '.sc 0/1d6',
      '沈鹭 · 理智检定\nD100=4/70（大成功）\n理智 70 → 70 (扣除0=0点)'
    ])
    expect(applyLogFilters(log, { ...simple, simplifyRolls: false })[1]?.text).toBe(raw)
    expect(JSON.stringify(log)).toBe(before)
  })
  it.each([
    [1, '大成功'],
    [5, '大成功'],
    [6, '极难成功'],
    [95, '失败'],
    [96, '大失败'],
    [100, '大失败']
  ] as const)('上下限 %i', (value, level) => {
    const line =
      '<雾>的"意志"检定结果为: D100=' +
      value +
      '/65【' +
      (value > 10 ? '失败' : '极难成功') +
      '】\nHP: 10→8\nMP-1'
    const row = applyLogFilters(make(line), simple)[0]!
    expect(row.text).toContain('雾 · 意志检定\nD100=' + value + '/65（' + level + '）')
    expect(row.text).toContain('HP: 10 → 8')
    expect(row.text).toContain('MP-1')
  })
  it('即使隐藏指令也不暴露暗骰所属群组，统计跳过暗骰且不影响后续明骰', () => {
    const log = make(
      '.rh',
      '来自群 迷雾港（12345678）\nD100=1/70【大成功】',
      '。rh1d100',
      'D100=99/60',
      '暗骰结果：D100=2 群号 1010101',
      'D100=96/70',
      'D100=5/30'
    )
    const rows = applyLogFilters(log, { ...simple, hideDiceCommands: true })
    expect(rows.slice(0, 3).map((r) => r.text)).toEqual(['D100=1', 'D100=99', 'D100=2'])
    const report = emptyStats()
    countRecord(report, { rawContent: log } as SessionRecord)
    expect(report).toMatchObject({ total: 2, success: 1, failure: 1 })
    expect(applyLogFilters(log, simple)[0]?.text).toBe('.rh')
    expect(filterManualText('.rh\nD100=2/50\nD100=6/60 成功', simple)).toBe('.rh\nD100=2\nD100=6/60（成功）')
  })
  it('无明确最终点数、普通对话、公式和奖励惩罚骰保留完整原文', () => {
    const lines = [
      '我听见他们在讨论暗骰。',
      '举例来说，D100=5/60 也很正常。',
      '奖励骰 D100=2/65 选 3',
      'D100=1+5=6'
    ]
    expect(applyLogFilters(make(...lines), simple).map((x) => x.text)).toEqual(lines)
  })
  it.each([
    '[CQ:reply,id=1408886759]',
    '【cq：replay，id=20】',
    '[CQ:Replay]',
    '&#91;CQ:reply&#44;id=100&#93;'
  ])('只移除引用标记 %s', (token) => {
    const raw = token + '（上次在这里）'
    const preset = { ...DEFAULT_FILTER_PRESET, hideEmpty: false, hideSystem: true }
    expect(applyLogFilters(make(raw, token), preset).map((x) => x.text)).toEqual(['（上次在这里）'])
    expect(plainMessages(raw + '\n' + token, preset)).toMatchObject([
      { id: 'manual-0', text: '（上次在这里）' }
    ])
    expect(filterManualText(raw, preset)).toBe('（上次在这里）')
    expect(createLogTextProjector(preset)(undefined, 'KP', undefined, raw, false, false, false)?.text).toBe(
      '（上次在这里）'
    )
    expect(applyLogFilters(make(raw), DEFAULT_FILTER_PRESET)[0]?.text).toBe(raw)
  })
  it('旧批注按书签展示，保留原 ID 和私人备注', () => {
    const mark = { kind: '批注', id: 'legacy', text: '未完成' } as Mark
    expect(visibleMark(mark)).toEqual({ ...mark, kind: '书签' })
    expect(visibleCategories).not.toContain('批注')
    expect(mark.kind).toBe('批注')
  })
})
