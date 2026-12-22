import { describe, expect, it } from 'vitest'
import { createAnnualIndex } from '../../src/shared/report-actors'
import { reportForImage } from '../../src/shared/annual-report'
import { renderLogText } from '../../src/shared/document-renderer'
import { speechLength } from '../../src/shared/speech-length'
import {
  applyLogFilters,
  filterManualText,
  plainMessages,
  sourceMessageForEdit
} from '../../src/shared/log-filter'
import {
  DEFAULT_FILTER_PRESET,
  type ModuleRecord,
  type SessionRecord,
  type LogMessage
} from '../../src/shared/types'

const modules = [
  {
    id: 'a',
    name: '海边',
    pairs: [
      { pc: '池', pl: '蓝' },
      { pc: '白', pl: '北' }
    ],
    kps: ['主持'],
    playStatus: 'finished'
  },
  { id: 'b', name: '山里', pairs: [{ pc: '池', pl: '北' }], playStatus: 'running' },
  { id: 'c', name: '未开团', playStatus: 'not_started' }
] as ModuleRecord[]
function say(displayName: string, text: string, extra: Partial<LogMessage> = {}): LogMessage {
  return {
    id: 'm',
    order: 0,
    type: 'text',
    text,
    displayName,
    isDiceCommand: false,
    isOffTopic: false,
    images: [],
    ...extra
  }
}
function record(id: string, moduleId: string, messages: LogMessage[], day = '2026-04-01') {
  return {
    id,
    moduleId,
    sourceType: 'online',
    playDate: day,
    rawContent: { parserVersion: 2, messages }
  } as SessionRecord
}
function scan(rows: SessionRecord[]) {
  const index = createAnnualIndex(modules, [], rows, '2026')
  for (const row of index.entries) index.add(row)
  return index.finish()
}

describe('发言字数', () => {
  it.each([
    ['风！Ａb1，９。\n𠮷 😊……', 6],
    ['（等我(两分钟)）看海! (场外) 走', 3],
    ['说（第一行\n第二行）吧。', 2],
    ['（在）', 0],
    ['[CQ:at,qq=100000]来[CQ:image,file=a.jpg]吧[图片][动画表情]', 2],
    ['[CQ:reply,id=711][群通知]今晚跑团', 0],
    ['<img src="https://example.com/11.png">[表情包]【线索】', 2],
    ['“某人”撤回了一条消息', 0],
    ['.ra侦查', 0],
    ['12345\n.sc1/1d4\n走', 6]
  ] as const)('只数有效文字 %s', (s, n) => expect(speechLength(s)).toBe(n))

  it('与角色、年份和模组绑定，全桌包含 KP 和旁白，场外及骰子不计字，统计不修改原文', () => {
    const rows = [
      record('1', 'a', [
        say('蓝', '前（场外）往B2。'),
        say('白', '来了！'),
        say('主持', '风起。'),
        say('守卫', '请进。'),
        say('池', '.ra灵感'),
        say('池', '[CQ:at,qq=231] .sc1/1d4'),
        say('池', '这是场外', { isOffTopic: true }),
        say('池', '[群通知]集合'),
        say('池', '（稍等）'),
        say('池', '[CQ:face,id=1]'),
        say('池', '[图片]'),
        say('报时', '骰子自己的文案', { raw: { isDice: true } }),
        say('钟声', '<池>的灵感检定 D100=56/70 成功'),
        say('钟声', '来自群 示例（123456789） <池> 暗骰 D100=99/70')
      ]),
      record('2', 'a', [say('主持', '夜幕。')]),
      record('3', 'b', [say('北', '云。')]),
      record('4', 'c', [say('池', '不算')]),
      record('5', 'a', [say('池', '去年')], '2025-12-31')
    ]
    const before = JSON.stringify(rows)
    const index = scan(rows)
    expect(index.report()).toMatchObject({
      words: 13,
      total: 1,
      modules: [
        { words: 12, sessions: 2 },
        { words: 1, sessions: 1 }
      ]
    })
    const solo = index.report(new Map([['a', ['池', '池']]]))
    expect(solo).toMatchObject({ words: 4, total: 1, modules: [{ words: 4, sessions: 1, tableSessions: 2 }] })
    const both = index.report(
      new Map([
        ['a', ['池', '白']],
        ['b', ['池']]
      ])
    )
    expect(both).toMatchObject({ words: 7, modules: [{ words: 6, sessions: 1 }, { words: 1 }] })
    expect(reportForImage(both)).toMatchObject({ words: 7, modules: [{ words: 6 }, { words: 1 }] })
    expect(reportForImage(both).modules[0]).not.toHaveProperty('tableSessions')
    expect(index.report().words).toBe(13)
    expect(JSON.stringify(rows)).toBe(before)
  })
  it('混合发言即使按开头自动标为场外，也保留括号后的正文', () => {
    const report = scan([record('1', 'a', [say('池', '（稍等）我去查看。', { isOffTopic: true })])])
    expect(report.report().words).toBe(4)
    expect(report.report(new Map([['a', ['池']]])).words).toBe(4)
  })
  it('QQ 发言不统计称呼、时间、账号，未署名纯文本只算入全桌', () => {
    const rows = [
      {
        id: '1',
        moduleId: 'a',
        playDate: '2026-02-02',
        sourceType: 'manual',
        manualContent: '池 2026-02-02 10:10:00\n我来！（稍等）\n主持 2026-02-02 10:11:00\n开门。'
      },
      {
        id: '2',
        moduleId: 'a',
        playDate: '2026-02-03',
        sourceType: 'manual',
        manualContent: '雨。\n（暂停）\n.log end'
      }
    ] as SessionRecord[]
    const index = scan(rows)
    expect(index.report().words).toBe(5)
    expect(index.report(new Map([['a', ['池']]])).words).toBe(2)
  })
})

