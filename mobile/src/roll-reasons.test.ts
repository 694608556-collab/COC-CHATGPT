import { describe, expect, it } from 'vitest'
import { createRollContext, parsedRolls, rollsIn, simplifyRoll } from '../../src/shared/dice-results'
import { renderLogText } from '../../src/shared/document-renderer'
import { applyLogFilters, filterManualText } from '../../src/shared/log-filter'
import { parseManual } from '../../src/shared/logbook-manual'
import { createAnnualIndex } from '../../src/shared/report-actors'
import { DEFAULT_FILTER_PRESET, type ModuleRecord, type SessionRecord } from '../../src/shared/types'

const preset = { ...DEFAULT_FILTER_PRESET, hideDiceCommands: true, simplifyRolls: true }
const reason = '由于林岚害羞程度，<林岚>掷出了 '
const result = 'd=84[D100]=84'
const compact = '林岚 · 害羞程度\nD100=84'

describe('省略骰面时的明骰原因与结果', () => {
  it.each([
    ['.r', 'd=84[D100]=84'],
    ['。R', 'D=84[d100]=84'],
    ['．r', 'd = 84 [ 1D100 ] = 84'],
    ['.R', 'Ｄ＝８４［ｄ１００］＝８４']
  ])('指令 %s 及回执 %s 在阅读、导出和年报中一致', (prefix, receipt) => {
    const cmd = prefix + '林岚害羞程度'
    const original = reason + receipt
    const raw = parseManual(
      '林岚 2026-01-01 20:00:00\n' + cmd + '\n报时 2026-01-01 20:00:01\n' + original,
      'qq'
    ).log!
    const before = JSON.stringify(raw)
    expect(applyLogFilters(raw, preset).map((m) => m.text)).toEqual([compact])
    expect(renderLogText(raw, preset)).toBe('20:00:01 报时\r\n林岚 · 害羞程度\r\nD100=84')
    expect(filterManualText(cmd + '\n' + original, preset)).toBe(compact)
    expect(applyLogFilters(raw, DEFAULT_FILTER_PRESET).map((m) => m.text)).toEqual([cmd, original])
    expect(rollsIn(original)).toEqual([84])
    const modules = [
      { id: 'm', name: '海港', playStatus: 'running', pairs: [{ pc: '林岚', pl: '云' }] }
    ] as ModuleRecord[]
    const row = { id: 'a', moduleId: 'm', playDate: '2026-01-01', rawContent: raw } as SessionRecord
    const builder = createAnnualIndex(modules, [], [row], '2026')
    builder.add(row)
    const annual = builder.finish()
    for (const report of [annual.report(), annual.report(new Map([['m', ['林岚']]]))]) {
      expect(report).toMatchObject({
        total: 1,
        d100: 1,
        normalSuccess: 0,
        normalFailure: 0,
        success: 0,
        failure: 0,
        words: 0
      })
    }
    expect(JSON.stringify(raw)).toBe(before)
  })

  it.each([
    ['d=3[D6]=3', '林岚 · 害羞程度\nD6=3'],
    ['2D=50[2d100]=50', '林岚 · 害羞程度\n2D100=50'],
    ['d=05[D100]=05', '林岚 · 害羞程度\nD100=05（大成功）'],
    ['d=96[D100]=96', '林岚 · 害羞程度\nD100=96（大失败）'],
    ['D100=84', '林岚 · 害羞程度\nD100=84'],
    ['2D6=5+3=8', '林岚 · 害羞程度\n2D6=5+3=8']
  ])('未看到指令也保留回执原因 %s', (body, expected) => {
    const original = reason + body
    const info = createRollContext()(original)
    expect(simplifyRoll(original, info)).toBe(expected)
    expect(parsedRolls(original, info)).toHaveLength(1)
  })
  it.each([
    'd=84[D100]=85',
    'd=84[2D100]=84',
    'd=84[D6]=84',
    'd=84[D100]',
    'd=84[D100】=84',
    'd=84[D100]=84+1=85',
    'd=5[D6]=5+1=5',
    'd=84[]=84',
    'd=84',
    'd=0[D100]=0'
  ])('不从残缺或冲突的回执推断骰面 %s', (body) => {
    const original = reason + body
    const info = createRollContext()(original)
    expect(simplifyRoll(original, info)).toBe(original)
    expect(parsedRolls(original, info)).toEqual([])
  })
  it.each(['规则书里的例子：', '如果', '昨天'])('保留普通讨论和例子 %s', (prefix) => {
    const source = prefix + reason + result
    const info = createRollContext()(source)
    expect(parsedRolls(source, info)).toEqual([])
    expect(simplifyRoll(source, info)).toBe(source)
  })
  it('省略原因时只补充对应团员的指令，保留明确写出的原因', () => {
    const read = createRollContext()
    read('。R 林岚的害羞程度', false, '林岚')
    read('．r1D6 检查物品', false, '阿北')
    const show = (s: string) => simplifyRoll(s, read(s, false, '报时'))
    expect(show('<阿北> 1D6=4')).toBe('阿北 · 检查物品\n1D6=4')
    expect(show('<林岚> ' + result)).toBe(compact)
    read('.r原因一', false, '林岚')
    expect(show('由于原因二，<林岚> 1D100=84')).toBe('林岚 · 原因二\nD100=84')
    read('.r 另一个原因', false, '林岚')
    expect(show('<阿北> D100=84')).toBe('阿北\nD100=84')
  })
  it.each(['.r D100', '。R d', '．r 2D6+1'])('不能将 %s 的公式作为原因', (cmd) => {
    const read = createRollContext()
    read(cmd, false, '林岚')
    const s = cmd.includes('2D6') ? '<林岚> 2D6+1=8' : '<林岚> D100=84'
    expect(simplifyRoll(s, read(s, false, '报时'))).toBe(s.replace('<林岚> ', '林岚\n'))
  })
  it('将原因和判定词分开，保留目标与实际检定结果', () => {
    const first = '由于失败，<林岚>掷出了 d=84[D100]=84'
    const second = '<林岚>的侦查检定 d=35[d100]=35/80【困难成功】'
    const source = first + '\n' + second
    const info = createRollContext()(source)
    expect(simplifyRoll(source, info)).toBe('林岚 · 失败\nD100=84\n林岚 · 侦查检定\nD100=35/80（困难成功）')
    expect(parsedRolls(source, info)).toMatchObject([
      { value: 84, grade: undefined },
      { value: 35, grade: '困难成功' }
    ])
  })
  it('只隐藏指令时保留普通发言及原始暗骰回执，简化时暗骰只显示结果', () => {
    const statement = '你说的。R 是什么？'
    const original = reason + result
    const source =
      '林岚 2026-01-01 20:00:00\n．rHd100\n小雨 2026-01-01 20:00:01\n' +
      statement +
      '\n报时 2026-01-01 20:00:02\n' +
      original
    const log = parseManual(source, 'qq').log!
    const lines = (simplifyRolls: boolean) =>
      applyLogFilters(log, { ...preset, simplifyRolls }).map((m) => m.text)
    expect(lines(false)).toEqual([statement, original])
    expect(lines(true)).toEqual([statement, 'D100=84'])
    expect(log.messages.map((m) => m.text)).toEqual(['．rHd100', statement, original])
  })
  it.each(['。RH害羞程度', '．rh1D100', '.RhD100'])('暗骰不泄露原因、署名或计入报告 %s', (cmd) => {
    const read = createRollContext()
    expect(read(cmd, false, '林岚').command).toBe(true)
    const source = reason + result
    const info = read(source, false, '报时')
    expect(parsedRolls(source, info)).toEqual([])
    expect(simplifyRoll(source, info)).toBe('D100=84')
  })
  it.each(['.r检索', '。RA 侦查', '．rC 聆听', '。sC1/1D4', '．R2D100', '[CQ:at,qq=789]。Ra 侦查'])(
    '仅开启隐藏指令也能处理旧记录中未标记的 %s',
    (cmd) => {
      const log = parseManual(
        '林岚 2026-01-01 20:00:00\n' + cmd + '\n报时 2026-01-01 20:00:01\n' + reason + result,
        'qq'
      ).log!
      log.messages[0]!.isDiceCommand = false
      expect(applyLogFilters(log, { ...preset, simplifyRolls: false }).map((m) => m.text)).toEqual([
        reason + result
      ])
    }
  )
})
