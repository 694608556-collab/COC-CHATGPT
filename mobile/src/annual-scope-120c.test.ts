import { describe, expect, it } from 'vitest'
import {
  createAnnualIndex,
  readPicks,
  savePicks,
  resolvePicks,
  type ReportChoices
} from '../../src/shared/report-actors'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { reportGrades } from '../../src/shared/image-layout'
import type { ModuleRecord, SessionRecord, LogMessage, CharacterData } from '../../src/shared/types'

const modules = [
  {
    id: 'a',
    name: '雾港',
    pairs: [
      { pc: '林岚', pl: '雾中人' },
      { pc: '顾南舟', pl: '风' },
      { pc: '另一个角色', pl: '风' }
    ],
    kps: ['守秘人'],
    playStatus: 'running'
  },
  { id: 'b', name: '星夜', pairs: [{ pc: '林岚', pl: '风' }], kps: [], playStatus: 'finished' },
  { id: 'c', name: '尚未开始', pairs: [], kps: [], playStatus: 'not_started' }
] as ModuleRecord[]
const cards = [
  { id: 'card', basic: { name: '顾南舟' }, moduleIds: ['a'] },
  { id: 'unused', basic: { name: '路人' }, moduleIds: [] }
] as CharacterData[]
function said(displayName: string, text: string, dice = false): LogMessage {
  return {
    id: 'line',
    displayName,
    text,
    type: 'text',
    order: 0,
    images: [],
    isDiceCommand: text.startsWith('.'),
    isOffTopic: false,
    raw: { isDice: dice }
  }
}
function row(id: string, moduleId: string, lines: LogMessage[], day = '2026-01-12'): SessionRecord {
  return {
    id,
    moduleId,
    sourceType: 'online',
    playDate: day,
    rawContent: { parserVersion: 2, messages: lines.map((m, i) => ({ ...m, id: id + '-' + i, order: i })) }
  } as SessionRecord
}
const sample = [
  row('1', 'a', [
    said('林岚', '.ra 聆听'),
    said('任意骰', '<林岚>的聆听检定：D100=35/75【困难成功】', true),
    said('林岚', '.r 3d6*5'),
    said('任意骰', '晨雾散开，<林岚>3d6*5=10[3d6=2+4+4]*5=50年', true),
    said('雾中人', '.ra 侦查'),
    said('任意骰', 'D100=96/99【成功】', true),
    said('守秘人', '.r1d2'),
    said('任意骰', '<守秘人>1d2=1', true),
    said('林岚', '.rh'),
    said('任意骰', '来自群 示例（123456789） D100=2/50', true),
    said('顾南舟', '.ra 力量'),
    said('另一种骰', '<顾南舟>的力量检定 D100=5/50【普通成功】', true),
    said('任意骰', '<任意骰>的敏捷检定 D100=100/70', true),
    said('林岚', '今天我们出发。'),
    said('林岚', '去港口吧。')
  ]),
  row(
    '2',
    'a',
    [
      said('风', '.ra 聆听'),
      said('任意骰', 'D100=10/80 成功', true),
      said('顾南舟', '.ra 潜行'),
      said('任意骰', '<顾南舟>的潜行检定 D100=85/50【失败】', true),
      said('任意骰', 'D100=62', true)
    ],
    '2026-03-15'
  ),
  row('3', 'b', [said('任意骰', '<林岚>的敏捷检定 D100=4/70', true)], '2026-04-05'),
  row('4', 'c', [said('任意骰', '<林岚>的敏捷检定 D100=2/70', true)]),
  row('5', 'b', [said('任意骰', '<林岚>的敏捷检定 D100=98/70', true)], '2025-11-01')
]
function scan(rows = sample) {
  const builder = createAnnualIndex(modules, cards, rows, '2026')
  for (const r of builder.entries) builder.add(r)
  return builder.finish()
}
describe('全桌明骰、个人多角色和统计范围', () => {
  it('单场筛掉暗骰、骰子本人和指令，保留由骰子代发的出目，带明细的公式只计一次', () => {
    const stats = emptyStats()
    countRecord(stats, sample[0]!)
    expect(stats).toMatchObject({
      total: 5,
      d100: 3,
      normalSuccess: 1,
      normalFailure: 0,
      success: 1,
      failure: 1
    })
    expect(stats.people.get('林岚')).toBe(2)
    expect(stats.people.has('任意骰')).toBe(false)
  })
  it('合计全部明骰，四种等级的分母只包含可判定的 D100，未开团和其他年份不混入', () => {
    const before = JSON.stringify(sample)
    const archive = scan()
    const result = archive.report()
    expect(result).toMatchObject({
      total: 9,
      d100: 7,
      normalSuccess: 2,
      normalFailure: 1,
      success: 2,
      failure: 1,
      person: '林岚 · 2 条'
    })
    expect(result.modules.map((m) => [m.name, m.sessions])).toEqual([
      ['雾港', 2],
      ['星夜', 1]
    ])
    expect(reportGrades(result).map((r) => [r.label, r.count, r.percent])).toEqual([
      ['成功', 2, '33.3%'],
      ['失败', 1, '16.7%'],
      ['大成功', 2, '33.3%'],
      ['大失败', 1, '16.7%']
    ])
    expect(JSON.stringify(sample)).toBe(before)
  })
  it('同一模组选两个角色，同场只算一次，PL 对应多角时不猜，其他模组同名分开', () => {
    const archive = scan()
    const a = archive.choices.get('a')!
    expect(a.map((pc) => pc.name)).toEqual(expect.arrayContaining(['顾南舟', '林岚']))
    expect(a.map((pc) => pc.name)).not.toContain('风')
    expect([...archive.choices.values()].flatMap((c) => c.map((x) => x.name))).not.toEqual(
      expect.arrayContaining(['任意骰'])
    )
    expect(a.every((pc) => !['雾中人', '路人', '守秘人', '另一种骰'].includes(pc.name))).toBe(true)
    const picked = new Map([
      ['a', a.filter((c) => c.name === '林岚' || c.name === '顾南舟').map((c) => c.key)]
    ])
    const result = archive.report(picked)
    expect(result).toMatchObject({
      personal: true,
      total: 5,
      d100: 4,
      normalSuccess: 1,
      normalFailure: 1,
      success: 1,
      failure: 1,
      person: ''
    })
    expect(result.modules).toHaveLength(1)
    expect(result.modules[0]?.sessions).toBe(2)
    expect(result.modules[0]?.characters?.sort()).toEqual(['林岚', '顾南舟'].sort())
    expect(archive.report(new Map([['b', archive.choices.get('b')!.map((c) => c.key)]])).total).toBe(1)
    expect(archive.report(new Map()).total).toBe(0)
    expect(archive.report().total).toBe(9)
  })
  it('编辑后的角色称呼识别原来的结果名，不把无归属掷骰分给上一个角色', () => {
    const pc = said('顾南舟', '.ra 幸运')
    pc.raw = {
      __logbook110: {
        version: 1,
        id: 'one-0',
        baseName: '船长',
        baseType: 'text',
        session: { name: '顾南舟', role: 'PC' }
      }
    }
    const archive = scan([
      row('one', 'a', [pc, said('X', '<船长>的幸运检定 D100=4/50', true), said('X', 'D100=100/50', true)])
    ])
    const key = archive.choices.get('a')!.find((v) => v.name === '顾南舟')!.key
    expect(archive.report(new Map([['a', [key, key]]]))).toMatchObject({ total: 1, success: 1, failure: 0 })
    expect(archive.report()).toMatchObject({ total: 2, success: 1, failure: 1 })
  })
  it('团员在不同场改用同一原昵称时，按本场身份优先，不把临时称呼带入其余场次', () => {
    function changed(id: string, name: string, role: string) {
      const m = said(name, '.ra 聆听')
      m.raw = {
        __logbook110: { version: 1, id: id + '-0', baseName: '风', baseType: 'text', session: { name, role } }
      }
      return m
    }
    const rows = [
      row('a1', 'a', [changed('a1', '林岚', 'PC'), said('星环', '<风> D100=5/60', true)]),
      row('a2', 'a', [changed('a2', '顾南舟', 'PC'), said('星环', '<风> D100=100/60', true)]),
      row('a3', 'a', [said('星环', '<风> D100=60/60', true)]),
      row('a4', 'a', [changed('a4', '临时旁白', 'KP'), said('星环', '<风> D100=34/60', true)])
    ]
    const builder = createAnnualIndex(modules, cards, rows, '2026')
    rows.forEach(builder.add)
    for (const index of [builder.finish(), builder.finish()]) {
      expect(index.report()).toMatchObject({ total: 4, success: 1, failure: 1 })
      const a = index.report(new Map([['a', ['林岚']]]))
      const b = index.report(new Map([['a', ['顾南舟']]]))
      expect(a).toMatchObject({ total: 1, success: 1, failure: 0 })
      expect(b).toMatchObject({ total: 1, success: 0, failure: 1 })
      expect(index.choices.get('a')!.map((p) => p.name)).not.toContain('风')
    }
  })
  it('同一原昵称只在本场有明确对应，不把其他场次的结果自动套给本场的角色', () => {
    const m = said('顾南舟', '.ra 侦查')
    m.raw = {
      __logbook110: {
        version: 1,
        id: 'x-0',
        baseName: '蓝鸟',
        baseType: 'text',
        session: { name: '顾南舟', role: 'PC' }
      }
    }
    const index = scan([
      row('x', 'a', [m, said('星环', '<蓝鸟> D100=3/50', true)]),
      row('y', 'a', [said('星环', '<蓝鸟> D100=99/55', true)])
    ])
    expect(index.report(new Map([['a', ['顾南舟']]]))).toMatchObject({ total: 1, success: 1, failure: 0 })
    expect(index.report(new Map([['a', ['蓝鸟']]]))).toMatchObject({ total: 1, success: 0, failure: 1 })
  })
  it('多个角色组合无可判定检定时不显示虚构的成功率，普通手动正文也能按名称识别', () => {
    const r = {
      id: 'm',
      moduleId: 'a',
      sourceType: 'manual',
      playDate: '2026-01-01',
      manualContent: '<林岚>1d2=1\n<顾南舟>2D6=8'
    } as SessionRecord
    const archive = scan([r])
    const result = archive.report(new Map([['a', archive.choices.get('a')!.map((c) => c.key)]]))
    expect(result).toMatchObject({ total: 2, d100: 0 })
    expect(reportGrades(result).every((g) => g.count === 0 && g.percent === '—')).toBe(true)
  })
  it('旧版手动正文中的空解析数组不盖掉原始文本，重复称呼不能盖掉后来的身份编辑', () => {
    const plain = row('p', 'a', [])
    plain.sourceType = 'manual'
    plain.manualContent = '<林岚> D100=55/70'
    const edited = said('顾南舟', '.ra 侦查')
    edited.raw = {
      __logbook110: {
        version: 1,
        id: 's-1',
        baseName: '游侠',
        baseType: 'text',
        session: { name: '顾南舟', role: 'PC' }
      }
    }
    const index = scan([
      plain,
      row('s', 'a', [said('顾南舟', '你好'), edited, said('北极星', '<游侠> D100=3/66', true)])
    ])
    expect(index.report()).toMatchObject({ total: 2, normalSuccess: 1, success: 1 })
    expect(index.report(new Map([['a', ['顾南舟']]]))).toMatchObject({ total: 1, success: 1 })
  })
  it('按模组和角色分别记忆，切换年份后保留未显示的旧角色，手动反选优先', async () => {
    const store = new Map<string, string>()
    const local = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v)
    }
    const pc = (key: string) => ({ key, name: key })
    const current: ReportChoices = new Map([
      ['a', [pc('林岚'), pc('宋迟')]],
      ['b', [pc('林岚')]]
    ])
    const previous: ReportChoices = new Map([['a', [pc('林岚'), pc('顾朝')]]])
    await savePicks(previous, new Map([['a', ['林岚', '顾朝']]]), local)
    const now = await readPicks(current, local)
    expect(resolvePicks(current, now, new Map())).toEqual(new Map([['a', ['林岚']]]))
    const changed = new Map([['a', new Map([['宋迟', true]])]])
    await savePicks(current, resolvePicks(current, now, changed), local)
    const earlier = await readPicks(previous, local)
    expect(resolvePicks(previous, earlier, changed)).toEqual(new Map([['a', ['林岚', '顾朝']]]))
    changed.get('a')!.set('顾朝', false)
    expect(resolvePicks(current, now, changed)).toEqual(new Map([['a', ['林岚', '宋迟']]]))
    expect(resolvePicks(previous, earlier, changed)).toEqual(new Map([['a', ['林岚']]]))
    expect(earlier.get('a')).toEqual(['林岚', '顾朝'])
    await savePicks(previous, resolvePicks(previous, earlier, changed), local)
    expect((await readPicks(current, local)).get('a')).toEqual(['林岚', '宋迟'])
    expect((await readPicks(previous, local)).get('a')).toEqual(['林岚'])
  })
  it('只记住本机每个模组选择的角色标识，信息损坏时不串选，清空后不再套用', async () => {
    const store = new Map<string, string>()
    const local = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v)
    }
    const choices: ReportChoices = scan().choices
    const values = choices.get('a')!.map((c) => c.key)
    const picks = new Map([['a', values.slice(0, 2)]])
    await savePicks(choices, picks, local)
    expect(JSON.stringify([...store])).not.toMatch(/林岚|顾南舟|任意骰|测试|123456789/)
    expect((await readPicks(choices, local)).get('a')).toEqual(values.slice(0, 2))
    expect((await readPicks(choices, local)).get('b') ?? []).toEqual([])
    await savePicks(choices, new Map(), local)
    expect((await readPicks(choices, local)).get('a') ?? []).toEqual([])
    store.forEach((_, k) => store.set(k, '{broken'))
    expect((await readPicks(choices, local)).size).toBe(0)
  })
})

