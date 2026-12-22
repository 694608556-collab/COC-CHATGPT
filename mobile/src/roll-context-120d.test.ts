import { describe, it, expect } from 'vitest'
import { createRollContext, parsedRolls, simplifyRoll } from '../../src/shared/dice-results'
import { countRecord, emptyStats } from '../../src/shared/insights'
import {
  applyLogFilters,
  filterManualText,
  plainMessages,
  createLogTextProjector
} from '../../src/shared/log-filter'
import { createAnnualIndex } from '../../src/shared/report-actors'
import { reportGrades } from '../../src/shared/image-layout'
import { renderLogText } from '../../src/shared/document-renderer'
import {
  DEFAULT_FILTER_PRESET,
  type LogMessage,
  type ModuleRecord,
  type SessionRecord
} from '../../src/shared/types'

const filters = { ...DEFAULT_FILTER_PRESET, simplifyRolls: true, hidePlatformAccount: false, hideTime: false }
let seq = 0
function line(displayName: string, text: string, options: Partial<LogMessage> = {}): LogMessage {
  return {
    id: String(++seq),
    displayName,
    text,
    type: 'text',
    order: seq,
    images: [],
    isOffTopic: false,
    isDiceCommand: text.startsWith('.'),
    ...options
  }
}
function dice(text: string, options: Partial<LogMessage> = {}) {
  return line('青钟', text, { raw: { isDice: true }, ...options })
}
function record(messages: LogMessage[], moduleId = 'a', date = '2026-06-07'): SessionRecord {
  return {
    id: 'row-' + ++seq,
    name: '某场',
    moduleId,
    playDate: date,
    sourceType: 'online',
    rawContent: { parserVersion: 2, messages }
  } as SessionRecord
}
function stats(row: SessionRecord) {
  const counts = emptyStats()
  countRecord(counts, row)
  return counts
}
const mods = [
  {
    id: 'a',
    name: '铁桥夜班',
    playStatus: 'running',
    kps: ['KP'],
    pairs: ['纸鸢', '弦月', '贺栀', '叶川'].map((pc) => ({ pc, pl: '' }))
  },
  {
    id: 'b',
    name: '余晖影厅',
    playStatus: 'finished',
    kps: ['KP'],
    pairs: ['贺栀', '林稷'].map((pc) => ({ pc, pl: '' }))
  },
  { id: 'c', name: '晨雾预告', playStatus: 'not_started', kps: [], pairs: [{ pc: '贺栀', pl: '' }] }
] as ModuleRecord[]
function scan(rows: SessionRecord[], year = '2026') {
  const index = createAnnualIndex(mods, [], rows, year)
  index.entries.forEach((row) => index.add(row))
  return index.finish()
}
function visible(row: SessionRecord, patch = {}) {
  return applyLogFilters(row.rawContent!, { ...filters, ...patch })
}
function projected(row: SessionRecord) {
  return visible(row).map((m) => m.text)
}
const result = '<纸鸢> D100=96/50【失败】'
const dialogue = '请关上门。'
const quote = '规则书里举的例子是：<纸鸢>的侦查检定 D100=96/50【大失败】，并非本场结果。'
const publicResult = '<纸鸢>的侦查检定 D100=45/50【成功】'
const pick = new Map([['a', ['纸鸢']]])
describe('C-01 / T4 私密回执按整场顺序匹配', () => {
  it.each([0, 1, 5, 10])('中间允许 %i 句对白，隐藏指令与开启姓名均不改变隐私', (count) => {
    const rows = [
      line('纸鸢', '.rh'),
      ...Array.from({ length: count }, () => line('值班人', dialogue)),
      dice(result, {
        timestamp: '19:10:22',
        platformAccount: '12345678',
        images: [{ url: 'https://invalid.test/secret' }]
      })
    ]
    const row = record(rows),
      original = JSON.stringify(row),
      archive = scan([row])
    for (const report of [archive.report(), archive.report(pick)]) {
      expect(report).toMatchObject({ total: 0, d100: 0, failure: 0 })
      expect(reportGrades(report).every((g) => g.percent === '—')).toBe(true)
    }
    for (const hideDiceCommands of [true, false]) {
      const shown = visible(row, { hideDiceCommands })
      expect(shown.map((m) => m.text)).toEqual([
        ...(hideDiceCommands ? [] : ['.rh']),
        ...Array(count).fill(dialogue),
        'D100=96'
      ])
      expect(shown.at(-1)).toMatchObject({ header: '', images: [], privateRoll: true })
      expect(renderLogText(row.rawContent!, { ...filters, hideDiceCommands })).not.toMatch(
        /纸鸢>|青钟|12345678|19:10:22|\/50|失败|secret/
      )
    }
    expect(visible(row, { simplifyRolls: false }).at(-1)?.text).toBe(result)
    expect(JSON.stringify(row)).toBe(original)
  })
  it('明骰也允许插话，保留目标和桌规等级', () => {
    const row = record([line('纸鸢', '.ra 侦查'), line('值班人', dialogue), dice(result)])
    const a = scan([row])
    for (const report of [a.report(), a.report(pick)]) {
      expect(report).toMatchObject({ total: 1, d100: 1, failure: 1 })
      expect(reportGrades(report).at(-1)?.percent).toBe('100.0%')
    }
    expect(projected(row).at(-1)).toBe('纸鸢 · 侦查检定\nD100=96/50（大失败）')
  })
  it('两人指令和回执交错，同一人的暗骰只消费一次', () => {
    const row = record([
      line('纸鸢', '.rh'),
      line('弦月', '.ra 急救'),
      line('值班人', dialogue),
      dice('<弦月> D100=1/50'),
      dice(result),
      dice(publicResult)
    ])
    expect(projected(row).slice(-3)).toEqual([
      '弦月 · 急救检定\nD100=1/50（大成功）',
      'D100=96',
      '纸鸢 · 侦查检定\nD100=45/50（成功）'
    ])
    expect(stats(row)).toMatchObject({ total: 2, d100: 2, success: 1, normalSuccess: 1, failure: 0 })
    expect(scan([row]).report(pick)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it('同一人新指令取代未回报的旧指令，超时和跨场不关联', () => {
    expect(stats(record([line('纸鸢', '.rh'), line('纸鸢', '.ra 聆听'), dice(result)]))).toMatchObject({
      total: 1,
      failure: 1
    })
    expect(
      stats(
        record([
          line('纸鸢', '.rh', { timestamp: '2026-12-20T13:45:00Z' }),
          dice('本场明骰：' + result, { timestamp: '2026-12-20T14:12:01Z' })
        ])
      )
    ).toMatchObject({ total: 1, failure: 1 })
    expect(
      stats(
        record([
          line('纸鸢', '.rh'),
          ...Array.from({ length: 130 }, () => line('路人', dialogue)),
          dice('公开掷骰：' + result)
        ])
      )
    ).toMatchObject({ total: 1, failure: 1 })
    expect(scan([record([line('纸鸢', '.rh')]), record([dice(result)])]).report()).toMatchObject({
      total: 1,
      failure: 1
    })
  })
  it('回复标记、原始消息 ID、平台提及在过滤前消歧，指令顺序不决定身份', () => {
    for (const [prefix, raw] of [
      ['[CQ:reply,id=9911]', {}],
      ['&#91;CQ:reply&#44;id=9911&#93;', {}],
      ['[CQ:at,qq=123123]', {}],
      ['', { replyTo: '9911' }]
    ] as const) {
      const row = record([
        line('纸鸢', '.rh', { id: '9911', platformAccount: 'QQ:123123' }),
        line('弦月', '.ra 体质', { id: '9922', platformAccount: '321321' }),
        line('值班人', dialogue),
        dice(prefix + 'D100=96/50', { raw: { isDice: true, ...raw } }),
        dice('[CQ:reply,id=9922]D100=20/50')
      ])
      expect(visible(row, { hideSystem: true, hideDiceCommands: true }).map((r) => r.text)).toEqual([
        dialogue,
        'D100=96',
        '弦月 · 体质检定\nD100=20/50（困难成功）'
      ])
      expect(stats(row)).toMatchObject({ total: 1, d100: 1, failure: 0, normalSuccess: 1 })
    }
  })
  it('同名不同账号未消歧前不公开可能的暗骰，重复身份改名仍能按账号匹配', () => {
    const row = record([
      line('纸鸢', '.rh', { platformAccount: '111111' }),
      line('纸鸢', '.ra 侦查', { platformAccount: '222222' }),
      dice(result)
    ])
    expect(stats(row).total).toBe(0)
    expect(visible(row).at(-1)).toMatchObject({ text: 'D100=96', privateRoll: true, reviewRoll: true })
    const fresh = record([
      line('纸鸢', '.rh', { platformAccount: '111111' }),
      line('新名字', '.ra 侦查', { platformAccount: 'QQ:111111' }),
      dice('<新名字>D100=32/50')
    ])
    expect(stats(fresh).normalSuccess).toBe(1)
  })
  it('多枚回执一次消费；同条消息内的不同团员各自保留明暗', () => {
    const row = record([
      line('纸鸢', '.rh'),
      line('值班人', dialogue),
      dice(result + '\nD100=23/50'),
      dice(publicResult)
    ])
    expect(projected(row).slice(-2)).toEqual(['D100=96、D100=23', '纸鸢 · 侦查检定\nD100=45/50（成功）'])
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
    const mixed = record([line('弦月', '.ra 急救'), line('纸鸢', '.rh'), dice(result + '\n<弦月> D100=5/50')])
    expect(stats(mixed)).toMatchObject({ total: 1, d100: 1, success: 1, failure: 0 })
    expect(projected(mixed).at(-1)).toBe('D100=96\n弦月 · 急救检定\nD100=5/50（大成功）')
  })
  it('不相关的回报、KP 讲例及隐藏的非指令对话都不消费暗骰', () => {
    const row = record([
      line('纸鸢', '.rh'),
      line('路人', dialogue),
      dice('<弦月>D100=10/40'),
      line('KP', quote),
      line('路人', '（继续）', { isOffTopic: true }),
      dice(result)
    ])
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
    expect(visible(row, { hideOffTopic: true, hideDiceCommands: true }).at(-1)?.text).toBe('D100=96')
  })
  it('投影连续调用跨页时保留关联，纯文本导出或截取可见行时不丢失上下文', () => {
    const source = ['.rh', dialogue, result, 'D100=6/20'].join('\r\n')
    expect(filterManualText(source, filters)).toBe(
      '.rh\r\n' + dialogue + '\r\nD100=96\r\nD100=6/20（困难成功）'
    )
    expect(
      plainMessages(source, filters)
        .slice(2, 3)
        .map((m) => m.text)
    ).toEqual(['D100=96'])
    const project = createLogTextProjector(filters, 2)
    project(undefined, '纸鸢', undefined, '.rh', true, false, false)
    project(undefined, '值班人', undefined, dialogue, false, false, false)
    expect(project(undefined, '青钟', undefined, result, false, false, false)).toMatchObject({
      text: 'D100=96',
      header: ''
    })
  })
})
describe('C-02 讲解、引文、否定与实际结果', () => {
  it.each(
    [
      quote,
      '示例写着“<纸鸢>的侦查检定 D100=96/50【大失败】”，仅供参考。',
      '按书上的说法，<纸鸢> D100=96/50【大失败】只是演示。',
      '他刚才说：「<纸鸢> D100=96/50【大失败】」。',
      'KP 转述：<纸鸢> D100=96/50【大失败】',
      '<纸鸢> D100=96/50【大失败】，不是本场掷骰。',
      '规则示范：\\n＜纸鸢＞ Ｄ１００＝９６／５０【大失败】。',
      '说明书举例\\n<纸鸢>的侦查检定：\\nD100=96/50【大失败】\\n并非本场结果。',
      'An example from the rules: <纸鸢> D100=96/50 [fumble], not an actual roll.'
    ].map((s) => s.replaceAll('\\n', '\n'))
  )('讲解保留原话并计发言，绝不计入全桌和个人 %s', (text) => {
    const row = record([dice(publicResult), line('KP', text)]),
      archive = scan([row])
    for (const report of [archive.report(), archive.report(pick)])
      expect(report).toMatchObject({ total: 1, d100: 1, normalSuccess: 1, failure: 0 })
    expect(stats(row).people.get('KP')).toBe(1)
    expect(projected(row).at(-1)).toBe(text)
    expect(renderLogText(row.rawContent!, filters)).toContain(text.replaceAll('\n', '\r\n'))
    expect(stats(record([line('KP', text)])).total).toBe(0)
  })
  it('真实回报可以来自 KP、代掷和骰子；骰子自掷不计', () => {
    const row = record([
      line('KP', '我代报：' + publicResult),
      line('KP', '<KP> D100=97/60'),
      dice(result),
      dice('<青钟>D100=1/60')
    ])
    expect(stats(row)).toMatchObject({ total: 3, failure: 2, normalSuccess: 1, success: 0 })
    expect(scan([row]).report(pick)).toMatchObject({ total: 2, failure: 1, normalSuccess: 1 })
  })
  it.each([
    quote + '\n本场实际结果：' + publicResult,
    '本场实际结果：' + publicResult + '。\n' + quote,
    quote + ' 本场实际结果：' + publicResult
  ])('同消息一真一例各自处理 %s', (source) => {
    const row = record([line('KP', source)])
    expect(stats(row)).toMatchObject({ total: 1, failure: 0, normalSuccess: 1 })
    expect(projected(row)[0]).toContain(quote)
    expect(projected(row)[0]).toContain('D100=45/50（成功）')
  })
  it('前置命令只有真实回执可以消费', () => {
    const inspect = createRollContext()
    inspect('.rh', true, '纸鸢')
    const said = inspect(quote, false, 'KP')
    expect(parsedRolls(quote, said)).toEqual([])
    expect(simplifyRoll(quote, said)).toBe(quote)
    const reply = inspect(result, false, '青钟')
    expect(parsedRolls(result, reply)).toEqual([])
    expect(simplifyRoll(result, reply)).toBe('D100=96')
  })
})
describe('虚构手账的五场记录和九种选法单独核对', () => {
  const rows = [
    record([
      dice('<贺栀>D100=5/50 成功'),
      dice('A14 公式1/2，<贺栀>3d6*5=10[3d6=2+4+4]*5=50'),
      dice('<叶川> Ｄ１００＝１８／６０【困难成功】'),
      line('叶川', '.rh'),
      dice('<叶川> D100=100/60')
    ]),
    record([
      dice('<叶川> D100=96/99【成功】'),
      dice('<贺栀> D100=70/50【失败】\n理智变化 50=>48 (扣除2点)'),
      dice('<叶川>1d2=1'),
      dice('<叶川> D100=43')
    ]),
    record([dice('<贺栀> D100=1/50')], 'a', '2025-03-04'),
    record(
      [
        dice('<贺栀> D100=6/60'),
        dice('<贺栀> D100=32/50'),
        dice('<林稷> D100=95/60'),
        dice('<林稷> D100=1/40'),
        dice('<林稷> D100=100/99')
      ],
      'b'
    ),
    record([dice('<贺栀> D100=2/60')], 'c')
  ]
  const cases: [string, string, Map<string, string[]> | undefined, number[]][] = [
    ['2026 全桌', '2026', undefined, [3, 12, 10, 9, 3, 2, 2, 2]],
    ['铁桥贺栀', '2026', new Map([['a', ['贺栀']]]), [2, 3, 2, 2, 0, 1, 1, 0]],
    ['铁桥叶川', '2026', new Map([['a', ['叶川']]]), [2, 4, 3, 2, 1, 0, 0, 1]],
    ['铁桥两人', '2026', new Map([['a', ['贺栀', '叶川']]]), [2, 7, 5, 4, 1, 1, 1, 1]],
    ['影厅贺栀', '2026', new Map([['b', ['贺栀']]]), [1, 2, 2, 2, 2, 0, 0, 0]],
    [
      '两模组贺栀',
      '2026',
      new Map([
        ['a', ['贺栀']],
        ['b', ['贺栀']]
      ]),
      [3, 5, 4, 4, 2, 1, 1, 0]
    ],
    ['2025 全桌', '2025', undefined, [1, 1, 1, 1, 0, 0, 1, 0]],
    ['历年全桌', '', undefined, [4, 13, 11, 10, 3, 2, 3, 2]],
    ['未开团', '2026', new Map([['c', ['贺栀']]]), [0, 0, 0, 0, 0, 0, 0, 0]]
  ]
  it.each(cases)('%s', (name, year, picks, expected) => {
    const a = scan(rows, year),
      r = a.report(picks)
    const four = [r.normalSuccess!, r.normalFailure!, r.success, r.failure]
    expect(
      [
        r.modules.reduce((n, m) => n + m.sessions, 0),
        r.total,
        r.d100,
        four.reduce((a, b) => a + b, 0),
        ...four
      ],
      name
    ).toEqual(expected)
  })
})
describe('强回复和弱推断的范围独立，冲突时先保护身份', () => {
  it.each([23, 24, 25, 130])('相隔 %i 条非空插话，只有明确回报消费旧请求；后续一次正常明骰', (gap) => {
    const row = record([
      line('纸鸢', '.rh', { id: 'secret' }),
      ...Array.from({ length: gap }, () => line('值班人', dialogue)),
      dice(result),
      dice(publicResult)
    ])
    const [hidden, shown] = visible(row).slice(-2)
    expect(hidden).toMatchObject({ text: 'D100=96', privateRoll: true, header: '' })
    expect(Boolean(hidden?.reviewRoll)).toBe(gap >= 24)
    expect(shown?.text).toContain('45/50（成功）')
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it.each([119, 120, 121, 1500])('相隔 %i 秒的同名首个回执仅在超窗时提示核对', (seconds) => {
    const start = Date.parse('2026-12-20T13:45:00Z')
    const row = record([
      line('纸鸢', '.rh', { timestamp: new Date(start).toISOString() }),
      dice(result, { timestamp: new Date(start + seconds * 1000).toISOString() })
    ])
    expect(projected(row).at(-1)).toBe('D100=96')
    expect(Boolean(visible(row).at(-1)?.reviewRoll)).toBe(seconds > 120)
    expect(stats(row).total).toBe(0)
  })
  it.each(['[CQ:reply,id=4567]', '&#91;CQ:reply&#44;id=4567&#93;', ''])(
    '直接回复 %s 超出所有弱关联范围，甚至新指令替代后依然私密',
    (prefix) => {
      const row = record([
        line('纸鸢', '.rh', { id: 'old', raw: { messageId: 4567 }, timestamp: '08:11:30' }),
        ...Array.from({ length: 50 }, () => line('值班人', dialogue)),
        line('纸鸢', '.ra 侦查', { id: 'new', timestamp: '08:52:40' }),
        dice(prefix + result, {
          timestamp: '08:52:41',
          raw: { isDice: true, ...(prefix ? {} : { reply: { id: 4567 } }) }
        }),
        dice('D100=43/80', { timestamp: '08:52:42' })
      ])
      const [hidden, shown] = visible(row, { hideSystem: true }).slice(-2)
      expect(hidden).toMatchObject({ text: 'D100=96', header: '', privateRoll: true })
      expect(hidden?.reviewRoll).not.toBe(true)
      expect(shown?.text).toBe('纸鸢 · 侦查检定\nD100=43/80（成功）')
      expect(scan([row]).report(pick)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
    }
  )
  it('明确新指令取代旧的姓名推断，明示暗骰不因时间失效', () => {
    const row = record([
      line('纸鸢', '.rh', { timestamp: '00:00:00' }),
      line('纸鸢', '.ra 侦查', { timestamp: '01:00:00' }),
      dice(publicResult),
      dice('来自群 测试（1234567）' + result)
    ])
    expect(projected(row).slice(-2)).toEqual(['纸鸢 · 侦查检定\nD100=45/50（成功）', 'D100=96'])
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it('回复指定明骰但明确人名对应另一人的暗骰，先保护再提醒', () => {
    const row = record([
      line('纸鸢', '.rh', { id: 'secret' }),
      line('弦月', '.ra 急救', { id: 'public' }),
      dice('[CQ:reply,id=public]' + result)
    ])
    expect(visible(row).at(-1)).toMatchObject({
      text: 'D100=96',
      header: '',
      privateRoll: true,
      reviewRoll: true
    })
    expect(stats(row).total).toBe(0)
  })
})

describe('普通对话与回复号的边界', () => {
  it('中途谈及暗骰或出现纯数字的另一位团员不消费暗骰', () => {
    const row = record([
      line('纸鸢', '.rh'),
      line('值班人', '我听见他们在讨论暗骰。'),
      line('值班人', '12'),
      dice(result),
      dice(publicResult)
    ])
    expect(projected(row)).toEqual([
      '.rh',
      '我听见他们在讨论暗骰。',
      '12',
      'D100=96',
      '纸鸢 · 侦查检定\nD100=45/50（成功）'
    ])
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it('KP 演示的暗骰示例仍为发言，不抢占未回报的真请求', () => {
    const text = '规则书里的暗骰示例是：<纸鸢> D100=96/50【失败】，不是本场结果。'
    const row = record([line('纸鸢', '.rh'), line('KP', text), dice(result)])
    expect(projected(row)).toEqual(['.rh', text, 'D100=96'])
    expect(stats(row).total).toBe(0)
    expect(stats(row).people.get('KP')).toBe(1)
  })
  it('同一暗骰分多次直接回复，只消费旧请求一次且不占用新明骰', () => {
    const row = record([
      line('纸鸢', '.rh', { id: 'secret' }),
      dice('[CQ:reply,id=secret]' + result),
      line('纸鸢', '.ra 侦查', { id: 'public' }),
      dice('[CQ:reply,id=secret]' + result),
      dice('D100=45/50')
    ])
    expect(projected(row).slice(-2)).toEqual(['D100=96', '纸鸢 · 侦查检定\nD100=45/50（成功）'])
    expect(scan([row]).report(pick)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it('过窗后的匿名暗骰回报不以超时作为公开依据，明确明骰继续正常显示', () => {
    const row = record([
      line('纸鸢', '.rh', { timestamp: '09:00:00' }),
      dice('D100=96/50', { timestamp: '09:03:00' }),
      dice('本场明骰：' + publicResult, { timestamp: '09:03:01' })
    ])
    expect(visible(row).at(-2)).toMatchObject({
      text: 'D100=96',
      header: '',
      privateRoll: true,
      reviewRoll: true
    })
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it('纯文本中匿名请求越过弱关联窗口后仍保护首次可能的回报', () => {
    const source = ['.rh', ...Array(40).fill(dialogue), result, publicResult].join('\n')
    expect(
      plainMessages(source, filters)
        .slice(-2)
        .map((r) => r.text)
    ).toEqual(['D100=96', '纸鸢 · 侦查检定\nD100=45/50（成功）'])
    expect(stats({ manualContent: source, sourceType: 'manual' } as SessionRecord).total).toBe(1)
  })
  it('无身份标记的数字回报先保护，旧指令明确回复依然不泄漏，后续明骰照常统计', () => {
    const row = record([
      line('纸鸢', '.rh', { id: 'private' }),
      line('弦月', 'D100=46/60'),
      dice('[CQ:reply,id=private]' + result),
      dice(publicResult)
    ])
    expect(projected(row).slice(-3)).toEqual(['D100=46', 'D100=96', '纸鸢 · 侦查检定\nD100=45/50（成功）'])
    expect(scan([row]).report(pick)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
  })
  it('不能因为等一个人暗骰，把其他团员自报的数字误挂给该人', () => {
    const row = record([
      line('纸鸢', '.rh'),
      line('弦月', 'D100=46/60', {
        id: 'member',
        raw: {
          __logbook110: {
            version: 1,
            id: 'member',
            baseName: '弦月',
            baseType: 'text',
            session: { name: '弦月', role: 'PC' }
          }
        }
      }),
      dice(result)
    ])
    expect(projected(row).slice(-2)).toEqual(['D100=46/60（成功）', 'D100=96'])
    expect(stats(row)).toMatchObject({ total: 1, normalSuccess: 1, failure: 0 })
    expect(scan([row]).report(pick).total).toBe(0)
  })
})
