import { describe, expect, it } from 'vitest'
import { reportForImage, type AnnualPreview } from '../../src/shared/annual-report'
import { imageWidth, planImage, reportContent, type ReportImage } from '../../src/shared/image-layout'

const report: AnnualPreview = {
  year: '2026',
  personal: true,
  words: 128536,
  modules: [
    {
      name: '潮汐灯塔',
      characters: ['林岚', '宋迟'],
      status: '已结团',
      sessions: 3,
      tableSessions: 7,
      words: 128536
    },
    { name: '星夜', characters: ['夏舟'], status: '进行中', sessions: 1, tableSessions: 2, words: 0 }
  ],
  total: 1,
  success: 0,
  failure: 0,
  peak: '2026-06 · 4 场',
  person: ''
}

function paint(data: ReportImage) {
  const runs: { text: string; left: number; right: number; y: number; face: string }[] = []
  const ctx: CanvasRenderingContext2D = new Proxy(
    {
      font: '',
      measureText: (s: string) => ({ width: Array.from(s).length * Number(ctx.font.match(/(\d+)px/)?.[1]) }),
      fillText(text: string, left: number, y: number, maxWidth = Infinity) {
        runs.push({
          text,
          left,
          y,
          right: left + Math.min(ctx.measureText(text).width, maxWidth),
          face: ctx.font
        })
      },
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} })
    },
    { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }
  ) as unknown as CanvasRenderingContext2D
  const plan = planImage(ctx, reportContent(data))
  plan.ops.forEach((op) => op.draw(ctx))
  const start = runs.findIndex((r) => r.text === '场内发言统计')
  const end = runs.findIndex((r) => r.text === '最活跃月份')
  const words = start === -1 ? [] : runs.slice(start, end)
  return { runs, words, height: plan.height }
}

describe('年度报告长图的场内发言统计', () => {
  it('个人长图在明骰和活跃月份之间按模组列出角色、字数和合计，不混入全桌场次', () => {
    const { runs, words } = paint(reportForImage(report))
    expect(words.map((run) => run.text)).toEqual([
      '场内发言统计',
      '潮汐灯塔',
      '· 林岚、宋迟',
      '128,536 字',
      '星夜',
      '· 夏舟',
      '0 字',
      '个人合计',
      '128,536 字'
    ])
    expect(words[0]!.y).toBeGreaterThan(runs.find((r) => r.text === '大失败')!.y)
    expect(words.at(-1)!.y).toBeLessThan(runs.find((r) => r.text === '最活跃月份')!.y)
    expect(runs.some((r) => /全桌|7 场|2 场/.test(r.text))).toBe(false)
    for (const i of [1, 4]) {
      const title = words[i]!
      expect(title.face).toBe(runs.find((r) => r.text === title.text)!.face)
      expect(words[i + 1]!.y).toBe(title.y)
      expect(words[i + 2]!.y).toBe(title.y)
      expect(words[i + 1]!.right).toBeLessThan(words[i + 2]!.left)
    }
  })

  it('全桌报告保留超长模组名称和大数值，不展示角色，不重叠或越界', () => {
    const name = '山间的幽谷'.repeat(24)
    const { words } = paint({
      ...report,
      personal: false,
      words: Number.MAX_SAFE_INTEGER,
      modules: [{ ...report.modules[0]!, name, words: Number.MAX_SAFE_INTEGER }]
    })
    const value = '9,007,199,254,740,991 字'
    expect(words.map((r) => r.text).join('')).toBe('场内发言统计' + name + value + '全桌合计' + value)
    for (const run of words) {
      expect(run.left).toBeGreaterThanOrEqual(60)
      expect(run.right).toBeLessThanOrEqual(imageWidth - 60)
      expect(words.some((r) => r.y === run.y && r !== run && r.left < run.right && run.left < r.right)).toBe(
        false
      )
    }
  })

  it('零字与未提供字数的旧报告分开处理，旧报告不增加空栏', () => {
    const zero = { ...report, modules: [report.modules[1]!], words: 0 }
    const current = paint(zero)
    expect(current.words.filter((r) => r.text === '0 字')).toHaveLength(2)
    const previous = paint({ ...zero, words: undefined })
    expect(previous.words).toHaveLength(0)
    expect(previous.height).toBeLessThan(current.height)
  })
})