describe('隐藏系统消息中的 CQ 标记', () => {
  const hide = { ...DEFAULT_FILTER_PRESET, hideSystem: true }
  it.each([
    ['（[CQ:at,qq=123456] 在否）', '（在否）'],
    ['[CQ:at,qq=123] 你先去调查。', '你先去调查。'],
    ['甲[CQ:at,qq=123]乙[CQ:reply,id=3]丙', '甲乙丙'],
    ['【cq：at，qq=all】&#91;CQ:at&#44;qq=55&#93; 来', '来'],
    ['［CQ：at，qq=123］正文', '正文'],
    ['[CQ:poke,id=50]【注意】', '【注意】'],
    ['[CQ:at,qq=123 未闭合', '[CQ:at,qq=123 未闭合'],
    ['[CQ:at,qq=123 正常文字[CQ:at,qq=5]在', '[CQ:at,qq=123 正常文字在'],
    ['门口 [CQ:at,qq=45] 有人', '门口 有人']
  ])('阅读、导出、纯文本一致且保留原文 %s', (text, want) => {
    const row = record('1', 'a', [say('甲', text)])
    expect(applyLogFilters(row.rawContent!, hide)[0]?.text).toBe(want)
    expect(renderLogText(row.rawContent!, hide)).toBe('甲\r\n' + want)
    expect(plainMessages(text, hide)[0]?.text).toBe(want)
    expect(filterManualText(text, hide)).toBe(want)
    expect(sourceMessageForEdit(row, 'm')?.text).toBe(text)
    expect(applyLogFilters(row.rawContent!, DEFAULT_FILTER_PRESET)[0]?.text).toBe(text)
  })
  it('旧版消息应保留 @ 提及之外的正文', () => {
    const old = { parserVersion: 1, messages: [say('甲', '[CQ:at,qq=123] 门外有人')] }
    expect(applyLogFilters(old, { ...hide, hideImages: true })[0]?.text).toBe('门外有人')
  })
  it('清理空行，允许场外过滤叠加', () => {
    const at = '[CQ:at,qq=1]'
    expect(filterManualText('一\r\n' + at + '\r\n二', hide)).toBe('一\r\n二')
    expect(
      applyLogFilters(record('1', 'a', [say('甲', at), say('乙', at + ' （在否）')]).rawContent!, {
        ...hide,
        hideOffTopic: true
      })
    ).toEqual([])
  })
})
