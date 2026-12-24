import { describe, expect, it } from 'vitest'
import { createEmptyCharacter } from '../../src/shared/coc-rules'
import {
  cardContent,
  hasStarHeader,
  imageWidth,
  planImage,
  reportContent,
  reportDetail,
  reportGrades,
  reportSummary,
  textContent,
  type ImageContent,
  type ReportImage
} from '../../src/shared/image-layout'
import type { ModuleRecord } from '../../src/shared/types'

function render(content: ImageContent) {
  const written: { s: string; left: number; right: number; y: number; face: string; color: string }[] = []
  const dots: number[][] = []
  const gradient = () => ({ addColorStop() {} })
  const width = (s: string) => {
    const size = Number(ctx.font.match(/(\d+)px/)?.[1] ?? 32)
    return Array.from(s).reduce((w, ch) => w + (ch.charCodeAt(0) < 128 ? 0.6 : 1) * size, 0)
  }
  const ctx: CanvasRenderingContext2D = new Proxy(
    {
      font: '',
      createLinearGradient: gradient,
      createRadialGradient: gradient,
      measureText: (s: string) => ({ width: width(s) }),
      arc(...args: number[]) {
        dots.push(args)
      },
      fillText(s: string, left: number, y: number) {
        written.push({ s, left, y, right: left + width(s), face: ctx.font, color: String(ctx.fillStyle) })
      }
    },
    { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }
  ) as unknown as CanvasRenderingContext2D
  const plan = planImage(ctx, content)
  plan.ops.forEach((op) => op.draw(ctx))
  const find = (s: string) => written.find((row) => row.s === s)!
  return { written, dots, find, height: plan.height }
}

function makeCard() {
  const card = createEmptyCharacter({ edition: 7, name: '公开调查员', moduleIds: ['a'] })
  Object.assign(card.basic, {
    occupation: '学生',
    age: '19',
    gender: '女',
    birthplace: '',
    residence: '雾港'
  })
  return card
}
const modules = [{ id: 'a', name: '回声剧院' }] as ModuleRecord[]
const fixture: ReportImage = {
  year: '2026',
  modules: [
    { name: '回声剧院', status: '进行中', sessions: 10 },
    { name: '潮汐以北', status: '已结团', sessions: 16 }
  ],
  total: 700,
  d100: 608,
  normalSuccess: 342,
  normalFailure: 198,
  success: 32,
  failure: 28,
  peak: '2026-07 · 10 场',
  person: '公开团员 · 35 条'
}

