import { describe, it, expect } from 'vitest'
import { createEmptyCharacter, createSkill } from '../../src/shared/coc-rules'
import { cardContent, planImage, textContent, wrapText } from '../../src/shared/image-layout'
import { imageName } from '../../src/shared/image-png'
import type { ModuleRecord } from '../../src/shared/types'

describe('长图的可见字段与安全文件名', () => {
  it.each([6, 7] as const)('完整渲染第 %i 版当前角色，不导出隐藏技能和内部字段', (edition) => {
    const card = createEmptyCharacter({ edition, name: '公开调查员', moduleIds: ['one', 'two'] })
    card.skills = [
      { ...createSkill('侦查', 40), growth: 4 },
      { ...createSkill('隐藏技能', 50), hidden: true }
    ]
    card.story = '第一段\n\n当前经历😃'
    card.weapons = [{ name: '小刀', damage: '1D4', ammo: 0, 自定属性: '保留' }]
    card.items = ['怀表', '钢笔']
    card.background = { secret: '秘密', 旧版字段: '完整导出' }
    card.derived.luck6 = 72
    card.derived.luck7 = 61
    card.occupationPointOverride = 0
    const before = JSON.stringify(card)
    const image = cardContent(card, [
      { id: 'one', name: '公开甲' },
      { id: 'two', name: '公开乙' },
      { id: 'three', name: '无关模组' }
    ] as ModuleRecord[])
    expect(image.title).toBe('公开调查员')
    const fields = image.sections.flatMap((section) => section.values)
    expect(fields).toEqual(
      expect.arrayContaining([
        ['侦查', '44'],
        ['关联模组', '公开甲、公开乙'],
        ['难言之隐', '秘密'],
        ['旧版字段', '完整导出'],
        ['职业点调整', '0'],
        ['', '怀表'],
        ['', '钢笔'],
        ['', card.story],
        ['幸运 LUCK', edition === 6 ? '72' : '61']
      ])
    )
    const body = JSON.stringify(image)
    for (const term of ['1D4', '装弹 0', '自定属性 保留']) expect(body).toContain(term)
    for (const term of ['隐藏技能', '无关模组', card.id, 'editionSnapshots']) expect(body).not.toContain(term)
    expect(JSON.stringify(card)).toBe(before)
  })

  it('调查员星轨底纹无独立图标，姓名可用满左右边距之间的宽度', () => {
    const card = createEmptyCharacter({ edition: 7, name: '沈'.repeat(15), moduleIds: [] })
    const rects: number[][] = []
    const labels: string[] = []
    const stars: number[] = []
    const ctx = new Proxy(
      {
        measureText: (s: string) => ({ width: Array.from(s).length * 62 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        arc: (_x: number, _y: number, radius: number) => stars.push(radius),
        fillRect: (...rect: number[]) => rects.push(rect),
        fillText: (s: string) => labels.push(s)
      },
      { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }
    ) as unknown as CanvasRenderingContext2D
    const content = cardContent(card, [])
    for (const op of planImage(ctx, content).ops) {
      if (op.y < 240) op.draw(ctx)
    }
    expect(rects).toEqual([[0, 0, 1080, 240]])
    expect(labels).toEqual([content.kicker, card.basic.name])
    expect(stars.filter((radius) => radius < 6).length).toBeGreaterThan(80)
    expect(stars.some((radius) => radius > 20 && radius < 200)).toBe(false)
  })

  it('自动折行保留长段、空行和 Unicode 字符，不改变文字顺序', () => {
    const ctx = { measureText: (s: string) => ({ width: Array.from(s).length * 10 }) as TextMetrics }
    const original = '🗝️已经失去光泽。\r\n\r\n' + '夜'.repeat(3001) + '终章'
    const lines = wrapText(ctx, original, 60)
    expect(lines).toContain('')
    expect(lines.join('')).toBe(original.replace(/\r\n/g, ''))
    expect(lines.every((item) => Array.from(item).length <= 6)).toBe(true)
    expect(textContent('团情', ['a', '', 'c']).sections[0]!.values).toEqual([
      ['', 'a'],
      ['', ''],
      ['', 'c']
    ])
  })

  it('导出的标题不能更改路径或扩展名', () => {
    const result = imageName('../:/\\|*<>\u0000"' + '🌙'.repeat(200) + '.exe')
    expect(result).toMatch(/^COC-[^\\/:*?"<>|]+\.png$/)
    expect(new TextEncoder().encode(result).length).toBeLessThan(255)
  })
})
