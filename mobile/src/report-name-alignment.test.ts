import { describe, expect, it } from 'vitest'
import { reportForImage, reportSessionLabel, type AnnualPreview } from '../../src/shared/annual-report'
import { planImage, reportContent, type ReportImage } from '../../src/shared/image-layout'

const short = '雨港'
const long = '海岸来信，调查员与灯塔管理员的约定——第一部'
function paint(personal: boolean, modules?: ReportImage['modules']) {
  const report: ReportImage = {
    year: '2026',
    personal,
    total: 4,
    success: 1,
    failure: 1,
    peak: '2026-06',
    person: '林岚',
    modules: modules ?? [
      { name: short, characters: ['林岚'], status: '已结团', sessions: 2 },
      { name: long, characters: ['江禾', '沈星'], status: '进行中', sessions: 103 },
      { name: '旧车站', characters: ['初夏'], status: '进行中', sessions: 4 }
    ]
  }
  const rows: { value: string; x: number; y: number; size: number; end: number; color: string }[] = []
  const size = () => Number(ctx.font.match(/([\d.]+)px/)?.[1])
  const ctx: CanvasRenderingContext2D = new Proxy(
    {
      font: '',
      measureText: (s: string) => ({ width: Array.from(s).length * size() }),
      fillText(value: string, x: number, y: number, maxWidth?: number) {
        rows.push({
          value,
          x,
          y,
          size: size(),
          end: x + Math.min(ctx.measureText(value).width, maxWidth ?? Infinity),
          color: String(ctx.fillStyle)
        })
      },
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} })
    },
    { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }
  ) as unknown as CanvasRenderingContext2D
  const content = reportContent(report)
  const before = JSON.stringify(content)
  planImage(ctx, content).ops.forEach((op) => op.draw(ctx))
  expect(JSON.stringify(content)).toBe(before)
  return rows
}

describe('个人报告长图的模组和角色在同一行', () => {
  it('按整张报告最宽的组合统一字号，每行名称同一基线，不侵占状态或场数', () => {
    const rows = paint(true)
    const lookup = (value: string) => {
      const row = rows.find((r) => r.value === value)
      expect(row, value).toBeDefined()
      return row!
    }
    for (const [title, names, count] of [
      [short, '林岚', '2 场'],
      [long, '江禾、沈星', '103 场'],
      ['旧车站', '初夏', '4 场']
    ] as const) {
      const mod = lookup(title)
      const pc = lookup('· ' + names)
      const sessions = lookup(count)
      const badge = rows.find((r) => r.y === mod.y && ['已结团', '进行中'].includes(r.value))!
      expect(pc.size).toBe(mod.size)
      expect(pc.size).toBeGreaterThan(0)
      expect(pc.y).toBe(mod.y)
      expect(sessions.y).toBe(mod.y)
      expect(pc.color).not.toBe(mod.color)
      expect(pc.x).toBeGreaterThan(mod.end)
      expect(pc.end).toBeLessThanOrEqual(badge.x - (144 - (badge.end - badge.x)) / 2 - 23)
      expect(sessions.x).toBeGreaterThan(badge.end)
    }
    expect(lookup(short).size).toBeLessThan(37)
    expect(lookup(long).size).toBe(lookup(short).size)
    expect(lookup('旧车站').size).toBe(lookup(short).size)
  })
  it('每张图独立取能全部放下的最大字号，与排序无关，短名称报告保留 37px', () => {
    const header: ReportImage['modules'][number] = {
      name: short,
      status: '已结团',
      sessions: 1,
      characters: ['林岚']
    }
    const longest = { ...header, name: long, characters: ['江禾', '沈星'] }
    const noRole = { ...header, name: '来信', characters: [] }
    const names = [short, long, '来信', '· 林岚', '· 江禾、沈星']
    const sizes = (modules: ReportImage['modules']) =>
      paint(true, modules)
        .filter((r) => names.includes(r.value))
        .map((r) => r.size)
    const first = sizes([longest, noRole, header])
    expect(first).toHaveLength(5)
    expect(new Set(first).size).toBe(1)
    expect(first[0]).toBe(Math.floor((638 - 12) / Array.from(long + '· 江禾、沈星').length))
    expect(sizes([header, noRole, longest])).toEqual(first)
    expect(sizes([header])).toEqual([37, 37])
  })
  it('全桌报告仍然隐藏角色并完整显示长模组名', () => {
    const rows = paint(false)
    const all = rows.map((r) => r.value).join('')
    expect(all).toContain(long)
    expect(all).not.toMatch(/江禾|沈星|初夏/)
  })
})

it('预览区分个人与全桌，导出长图只显示个人场数，和原单场数版的字号、位置完全一致', () => {
  const preview: AnnualPreview = {
    year: '2026',
    personal: true,
    total: 4,
    success: 1,
    failure: 1,
    peak: '2026-06',
    person: '',
    modules: [
      { name: long, characters: ['江禾', '沈星'], status: '已结团', sessions: 84, tableSessions: 87 },
      { name: short, characters: ['林岚'], status: '进行中', sessions: 1, tableSessions: 113 }
    ]
  }
  expect(preview.modules.map(reportSessionLabel)).toEqual(['个人 84 场 / 全桌 87 场', '个人 1 场 / 全桌 113 场'])
  const image = reportForImage(preview)
  const rows = paint(true, image.modules)
  const expected: ReportImage['modules'] = [
    { name: long, characters: ['江禾', '沈星'], status: '已结团', sessions: 84 },
    { name: short, characters: ['林岚'], status: '进行中', sessions: 1 }
  ]
  expect(image.modules).toEqual(expected)
  expect(rows).toEqual(paint(true, expected))
  expect(rows.map(r => r.value)).toEqual(expect.arrayContaining(['84 场', '1 场']))
  expect(rows.some(r => r.value.includes('全桌') || r.value.includes('87 场'))).toBe(false)
  expect(rows.some(r => r.value.startsWith('个人共 85 场'))).toBe(true)
  expect(reportSessionLabel(preview.modules[0]!)).toBe('个人 84 场 / 全桌 87 场')
})
