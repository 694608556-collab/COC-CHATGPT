import { it, expect } from 'vitest'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { applyLogFilters } from '../../src/shared/log-filter'
import { createRollContext, parsedRolls } from '../../src/shared/dice-results'
import { DEFAULT_FILTER_PRESET, type LogMessage, type SessionRecord } from '../../src/shared/types'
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

const dark = '<纸鸢>的侦查检定 D100=96/50【大失败】'
const visible = '<纸鸢>的侦查检定 D100=45/50【成功】'
const wide = {
  ...filters,
  hideImages: false,
  hideStickers: false,
  hideDiceCommands: false,
  hideSystem: false,
  hideEmpty: false
}
const media = { images: [{ url: 'https://example.invalid/private.png' }], platformAccount: '12345678' }
const project = (row: SessionRecord) => applyLogFilters(row.rawContent!, wide)
it.each([
  '来自群 雾铃馆（55500011） 暗骰结果如下：',
  '来自群 雾铃馆 群号:55500011 暗骰结果',
  '暗骰结果如下（19:10）：',
  '暗骰结果 19:10 如下：',
  '来自群 111（55500011） 2026-10-20 19:10 暗投结果如下：'
])('分段头只建立关联 %s', (header) => {
  const r = record([
    line('纸鸢', '.rh'),
    dice(header, media),
    line('KP', '请继续。'),
    dice(dark, media),
    line('纸鸢', '.ra 侦查'),
    dice(visible)
  ])
  const raw = JSON.stringify(r)
  expect(stats(r)).toMatchObject({ total: 1, d100: 1, normalSuccess: 1, failure: 0 })
  expect(project(r).filter((x) => x.privateRoll)).toMatchObject([{ text: 'D100=96', header: '', images: [] }])
  expect(JSON.stringify(project(r))).not.toContain('55500011')
  expect(JSON.stringify(r)).toBe(raw)
})
it.each(['96 [CQ:image,file=secret-name.png]', '９６<img src="file:///x.png" />', '96'])(
  '暗骰裸数不能带出账号和附件 %s',
  (text) => {
    const r = record([line('纸鸢', '.rh'), dice(text, media), dice(visible)])
    expect(project(r)[1]).toMatchObject({ privateRoll: true, text: '96', images: [], header: '' })
    expect(stats(r).total).toBe(1)
    const original = applyLogFilters(r.rawContent!, { ...wide, simplifyRolls: false })
    expect(original[1]?.images).toEqual(media.images)
    expect(original[1]?.header).toContain('青钟')
  }
)
it.each([
  'KP说：如果 ' + dark + '，那就会失败。',
  '若 ' + dark + '，会怎样？',
  '万一 ' + dark + '呢？',
  '打个比方：' + dark + '。',
  '规则说暗骰 D100=96 也算大失败的例子。',
  '我梦见暗骰结果 D100=96，吓醒了。',
  '复盘：昨晚那个暗骰 D100=96 差点让调查员团灭。',
  '听说你的暗骰结果 D100=96 已经解密了。',
  '隐藏骰 D100=96 这个例子说明规则很严。'
])('引例和回顾不冒充回执，也不截走请求 %s', (text) => {
  const r = record([
    line('纸鸢', '.rh'),
    line('KP', text),
    dice(dark),
    line('纸鸢', '.ra 侦查'),
    dice(visible)
  ])
  expect(stats(r)).toMatchObject({ total: 1, messages: 2, normalSuccess: 1 })
  expect(stats(r).people.get('KP')).toBe(1)
  expect(project(r).map((x) => x.text)).toContain(text)
  expect(project(r).map((x) => x.text)).toContain('D100=96')
})
it.each(['本场明骰：', '公开掷骰：'])('独立明骰不会借走待回的暗骰，同 ID 明确回复仍保密 %s', (prefix) => {
  const r = record([
    line('纸鸢', '.rh', { id: 'pr' }),
    dice(prefix + visible),
    dice('[CQ:reply,id=pr]' + dark)
  ])
  expect(stats(r)).toMatchObject({ total: 1, normalSuccess: 1 })
  expect(project(r).at(-1)).toMatchObject({ privateRoll: true, text: 'D100=96' })
})
it.each([
  '> <纸鸢>的侦查检定：',
  '纸鸢 ',
  '纸鸢 侦查检定：',
  '【纸鸢:侦查】',
  '（纸鸢）的侦查检定 ',
  '<纸鸢:50>侦查检定 ',
  '【纸鸢:50】侦查检定 '
])('骰子结构化回执识别团员 %s', (prefix) => {
  const m = dice(prefix + 'D100=41/50【成功】')
  expect(parsedRolls(m.text, createRollContext()(m.text, false, m.displayName, m))).toMatchObject([
    { actor: '纸鸢', value: 41 }
  ])
  const quoted = line('KP', '> <纸鸢>的侦查检定：D100=41/50【成功】')
  expect(stats(record([quoted])).total).toBe(0)
})