describe('星轨档案和紧凑基本资料', () => {
  it('两种长图使用相同可重复绘制的星图，普通分享片段保持原样', () => {
    const card = cardContent(makeCard(), modules)
    const report = reportContent(fixture)
    const excerpt = textContent('摘录', ['普通分享'])
    expect(hasStarHeader(card)).toBe(true)
    expect(hasStarHeader(report)).toBe(true)
    expect(hasStarHeader(excerpt)).toBe(false)
    const stars = render(card).dots
    expect(stars.length).toBeGreaterThan(80)
    expect(stars).toEqual(render(report).dots)
    expect(render(excerpt).dots).toEqual([])
    expect(render(report).find('跑团报告 · 2026 年').face).toMatch(/^700 62px/)
  })

  it('精彩片段与档案共用星图，称呼和正文同字号，匿名与多行正文不误当称呼', () => {
    const excerpt = textContent('精彩片段', [
      { name: 'KP', text: '第一行\n第二行' },
      { text: '匿名正文' },
      { name: '调查员', text: '第三句' }
    ])
    const { dots, find } = render(excerpt)
    expect(hasStarHeader(excerpt)).toBe(true)
    expect(dots).toEqual(render(reportContent(fixture)).dots)
    for (const name of ['KP', '调查员']) {
      expect(find(name).color).toBe('#6541d7')
      expect(find(name).face).toMatch(/^600 33px/)
    }
    for (const line of ['第一行', '第二行', '匿名正文', '第三句']) {
      expect(find(line).color).toBe('#24223d')
      expect(find(line).face).toMatch(/^400 33px/)
    }
    expect(find('匿名正文').y - find('第二行').y).toBeGreaterThan(find('第二行').y - find('第一行').y)
  })

  it('职业年龄、性别居住地配对，关联模组独占一行', () => {
    const { find } = render(cardContent(makeCard(), modules))
    for (const [label, value, rightLabel, rightValue] of [
      ['职业', '学生', '年龄', '19'],
      ['性别', '女', '居住地', '雾港']
    ] as const) {
      expect(new Set([label, value, rightLabel, rightValue].map((s) => find(s).y)).size).toBe(1)
      expect(find(value).right).toBeLessThan(find(rightLabel).left)
      expect(find(rightLabel).right).toBeLessThan(find(rightValue).left)
    }
    expect(find('回声剧院').y).toBe(find('关联模组').y)
    expect(find('关联模组').y).toBeGreaterThan(find('雾港').y)
    expect(find('职业').left).toBe(find('关联模组').left)
    expect(find('19').left).toBe(find('雾港').left)
    expect(find('出生地')).toBeUndefined()
  })

  it('空字段不占位，长资料两列不相撞，保留出生地及完整模组名', () => {
    const card = makeCard()
    card.basic.occupation = '调查员'.repeat(15)
    card.basic.residence = '居住地资料'.repeat(10)
    card.basic.birthplace = '旧港'
    const fullName = '公开资料'.repeat(25)
    const content = () => cardContent(card, [{ id: 'a', name: fullName }] as ModuleRecord[])
    const { written, find } = render(content())
    expect(find('旧港').y).toBeGreaterThan(find('居住地').y)
    expect(find('旧港').y).toBeLessThan(find('关联模组').y)
    expect(written.map((r) => r.s).join('')).toContain(fullName)
    const details = written.filter((r) => r.y >= find('职业').y && r.y < find('调查员属性').y)
    for (const label of details) {
      expect(label.right).toBeLessThanOrEqual(imageWidth - 59)
      expect(
        details.some((r) => r.y === label.y && r !== label && r.left < label.right && r.right > label.left)
      ).toBe(false)
    }
    card.basic.occupation = ''
    const partial = render(content())
    expect(partial.find('职业')).toBeUndefined()
    expect(partial.find('年龄').left).toBe(partial.find('性别').left)
  })
})

