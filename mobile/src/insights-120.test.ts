import { describe, expect, it } from 'vitest'
import { critical, rollsIn, emptyStats, countRecord, searchRecord, playDay } from '../../src/shared/insights'
import { DEFAULT_FILTER_PRESET, type SessionRecord, type ModuleRecord } from '../../src/shared/types'
import { readTravel, compare, mergeLibrary, undoPack, pickExtras, type Travel } from '../../src/shared/transfer'
const now = '2026-12-19T00:00:00.000Z'
const a: ModuleRecord = {
  id: 'a',
  name: '测试',
  kps: [],
  pairs: [],
  playStatus: 'running',
  order: 0,
  collapsed: false,
  createdAt: now,
  updatedAt: now
}
const r: SessionRecord = {
  id: 'r',
  name: '序章',
  sourceType: 'manual',
  moduleId: 'a',
  sequenceNo: 1,
  dateSource: 'manual',
  status: 'manual',
  order: 0,
  playDate: '2026-01-19',
  manualContent: 'D100=05/65 普通成功\nＤ１００＝９６／９９ 成功\n1d100=6/88 大成功\nD100=95/20 大失败',
  createdAt: now,
  updatedAt: now
}
const base: Travel = {
  format: 'coc-journal-1',
  exportedAt: now,
  modules: [a],
  records: [r],
  characters: [],
  life: [],
  marks: []
}
describe('1.2.0 自定义桌规与档案', () => {
  it('完整划分 1..100，含边界且不接受非法值', () => {
    const rolls = Array.from({ length: 100 }, (_, i) => critical(i + 1))
    expect(rolls.filter((v) => v === '大成功')).toHaveLength(5)
    expect(rolls.filter((v) => v === '大失败')).toHaveLength(5)
    expect([1, 5, 6, 95, 96, 100].map(critical)).toEqual([
      '大成功',
      '大成功',
      '普通',
      '普通',
      '大失败',
      '大失败'
    ])
    for (const n of [0, -1, 101, 4.5, NaN, Infinity]) expect(critical(n)).toBeUndefined()
  })
  it('依据数值，忽略冲突的骰子标签，保留原文和换行', () => {
    const before = JSON.stringify(r),
      report = emptyStats()
    countRecord(report, r)
    expect(report).toMatchObject({ total: 4, success: 1, failure: 1 })
    expect(JSON.stringify(r)).toBe(before)
    const found = searchRecord(
      r,
      {
        keyword: '',
        only: '大失败',
        start: '2026-01-01',
        end: '2026-12-19',
        role: '',
        name: '',
        visible: false,
        manual: true,
        excludeDice: false
      },
      DEFAULT_FILTER_PRESET
    )
    expect(found.map((x) => x.messageId)).toEqual(['manual-1'])
  })
  it('不把目标值、其他骰子和未决公式算进 D100 结果', () => {
    expect(rollsIn('2d100=1 d20=5 1d100=101 D100=0 D100=4.9 D100=3+4=7 侦查=1/100')).toEqual([])
    expect(rollsIn('D100=1/99，d100:100/1\nD100=96/99 惩罚骰\nD100=95/96')).toEqual([1, 100, 95])
  })
  it('只采用真实的游玩年月日', () => {
    expect(playDay(r)).toBe('2026-01-19')
    expect(playDay({ ...r, playDate: '20260229' })).toBe('')
    expect(playDay({ ...r, playDate: '01-19' })).toBe('')
  })
  it('重复文件幂等，不由文件中空正文覆盖已有内容', () => {
    expect(compare(base, readTravel(JSON.parse(JSON.stringify(base))))).toEqual([])
    const blank = { ...base, records: [{ ...r, manualContent: '' }] }
    expect(compare(base, blank)[0]?.blocked).toBeTruthy()
    expect(() => mergeLibrary(base, blank, ['records:r'])).toThrow()
    expect(() => readTravel({ ...base, records: [r, r] })).toThrow()
    expect(() => readTravel({ ...base, records: [{ ...r, rawContent: {} }] })).toThrow()
  })
  it('合并增量只添加所选场次，身份冲突不自动覆盖，引用缺失拒绝', () => {
    const changed = { ...r, manualContent: '改动' },
      added = { ...r, id: 'b', sequenceNo: 2 }
    const pack = { ...base, records: [changed, added] }
    const chosen = compare(base, pack)
      .filter((c) => !c.conflict && !c.blocked)
      .map((c) => c.key)
    expect(mergeLibrary(base, pack, chosen).records).toEqual([r, added])
    expect(() =>
      mergeLibrary(base, { ...base, records: [{ ...added, moduleId: 'missing' }] }, chosen)
    ).toThrow()
    expect(pickExtras(pack, base, base)).toEqual({ marks: [], life: [] })
  })
  it('撤销必须核对完整原件和后续变动', () => {
    expect(undoPack(base, [{ ...r, manualContent: 'old' }], [r]).records[0]?.manualContent).toBe('old')
    expect(() => undoPack(base, [r], [{ ...r, manualContent: 'stale' }])).toThrow()
  })
})
