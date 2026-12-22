import { describe, expect, it } from 'vitest'
import { createRollContext, parsedRolls, simplifyRoll } from '../../src/shared/dice-results'
import { applyLogFilters } from '../../src/shared/log-filter'
import { renderLogText } from '../../src/shared/document-renderer'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { DEFAULT_FILTER_PRESET, type LogMessage, type SessionRecord } from '../../src/shared/types'

const filters = { ...DEFAULT_FILTER_PRESET, simplifyRolls: true, hideDiceCommands: true }
function row(displayName: string, text: string, bot = false): LogMessage {
  return {
    id: displayName + text,
    displayName,
    text,
    type: 'text',
    order: 0,
    images: [],
    isOffTopic: false,
    isDiceCommand: text.startsWith('.'),
    raw: { isDice: bot }
  }
}
function read(...messages: LogMessage[]) {
  const log = { messages, parserVersion: 2 }
  const snapshot = JSON.stringify(log)
  const stats = emptyStats()
  countRecord(stats, { rawContent: log } as SessionRecord)
  const exported = renderLogText(log, filters)
  const text = applyLogFilters(log, filters).map((m) => m.text)
  expect(JSON.stringify(log)).toBe(snapshot)
  return { stats, text, exported }
}

describe('公开多骰保留真实过程，每个算式仍然只计一次', () => {
  it.each([
    ['2D2=2[2D2=1+1]', '2D2=1+1=2'],
    ['2d100=27+23=50', '2D100=27+23=50'],
    ['2D100=50[2D100=27+23]', '2D100=27+23=50'],
    ['2D100=50=([2D100=27+23])', '2D100=27+23=50'],
    ['2D100=[27 + 23] = 50', '2D100=27+23=50'],
    ['2D100=50', '2D100=50'],
    ['2D100=27+23=50（结束）', '2D100=27+23=50'],
    ['1D6+1D100=4[1d6=4]+99[1d100=99]=103', '1D6+1D100=4+99=103'],
    ['1D6+2D4=4[1d6=4]+7[2d4=4+3]=11', '1D6+2D4=4+4+3=11'],
    ['2D6+2D4=8[2d6=3+5]+6[2d4=4+2]=14', '2D6+2D4=3+5+4+2=14'],
    ['2D100=50[2D6=2+2]', '2D100=50'],
    ['2D6+3=8[2D6=3+5]+3=11', '2D6+3=3+5+3=11'],
    ['2D6+3=3+5+3=11', '2D6+3=3+5+3=11'],
    ['3D6*5=10[3D6=2+4+4]*5=50', '3D6*5=(2+4+4)*5=50'],
    ['1D6+1D4=4+3=7', '1D6+1D4=4+3=7']
  ])('%s', (source, result) => {
    const { stats, text, exported } = read(row('风', '钟楼传来回声。<云>' + source + '。', true))
    expect(text).toEqual(['云\n' + result])
    expect(exported).toContain(result)
    expect(stats).toMatchObject({ total: 1, d100: 0 })
  })
  it.each([
    ['奖励骰 D100=73、13，最终结果为 13/50', '73、13'],
    ['D100=73[奖励骰:1] => 13/50', '73[奖励骰:1]'],
    ['P1=1D100=03[惩罚骰:1]=13/50', '03[惩罚骰:1]'],
    ['b2={1D100=73 bonus:[1,4]}(13)=13/50', '73 bonus:[1,4]']
  ])('候选和终值分开，不多算检定 %s', (source, process) => {
    const { stats, text } = read(row('风', '<云>' + source, true))
    expect(text[0]).toContain(process)
    expect(text[0]).toContain('D100=13/50（困难成功）')
    expect(stats).toMatchObject({ total: 1, d100: 1, normalSuccess: 1 })
  })
  it('展开注释不能串为下一次的角色名', () => {
    const source = '<云> 2D2=2[2d2=1+1]\n2D10=10[2d10=3+7]'
    const result = read(row('风', source, true))
    expect(result.text).toEqual(['云\n2D2=1+1=2\n云\n2D10=3+7=10'])
    expect(result.stats.total).toBe(2)
  })
  it('暗骰没有过程、角色、技能和属性', () => {
    const { stats, text } = read(
      row('云', '.rh 2d100'),
      row('风', '<云>2d100=50[2d100=27+23]，HP减少2点', true)
    )
    expect(text).toEqual(['2D100=50'])
    expect(stats.total).toBe(0)
  })
})