it('分段暗骰头也能被明确回复，目标角色不必等于发指令的人', () => {
  const r = record([
    line('主持人', '.rh', { id: 'cmd' }),
    dice('来自群 森林（66888899） 暗骰结果如下：', { id: 'segment' }),
    line('主持人', '轮到下一位了。'),
    dice('[CQ:reply,id=segment]' + dark, media),
    dice(visible)
  ])
  expect(stats(r)).toMatchObject({ total: 1, normalSuccess: 1 })
  expect(project(r).filter((m) => m.privateRoll && m.text)).toMatchObject([
    { text: 'D100=96', images: [], header: '' }
  ])
})
it('没有标成骰子的历史附件回执也不能公开身份，普通数字对白不截走请求', () => {
  const r = record([
    line('纸鸢', '.rh'),
    line('KP', '12'),
    line('没有角色标记', '96 [CQ:image,file=secret.png]', media),
    dice(visible)
  ])
  const view = project(r)
  expect(view[1]?.header).toContain('KP')
  expect(view[1]?.text).toBe('12')
  expect(view[2]).toMatchObject({ privateRoll: true, header: '', images: [], text: '96' })
  expect(stats(r)).toMatchObject({ total: 1, normalSuccess: 1 })
})
it('数字日期和钟点只作分段信息，多对一明确回复不会丢失保密性', () => {
  const r = record([
    line('纸鸢', '.rh', { id: 'a' }),
    line('春雪', '.rh', { id: 'b' }),
    dice('[CQ:reply,id=a]来自群 北风（88776655） 19:10 暗骰结果如下：', { id: 'head' }),
    dice('[CQ:reply,id=head]96', media),
    dice('[CQ:reply,id=b]' + dark),
    dice(visible)
  ])
  expect(stats(r).total).toBe(1)
  expect(
    project(r)
      .filter((m) => m.privateRoll && m.text)
      .map((m) => m.text)
  ).toEqual(['96', 'D100=96'])
})

it.each([true, false])(
  '有多条指令待回时，来自骰子的裸数附件不公开身份，也不强配给某个人（第二条暗骰 %s）',
  (secondDark) => {
    const r = record([
      line('纸鸢', '.rh', { id: 'private1' }),
      line('春雪', secondDark ? '.rh' : '.ra 侦查', { id: 'other' }),
      line('KP', '88'),
      dice('96 [CQ:image,file=secret-name.png]', media),
      dice('[CQ:reply,id=private1]' + dark, media),
      dice('[CQ:reply,id=other]<春雪>的侦查检定 D100=45/50【成功】')
    ])
    const view = project(r)
    expect(view[2]?.header).toContain('KP')
    expect(view[3]).toMatchObject({ privateRoll: true, reviewRoll: true, header: '', text: '96', images: [] })
    expect(view[4]).toMatchObject({ privateRoll: true, text: 'D100=96' })
    expect(stats(r).total).toBe(secondDark ? 0 : 1)
    expect(!!view[5]?.privateRoll).toBe(secondDark)
    expect(applyLogFilters(r.rawContent!, { ...wide, simplifyRolls: false })[3]?.images).toEqual(media.images)
  }
)

it('分段提示之后，主持人的数字对白也不领取骰子的回执', () => {
  const r = record([line('纸鸢', '.rh'), dice('暗骰结果：19:10'), line('KP', '12'), dice(dark, media)])
  const view = project(r)
  expect(view.find((m) => m.text === '12')?.header).toContain('KP')
  expect(view.at(-1)).toMatchObject({ privateRoll: true, header: '', text: 'D100=96', images: [] })
  expect(stats(r).total).toBe(0)
})