describe('年度报告统计排版', () => {
  it.each([true, false])('紧凑骰点区在两行两列之间均保留 16 像素，个人模式 %s', (personal) => {
    const { find } = render(reportContent({ ...fixture, personal }))
    const left = find('成功')
    const right = find('失败')
    const below = find('大成功')
    const last = find('大失败')
    const innerPadding = 26
    const tileHeight = 128
    expect(right.left - find('342 次').right - 2 * innerPadding).toBe(16)
    expect(below.y - left.y - tileHeight).toBe(16)
    expect([last.left, last.y]).toEqual([right.left, below.y])
  })

  it('只按四类已判定结果计算百分比，非 D100 和未定 D100 仅进入总计', () => {
    expect(reportSummary(fixture)).toBe('全桌共 26 场 · 700 次明骰')
    expect(reportDetail(fixture)).toContain('D100 明骰 608 次')
    expect(reportDetail(fixture)).toContain('600 次')
    expect(reportGrades(fixture)).toEqual([
      { label: '成功', count: 342, percent: '57.0%' },
      { label: '失败', count: 198, percent: '33.0%' },
      { label: '大成功', count: 32, percent: '5.3%' },
      { label: '大失败', count: 28, percent: '4.7%' }
    ])
    const { find } = render(reportContent(fixture))
    for (const grade of reportGrades(fixture)) {
      expect(find(grade.label)).toBeDefined()
      expect(find(grade.count + ' 次')).toBeDefined()
      expect(find(grade.percent)).toBeDefined()
    }
    expect(find('发言最多的人员')).toBeDefined()
    expect(find('个人')).toBeUndefined()
    expect(reportSummary({ ...fixture, total: 608 })).toBe('全桌共 26 场 · 608 次 D100 明骰')
    const unknown = { ...fixture, normalSuccess: 0, normalFailure: 0, success: 0, failure: 0 }
    expect(reportGrades(unknown).every((g) => g.percent === '—')).toBe(true)
    expect(reportDetail(unknown)).not.toMatch(/NaN|Infinity/)
  })

  it('个人报告保留一模组多角色、长名与状态，隐藏发言最多人员和对应名字', () => {
    const names = ['调查员甲', '调查员乙', '星'.repeat(70)]
    const personal: ReportImage = {
      ...fixture,
      personal: true,
      modules: [{ name: '长模组'.repeat(20), status: '已结团', sessions: 23, characters: names }]
    }
    expect(reportSummary(personal)).toBe('个人共 23 场 · 700 次明骰')
    const { find, written } = render(reportContent(personal))
    expect(find('最活跃月份')).toBeDefined()
    expect(find('发言最多的人员')).toBeUndefined()
    expect(find(fixture.person)).toBeUndefined()
    const leftArea = written.filter(
      (r) => r.y < find('本桌规则').y && r.y > 240 && r.s !== '23 场' && r.s !== '已结团'
    )
    const strings = leftArea.map((r) => r.s).join('')
    for (const name of [...names, personal.modules[0]!.name]) expect(strings).toContain(name)
    expect(Math.max(...leftArea.map((r) => r.right))).toBeLessThan(find('已结团').left)
    expect(find('已结团').right).toBeLessThan(find('23 场').left)
  })

  it.each([true, false])('长图底部的数值沿用合计的紫色，标签保持深色，个人模式 %s', (personal) => {
    const { find } = render(reportContent({ ...fixture, personal, words: 12345 }))
    const label = find(personal ? '个人合计' : '全桌合计')
    const total = find('12,345 字')
    expect(total.color).toBe('#6541d7')
    expect(label.color).toBe('#24223d')
    expect(find('最活跃月份').color).toBe(label.color)
    expect(find('2026年7月 · 10 场').color).toBe(total.color)
    if (personal) {
      expect(find(fixture.person)).toBeUndefined()
    } else {
      expect(find('发言最多的人员').color).toBe(label.color)
      expect(find(fixture.person).color).toBe(total.color)
    }
  })

  it('全桌长图中发言最多的人员与月份同字号、同字重、同颜色，长称呼保持右对齐', () => {
    for (const person of ['KP · 87 条', '调查员'.repeat(20) + ' · 12345 条']) {
      const { find, written } = render(reportContent({ ...fixture, person }))
      const month = find('最活跃月份')
      const date = find('2026年7月 · 10 场')
      const label = find('发言最多的人员')
      expect(label).toMatchObject({ left: month.left, face: month.face, color: month.color })
      const lines = written.filter((row) => row.y >= label.y && row.s !== label.s && row.right === date.right)
      expect(lines.map((line) => line.s).join('')).toBe(person)
      for (const line of lines) {
        expect(line).toMatchObject({ face: date.face, color: date.color })
        expect(line.left).toBeGreaterThan(label.right)
      }
    }
  })

  it('文字、次数、百分比和发言统计按各自所在行对齐，月份只调整展示', () => {
    const report = { ...fixture, words: 17800, modules: [{ ...fixture.modules[0]!, words: 17800 }] }
    const { find, written } = render(reportContent(report))
    const sameSize = (...names: string[]) => {
      const sizes = names.map((name) => find(name).face.match(/\d+px/)![0])
      expect(new Set(sizes).size).toBe(1)
    }
    expect(written.some((r) => r.s === '·')).toBe(false)
    for (const g of reportGrades(report)) sameSize(g.label, g.count + ' 次', g.percent)
    sameSize('回声剧院', '10 场', '17,800 字')
    expect(find('场内发言统计').face).toBe(find(reportSummary(report)).face)
    expect(find('最活跃月份').face).toBe(find('全桌合计').face)
    expect(find('2026年7月 · 10 场').face).toBe(find('最活跃月份').face)
    expect(report.peak).toBe('2026-07 · 10 场')
    const personal = {
      ...report,
      personal: true,
      peak: '2026-11 · 1 场',
      modules: [{ ...report.modules[0]!, characters: ['角色乙', '调查员甲的另一个署名'] }]
    }
    const other = render(reportContent(personal))
    expect(other.find('2026年11月 · 1 场').face).toBe(other.find('个人合计').face)
    const title = other.find('回声剧院')
    for (const name of ['10 场', '17,800 字', '· 角色乙、调查员甲的另一个署名']) {
      expect(other.find(name).face.match(/\d+px/)?.[0]).toBe(title.face.match(/\d+px/)?.[0])
    }
    expect(other.written.filter((r) => r.s === '17,800 字').at(-1)!.face).toBe(other.find('个人合计').face)
  })
})
