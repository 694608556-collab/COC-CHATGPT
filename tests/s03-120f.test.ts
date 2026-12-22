import { expect, it } from 'vitest'
import { publicCoc7Bytes, publicCoc7Workbook } from './fixtures/coc7'
import { previewCoc7Import } from '../src/shared/coc7-import'
import { createEmptyCharacter, createSkill } from '../src/shared/coc-rules'
import { summarizeCard } from '../src/shared/journal'

it('S03 导入成功率未拆分也进入生涯和成长快照，不反推来源或改卡', () => {
  const book = publicCoc7Workbook()
  const sheet = book.Sheets['人物卡']!
  sheet.AN35 = { t: 'n', v: 72 }
  sheet.F18 = { t: 's', v: '导航' }
  sheet.R18 = { t: 'n', v: 15 }
  const { character } = previewCoc7Import(publicCoc7Bytes(book), 'S03.xlsx')
  const before = JSON.stringify(character)
  const summary = summarizeCard(character)
  expect(summary).toContain('侦查 72')
  expect(summary).toContain('领航 15')
  expect(summary).toContain('技艺：公开专长 15')
  expect(JSON.stringify(character)).toBe(before)
  expect(summarizeCard(JSON.parse(before))).toBe(summary)
})

it('S03 两版空白卡的默认技能不进摘要，分项只合计一次，无值技能不冒充投入', () => {
  for (const edition of [6, 7] as const) {
    const card = createEmptyCharacter({ edition, name: '独立控制' })
    for (const s of card.skills) expect(summarizeCard(card)).not.toContain(s.name + ' ')
    const search = card.skills.find((s) => s.name === '侦查')!
    search.base = 72
    expect(summarizeCard(card)).toContain('侦查 72')
    card.edition = edition === 7 ? 6 : 7
    expect(summarizeCard(card)).not.toMatch(/会计 |攀爬 |跳跃 /)
    card.skills = [
      { ...createSkill('侦查', 25), occupation: 30, interest: 10, growth: 7 },
      { ...createSkill('领航', 10), growth: 5 },
      createSkill('急救', 30),
      createSkill('未填写', 0),
      createSkill('   ', 99)
    ]
    const summary = summarizeCard(card)
    expect(summary.match(/侦查 72/g)).toHaveLength(1)
    expect(summary.match(/领航 15/g)).toHaveLength(1)
    expect(summary).not.toMatch(/急救 30|未填写| 99/)
  }
})
