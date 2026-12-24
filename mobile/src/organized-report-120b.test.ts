import { describe, expect, it } from 'vitest'
import { parseManual, prepareManual, organizedNames } from '../../src/shared/logbook-manual'
import { countRecord, emptyStats } from '../../src/shared/insights'
import { reportScope, annualReport } from '../../src/shared/annual-report'
import { reportContent, wrapText, planImage, cardContent } from '../../src/shared/image-layout'
import { createEmptyCharacter } from '../../src/shared/coc-rules'
import type { SessionRecord, ModuleRecord } from '../../src/shared/types'

describe('已整理的线下记录', () => {
  it('团员独占行，兼容空行、混排和同一人的多段，原文可以逐字还原', () => {
    const text =
      '林青\r\n\r\n“等等。”\r\n她看向窗外。\r\n\r\n守秘人\r\n\r\n“请说。”\r\n\r\n林青\r\n\r\n“我看见了。”'
    expect(parseManual(text).log).toBeUndefined()
    const parsed = parseManual(text, 'organized')
    expect(parsed.log?.messages.map((m) => [m.displayName, m.text])).toEqual([
      ['林青', '“等等。”\r\n她看向窗外。'],
      ['守秘人', '“请说。”'],
      ['林青', '“我看见了。”']
    ])
    expect(
      parsed.log?.messages
        .map((m) => {
          const raw = m.raw as { before: string; separator: string }
          return raw.before + m.text + raw.separator
        })
        .join('')
    ).toBe(text)
    expect(parsed.multiline).toBe(1)
    expect(
      prepareManual({ sourceType: 'manual', manualContent: text } as SessionRecord, 'organized').manualContent
    ).toBe(text)
  })
  it('独立称呼、冒号、同行正文，名单可排除疑似短句并保留前言和链接', () => {
    const text =
      '第一幕\n小雨：\n我进门。\n突然\n窗外有声音。\nKP:  请聆听。\nhttps://example.invalid/\n小雨\n.ra 聆听'
    const rows = parseManual(text, 'organized', ['小雨', 'KP']).log!.messages
    expect(rows.map((m) => m.displayName)).toEqual(['未署名', '小雨', 'KP', '小雨'])
    expect(rows.map((m) => m.text)).toEqual([
      '第一幕',
      '我进门。\n突然\n窗外有声音。',
      '请聆听。\nhttps://example.invalid/',
      '.ra 聆听'
    ])
    expect(rows[3]!.isDiceCommand).toBe(true)
    expect(organizedNames(text)).not.toContain('https')
    expect(organizedNames('慕雪（KP）\n门开了。', ['慕雪（KP）'])).toContain('慕雪（KP）')
    expect(parseManual(text, 'organized', []).log).toBeUndefined()
  })
})

describe('年度报告和中文长图', () => {
  it('只统计已开团且在范围内的模组，明骰按桌规，已结团和进行中同步，保留五位数', () => {
    const modules = [
      { id: 'A', name: '冬天', playStatus: 'running' },
      { id: 'B', name: '夏天', playStatus: 'finished' },
      { id: 'C', name: '春天', playStatus: 'not_started' }
    ] as ModuleRecord[]
    const records = [
      { moduleId: 'A', playDate: '2026-02-01', manualContent: '.rh\nD100=1\nD100=5/50' },
      { moduleId: 'B', playDate: '2026-02-03', manualContent: 'D100=96/99 成功' },
      { moduleId: 'B', playDate: '2026-03-01', manualContent: 'D100=95/99' },
      { moduleId: 'C', playDate: '2031-01-01', manualContent: 'D100=2' },
      { moduleId: 'C', playDate: '2026-02-01', manualContent: 'D100=3' }
    ] as SessionRecord[]
    const slice = reportScope(modules, records)
    expect(slice.years).toEqual(['2026'])
    const stats = emptyStats()
    slice.entries.forEach((r) => countRecord(stats, r))
    stats.people.set('小雪 123456789', 10521)
    const report = annualReport(slice.started, slice.entries, '2026', stats)
    expect(report).toEqual({
      year: '2026',
      modules: [
        { name: '冬天', status: '进行中', sessions: 1 },
        { name: '夏天', status: '已结团', sessions: 2 }
      ],
      success: 1,
      failure: 1,
      total: 3,
      d100: 3,
      normalSuccess: 1,
      normalFailure: 0,
      person: '小雪 [号码已隐藏] · 10521 条',
      peak: '2026-02 · 2 场'
    })
    expect(reportContent(report).title).toBe('跑团报告 · 2026 年')
    expect(reportContent({ ...report, personal: true }).title).toBe('我的跑团报告 · 2026 年')
    expect(reportScope(modules, records, ['B']).entries).toHaveLength(2)
    expect(reportScope(modules, records, ['C']).entries).toHaveLength(0)
  })
  it('禁止闭合标点居首、开引号悬于行末，保留 Unicode 和空白', () => {
    const input = '调查员走进，林间。听“附近，有人，穿过树荫……”。'
    const lines = wrapText(
      { measureText: (s) => ({ width: Array.from(s).length * 10 }) as TextMetrics },
      input,
      60
    )
    expect(lines.join('')).toBe(input)
    expect(lines.some((s) => /^[，。！？…”]|“$/.test(s))).toBe(false)
  })
  it('栏目标点与内容同字号，长栏目和无在同一行，每段缩进恰好两格', () => {
    const card = createEmptyCharacter({ edition: 7, name: '测试', moduleIds: [] })
    card.items = ['水壶', '雨伞', '笔记本']
    card.background = { phobia: '无' }
    card.story = '　　第一段。\n第二段。'
    const painted: { s: string; x: number; y: number; face: string }[] = []
    const ctx = new Proxy(
      {
        font: '',
        measureText: (s: string) => ({ width: Array.from(s).length * 33 }),
        fillText(s: string, x: number, y: number) {
          painted.push({ s, x, y, face: ctx.font })
        },
        createLinearGradient: () => ({ addColorStop() {} })
      },
      {
        get(target, k) {
          return Reflect.get(target, k) ?? (() => {})
        }
      }
    ) as unknown as CanvasRenderingContext2D
    planImage(ctx, cardContent(card, [])).ops.forEach((op) => op.draw(ctx))
    const find = (label: string) => painted.find((x) => x.s === label)!
    const title = find('恐惧症 / 狂躁症：'),
      body = find('无')
    expect(title.face).toMatch(/^700 33px/)
    expect(body.face).toMatch(/^400 33px/)
    expect(title.y).toEqual(body.y)
    expect(body.x).toBeGreaterThan(title.x)
    expect(find('水壶、雨伞、笔记本')).toBeTruthy()
    expect(find('　　第一段。')).toBeTruthy()
    expect(find('　　第二段。')).toBeTruthy()
  })
})