describe('检定过程保留真实的属性变动', () => {
  it.each([
    ['损失了1D4=3点理智，当前理智值为67', ['损失了1D4=3点理智', '当前理智值为67']],
    ['理智值变化为：70 → 67（扣除1D4=3点）', ['70 → 67', '扣除1D4=3点']],
    ['理智值变化: 70 ➯ 67 (扣除1D4=3点)', ['70 → 67', '扣除1D4=3点']],
    ['损失了3点理智，当前剩余67点', ['损失了3点理智，当前剩余67点']],
    ['SAN值：70-1D4=3=67', ['70-1D4=3=67']],
    ['你的理智从70点降至67点，HP由10变成了9', ['理智从70点降至67点', 'HP由10变成了9']],
    ['失去理智：1D4=3点，SAN剩余67', ['失去理智:1D4=3点', 'SAN剩余67']],
    ['理智变化如下：70（-3）→67', ['70（-3） → 67']],
    ['理智减少了3点，剩余理智为67', ['理智减少了3点', '剩余理智为67']],
    [
      '理智：70 → 67（损失1d4=3），HP 12 → 9（-3），MP -2，幸运 60 → 55，力量 +5',
      ['70 → 67', '损失1d4=3', '12 → 9（-3）', 'MP -2', '60 → 55', '力量 +5']
    ],
    ['你的理智值由70点减少到了67点', ['理智值由70点减少到了67点']],
    ['【SAN】70 → 67，侦查成长 40 => 42', ['70 → 67', '40', '42']],
    ['失去 2D4=2+1=3 点理智值，现为 67', ['失去 2D4=2+1=3 点理智值', '现为 67']]
  ] as const)('%s', (changes, values) => {
    const { stats, text, exported } = read(
      row('云', '.sc1/1d4'),
      row('风', '<云> D100=96/70【失败】\n' + changes + '。', true)
    )
    expect(text[0]).toContain('云 · 理智检定\nD100=96/70（大失败）')
    for (const value of values) {
      expect(text[0]).toContain(value)
      expect(exported).toContain(value)
    }
    expect(stats).toMatchObject({ total: 1, d100: 1, failure: 1 })
  })
})

describe('指令和判词共同确认署名回执', () => {
  const reply =
    '灯光渐暗。<云>上次经过"灵感"，未归档的余音尚未消失，允许给出：\nD100=56/70 【成功】\n幕布落下。'
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false]
  ])('保留技能，骰子身份标记 %s，换行 %s', (bot, multiline) => {
    const { stats, text, exported } = read(
      row('云', '.ra灵感'),
      row('风', multiline ? reply : reply.replaceAll('\n', ''), bot),
      row('云', '.ra幸运'),
      row('风', '<云> D100=41/60【成功】', bot)
    )
    expect(text).toEqual(['云 · 灵感检定\nD100=56/70（成功）', '云 · 幸运检定\nD100=41/60（成功）'])
    expect(exported).toContain('灵感检定')
    expect(exported).not.toContain('余音')
    expect(stats).toMatchObject({ total: 2, d100: 2, normalSuccess: 2 })
  })
  it.each(['<云>上次留存的“灵感”——这次的记录\n', '<云>上次留存的「灵感」：'])(
    '指令和技能相符，标点及换行可变 %s',
    (header) => {
      const { text, stats } = read(row('云', '.ra灵感 70'), row('风', header + 'D100=56/70 【成功】'))
      expect(text).toEqual(['云 · 灵感检定\nD100=56/70（成功）'])
      expect(stats.total).toBe(1)
    }
  )
  it('真实凭据可以独立识别，不依赖某种骰子的前后缀', () => {
    const { text, stats } = read(row('风', reply, true))
    expect(text).toEqual(['云 · 灵感检定\nD100=56/70（成功）'])
    expect(stats.total).toBe(1)
  })
  it('显式技能优先，多角色之间不借用指令', () => {
    const { text } = read(
      row('云', '.ra侦查'),
      row('雾', '.rc 聆听'),
      row('风', '<雾>D100=41/60【成功】', true),
      row('风', '<云>的急救检定 D100=56/70【成功】', true)
    )
    expect(text).toEqual(['雾 · 聆听检定\nD100=41/60（成功）', '云 · 急救检定\nD100=56/70（成功）'])
    expect(read(row('云', '.ra灵感'), row('风', '<雪>D100=41/60【成功】', true)).text[0]).toBe(
      '雪\nD100=41/60（成功）'
    )
  })
  it.each([
    '<云>上次的灵感检定 D100=56/70【成功】',
    '规则书里的例子：<云>上次经过"灵感"，给出：D100=56/70【成功】',
    '你说<云>上次经过"灵感"，给出：D100=56/70【成功】',
    '如果<云>上次经过"灵感"，给出：D100=56/70【成功】',
    '<云>昨天的“灵感”是：D100=56/70【成功】，那是上周的记录。'
  ])('不吞掉复盘和规则示范 %s', (text) => {
    const check = createRollContext()
    check('.ra灵感', true, '云')
    const info = check(text, false, 'KP', row('KP', text))
    expect(parsedRolls(text, info)).toEqual([])
    expect(simplifyRoll(text, info)).toBe(text)
    const fresh = 'D100=41/60【成功】'
    expect(simplifyRoll(fresh, check(fresh))).toBe('云 · 灵感检定\nD100=41/60（成功）')
  })
  it('暗骰模板不对外提供身份和技能', () => {
    const { text, stats } = read(row('云', '.rah灵感'), row('风', reply, true))
    expect(text).toEqual(['D100=56'])
    expect(stats.total).toBe(0)
  })
})