describe('每个模组区分个人与全桌场次', () => {
  it('87 场里参与 84 场，只算自己的明骰、月份和场数，多角色同场不重复', () => {
    const absent = new Set([23, 53, 65])
    const rows = Array.from({ length: 87 }, (_, i) => {
      const no = i + 1
      const messages = [said('任意骰', '<顾南舟> D100=99/50', true)]
      if (!absent.has(no)) {
        messages.push(said('林岚', '打开信封。'), said('任意骰', '<林岚> D100=3/50', true))
      }
      return row('a' + no, 'a', messages, no <= 44 ? '2026-02-03' : '2026-03-04')
    })
    const index = scan(rows.concat([
      row('old', 'a', [said('林岚', '去年')], '2025-01-02'),
      row('not-started', 'c', [said('林岚', '未开团')]),
      row('other', 'b', [said('林岚', '不同模组')])
    ]))
    const pc = index.report(new Map([['a', ['林岚', '林岚']]]))
    expect(pc.modules).toEqual([
      { name: '雾港', status: '进行中', sessions: 84, tableSessions: 87, words: 336, characters: ['林岚'] }
    ])
    expect(pc).toMatchObject({ total: 84, d100: 84, success: 84, failure: 0, peak: '2026-02 · 43 场' })
    const two = index.report(new Map([['a', ['顾南舟', '林岚']]]))
    expect(two.modules).toHaveLength(1)
    expect(two.modules[0]).toMatchObject({ sessions: 87, tableSessions: 87 })
    expect(two).toMatchObject({ total: 171, success: 84, failure: 87, peak: '2026-02 · 44 场' })
    expect(index.report()).toMatchObject({ total: 171, success: 84, failure: 87 })
    expect(index.report().modules).toEqual([
      { name: '雾港', status: '进行中', sessions: 87, words: 336 },
      { name: '星夜', status: '已结团', sessions: 1, words: 4 }
    ])
  })
  it('按当前年份和模组分别计算分母，历年包括未注明日期的正文，不改变个人最活跃月份', () => {
    const rows = [
      row('s1', 'a', [said('林岚', '第一场')], '2026-03-01'),
      row('s2', 'a', [said('顾南舟', '第二场')], '2026-01-01'),
      row('s3', 'a', [said('顾南舟', '第三场')], '2026-01-02'),
      row('s4', 'b', [said('林岚', '另一模组')], '2026-03-02'),
      row('s5', 'b', [said('林岚', '往年')], '2025-04-03'),
      row('s6', 'a', [said('顾南舟', '无日期')], '')
    ]
    const picks = new Map([['a', ['林岚']], ['b', ['林岚']]])
    const selected = scan(rows).report(picks)
    expect(selected.modules.map(r => [r.sessions, r.tableSessions])).toEqual([[1, 3], [1, 1]])
    expect(selected.peak).toBe('2026-03 · 2 场')
    expect(selected.total).toBe(0)
    const all = createAnnualIndex(modules, cards, rows, '')
    all.entries.forEach(all.add)
    expect(all.finish().report(picks).modules.map(r => [r.sessions, r.tableSessions])).toEqual([[1, 4], [2, 2]])
    expect(scan(rows).report(new Map()).modules).toEqual([])
  })
})
