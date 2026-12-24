import type { CharacterData, ModuleRecord } from './types'
import { calculateDerived, skillFinal } from './coc-rules'
import { drawReportDivider } from './report-divider'
import { drawStarHeader } from './star-header'

type Pair = [string, string]
type Section =
  | { label: string; kind: 'grid'; columns: number; values: Pair[] }
  | { label: string; kind: 'lines'; values: Pair[] }

export interface ExcerptLine {
  name?: string
  text: string
}

export interface ImageContent {
  excerpt?: readonly ExcerptLine[]
  investigator?: true
  report?: ReportImage
  title: string
  kicker: string
  sections: Section[]
}

export interface ReportImage {
  year: string
  modules: {
    name: string
    status: '已结团' | '进行中'
    sessions: number
    characters?: string[]
    words?: number
  }[]
  personal?: boolean
  words?: number
  total: number
  d100?: number
  normalSuccess?: number
  normalFailure?: number
  /** Critical successes and fumbles, independent of the bot's own threshold. */
  success: number
  failure: number
  peak: string
  person: string
}

export function hasStarHeader(content: ImageContent): boolean {
  return content.investigator === true || !!content.report || !!content.excerpt
}

function graded(report: ReportImage) {
  return (report.normalSuccess ?? 0) + (report.normalFailure ?? 0) + report.success + report.failure
}

export function reportGrades(report: ReportImage) {
  const total = graded(report)
  return [
    { label: '成功', count: report.normalSuccess ?? 0 },
    { label: '失败', count: report.normalFailure ?? 0 },
    { label: '大成功', count: report.success },
    { label: '大失败', count: report.failure }
  ].map(({ label, count }) => ({
    label,
    count,
    percent: total ? ((100 * count) / total).toFixed(1) + '%' : '—'
  }))
}

export function reportSummary(report: ReportImage) {
  const sessions = report.modules.reduce((count, row) => count + row.sessions, 0)
  const dice = (report.d100 ?? report.total) === report.total ? ' 次 D100 明骰' : ' 次明骰'
  return (report.personal ? '个人' : '全桌') + '共 ' + sessions + ' 场 · ' + report.total + dice
}

// Keep the sortable year-month key in the report data; only format it for display.
export function reportPeakLabel(value: string) {
  return value.replace(/^(\d{4})-0?([1-9]|1[0-2])(?=\s|$)/, '$1年$2月')
}

export const wordCountTitle = '场内发言统计'
const wordNumber = new Intl.NumberFormat('zh-CN')

export function wordCountLabel(words?: number) {
  return words === undefined ? '—' : wordNumber.format(words) + ' 字'
}

export function reportDetail(report: ReportImage) {
  const d100 = report.d100 ?? report.total
  const total = graded(report)
  const prefix = d100 === report.total ? '' : 'D100 明骰 ' + d100 + ' 次，'
  return prefix + (total ? '占比按 ' + total + ' 次可判定结果计算' : '暂无可判定结果，暂不计算占比')
}

export function reportHeading(report: ReportImage) {
  return {
    name: report.personal ? '我的跑团报告' : '跑团报告',
    period: report.year ? report.year + ' 年' : '历年合计'
  }
}

export function reportContent(report: ReportImage): ImageContent {
  const { name, period } = reportHeading(report)
  return { title: name + ' · ' + period, kicker: 'COC 跑团记录簿', sections: [], report }
}

const attributes: Record<keyof CharacterData['attrs'], string> = {
  STR: '力量',
  CON: '体质',
  SIZ: '体型',
  DEX: '敏捷',
  APP: '外貌',
  INT: '智力',
  POW: '意志',
  EDU: '教育'
}
const labels: Record<string, string> = {
  description: '个人描述',
  belief: '思想与信念',
  importantPerson: '重要之人',
  significantPlace: '意义非凡之地',
  treasure: '宝贵之物',
  trait: '特质',
  secret: '难言之隐',
  wound: '伤口和疤痕',
  phobia: '恐惧症 / 狂躁症',
  name: '名称',
  hit: '命中',
  damage: '伤害',
  range: '射程',
  times: '次数',
  ammo: '装弹',
  durability: '耐久'
}
const fieldName = (key: string) => (Object.prototype.hasOwnProperty.call(labels, key) ? labels[key]! : key)

/** Include current card values, not internal ids, edit snapshots or hidden skills. */
export function cardContent(card: CharacterData, modules: ModuleRecord[]): ImageContent {
  const { basic, derived, attrs, edition } = card
  const linked = new Set([...card.moduleIds, card.moduleId])
  const limits = calculateDerived(edition, attrs, derived.luck7)
  const sections: Section[] = []
  const lines = (label: string, rows: Pair[]) => {
    const values = rows.filter(([, value]) => value.trim())
    if (values.length) sections.push({ label, kind: 'lines', values })
  }
  sections.push({
    kind: 'grid',
    label: '',
    columns: 4,
    values: [
      ['生命 HP', String(derived.hpCurrent)],
      ['魔法 MP', String(derived.mpCurrent)],
      ['理智 SAN', String(derived.sanCurrent)],
      ['幸运 LUCK', String(edition === 6 ? (derived.luck6 ?? limits.luck) : (derived.luck7 ?? '—'))]
    ]
  })
  lines('基本资料', [
    ['职业', basic.occupation],
    ['年龄', basic.age],
    ['性别', basic.gender],
    ['居住地', basic.residence],
    ['出生地', basic.birthplace],
    [
      '关联模组',
      modules
        .filter((m) => linked.has(m.id))
        .map((m) => m.name)
        .join('、')
    ]
  ])
  sections.push({
    kind: 'grid',
    label: '调查员属性',
    columns: 4,
    values: (Object.keys(attributes) as (keyof typeof attributes)[]).map((key) => [
      attributes[key] + ' ' + key,
      String(attrs[key])
    ])
  })
  lines('', [
    ['伤害加值', derived.db],
    ['职业点公式', card.occupationFormula],
    ['职业点调整', card.occupationPointOverride == null ? '' : String(card.occupationPointOverride)]
  ])
  const skills = card.skills.filter((s) => !s.hidden)
  if (skills.length)
    sections.push({
      kind: 'grid',
      label: '技能',
      columns: 3,
      values: skills.map((s) => [s.name || '未命名技能', String(skillFinal(s))])
    })
  lines(
    '武器',
    card.weapons.map((w, i) => [
      String(w.name || '武器 ' + (i + 1)),
      Object.entries(w)
        .filter(([key, value]) => key !== 'name' && String(value ?? '').trim())
        .map(([key, value]) => fieldName(key) + ' ' + value)
        .join('    ') || '—'
    ])
  )
  lines(
    '财产与装备',
    card.items.map((item) => ['', item])
  )
  lines(
    '背景详情',
    Object.entries(card.background).map(([key, value]) => [fieldName(key), value])
  )
  lines('调查员经历', [['', card.story]])
  return {
    investigator: true,
    title: basic.name || '未命名调查员',
    kicker: '调查员档案    /    COC 第' + (edition === 7 ? '七' : '六') + '版',
    sections
  }
}

function isPlainText(lines: string[] | ExcerptLine[]): lines is string[] {
  return !lines.length || typeof lines[0] === 'string'
}

export function textContent(title: string, lines: string[] | ExcerptLine[]): ImageContent {
  if (!isPlainText(lines)) {
    return { title, kicker: 'COC 跑团记录簿', sections: [], excerpt: lines }
  }
  return {
    title,
    kicker: 'COC 跑团记录簿',
    sections: [{ kind: 'lines', label: '', values: lines.map((line) => ['', line]) }]
  }
}

export const imageWidth = 1080
const margin = 60,
  usable = imageWidth - 2 * margin
const ink = '#24223d',
  purple = '#6541d7',
  muted = '#655d80',
  gold = '#f1c887'
const font = (size: number, weight = 400) =>
  weight + ' ' + size + 'px "PingFang SC", "Microsoft YaHei", sans-serif'
type Context = CanvasRenderingContext2D

// 先留出状态和场数的位置，再找出能让整张个人报告的每一行都放得下的最大字号。
function fitReportNames(ctx: Context, modules: ReportImage['modules'], width: number) {
  const labels = modules.map((row) => ({
    title: row.name.replace(/[\r\n]+/g, ' '),
    roles: row.characters?.length ? '· ' + row.characters.join('、').replace(/[\r\n]+/g, ' ') : ''
  }))
  const measure = (size: number) => {
    const titleFace = font(size, 700)
    const roleFace = font(size, 500)
    ctx.font = titleFace
    const titles = labels.map((label) => ctx.measureText(label.title).width)
    ctx.font = roleFace
    let scale = 1
    const rows = labels.map(({ title, roles }, index) => {
      const titleWidth = titles[index]!
      const roleWidth = roles ? ctx.measureText(roles).width : 0
      const gap = roles ? 12 : 0
      const total = titleWidth + roleWidth
      // 极长名单在最小字号下仍溢出时，整列按相同比例收窄，保留完整姓名。
      if (total > width - gap) scale = Math.min(scale, (width - gap) / total)
      return { title, roles, titleWidth, roleWidth, gap }
    })
    return { size, titleFace, roleFace, rows, scale }
  }
  let low = 1
  let high = 37
  const regular = measure(high)
  if (regular.scale === 1) return regular
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (measure(mid).scale === 1) low = mid
    else high = mid - 1
  }
  return measure(low)
}
type Paint = (ctx: Context) => void
type Op = { y: number; end: number; draw: Paint }

/** Measure whole runs so kerning is respected. Never split surrogate pairs or trim blank lines. */
export function wrapText(ctx: Pick<Context, 'measureText'>, value: string, width: number): string[] {
  const lines: string[] = []
  for (const line of value.split(/\r\n?|\n/)) {
    if (!line) {
      lines.push('')
      continue
    }
    const glyphs =
      typeof Intl.Segmenter === 'function'
        ? Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(line), (g) => g.segment)
        : Array.from(line)
    for (let offset = 0; offset < glyphs.length; ) {
      let low = 1,
        high = 2
      const fits = (length: number) =>
        ctx.measureText(glyphs.slice(offset, offset + length).join('')).width <= width
      while (offset + high <= glyphs.length && fits(high)) {
        low = high
        high *= 2
      }
      high = Math.min(high, glyphs.length - offset + 1)
      while (low + 1 < high) {
        const mid = (low + high) >> 1
        if (fits(mid)) low = mid
        else high = mid
      }
      // 避免后标点出现在行首、前引号出现在行尾，以及拆分成对的省略号和破折号。
      const fit = low
      for (; low > 0 && offset + low < glyphs.length; low--) {
        const left = glyphs[offset + low - 1]!,
          right = glyphs[offset + low]!
        if (
          !/[“‘「『（《【〈〔［(]/u.test(left) &&
          !/[，。；：、！？…）》」』】〉〕］”’％,.:;!?)]/u.test(right) &&
          !(left === '—' && right === '—')
        )
          break
      }
      if (low === 0) low = fit
      lines.push(glyphs.slice(offset, offset + low).join(''))
      offset += low
    }
  }
  return lines
}

function rounded(ctx: Context, x: number, y: number, w: number, h: number, fill: string) {
  const r = 16
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
}

/** Layout is independent of display font size and is measured before allocating any bitmap. */
export function planImage(ctx: Context, content: ImageContent) {
  const ops: Op[] = []
  let y = 0
  const paint = (top: number, h: number, draw: Paint) => ops.push({ y: top, end: top + h, draw })
  const text = (
    x: number,
    top: number,
    value: string,
    color: string,
    face: string,
    line: number,
    maxWidth?: number
  ) => {
    paint(top - 10, line + 20, (c) => {
      c.textBaseline = 'middle'
      c.font = face
      c.fillStyle = color
      if (maxWidth === undefined) c.fillText(value, x, top + line / 2)
      else c.fillText(value, x, top + line / 2, maxWidth)
    })
  }
  const wrap = (value: string, width: number, face: string) => {
    ctx.font = face
    return wrapText(ctx, value, width)
  }
  const names = wrap(content.title, usable, font(62, 700))
  const heroHeight = 240 + (names.length - 1) * 84
  const starHeader = hasStarHeader(content)
  const titleRight = names.reduce((right, s) => Math.max(right, margin + ctx.measureText(s).width), margin)
  paint(0, heroHeight, (c) => {
    if (starHeader) return drawStarHeader(c, heroHeight, titleRight)
    const gradient = c.createLinearGradient(0, 0, imageWidth, heroHeight)
    gradient.addColorStop(0, '#261953')
    gradient.addColorStop(1, '#6945da')
    c.fillStyle = gradient
    c.fillRect(0, 0, imageWidth, heroHeight)
  })
  text(margin, 42, content.kicker, starHeader ? '#ffdb88' : gold, font(28, 600), 44)
  names.forEach((s, i) => text(margin, 100 + i * 84, s, '#ffffff', font(62, 700), 84))
  y = heroHeight + 36
  if (content.excerpt) {
    // Keep names separate from multiline speech, including when names are hidden.
    const nameFace = font(33, 600)
    const bodyFace = font(33)
    for (const { name, text: speech } of content.excerpt) {
      if (name) {
        for (const line of wrap(name, usable, nameFace)) {
          text(margin, y, line, purple, nameFace, 52)
          y += 52
        }
        y += 4
      }
      for (const line of wrap(speech, usable, bodyFace)) {
        text(margin, y, line, ink, bodyFace, 54)
        y += 54
      }
      y += 28
    }
    y += 8
  }
  for (const group of content.sections) {
    if (group.label) {
      const top = y
      paint(top, 54, (c) => {
        c.fillStyle = purple
        c.fillRect(margin, top + 8, 7, 38)
      })
      text(margin + 24, y, group.label, purple, font(36, 700), 54)
      y += 78
    }
    if (group.kind === 'grid') {
      const gap = 14
      const w = Math.floor((usable - (group.columns - 1) * gap) / group.columns)
      const attr = group.columns === 4
      const labelFont = font(attr ? 26 : 30, 500),
        numberFont = font(attr ? 45 : 34, 700)
      for (let i = 0; i < group.values.length; i += group.columns) {
        const row = group.values.slice(i, i + group.columns).map(([name, value]) => {
          const scalars = wrap(value, w - 40, numberFont)
          ctx.font = numberFont
          const numberWidth = ctx.measureText(value).width
          const stacked = attr || numberWidth > w - 120
          return {
            name: wrap(name, stacked ? w - 40 : w - 55 - numberWidth, labelFont),
            scalars,
            numberWidth,
            stacked
          }
        })
        const h =
          32 +
          Math.max(
            ...row.map((cell) => cell.name.length * 44 + (cell.stacked ? cell.scalars.length * 58 : 0))
          )
        const top = y
        row.forEach(({ name, scalars, numberWidth, stacked }, index) => {
          const x = margin + index * (w + gap)
          paint(top, h, (c) => rounded(c, x, top, w, h, attr ? '#efeaff' : '#f6f5fa'))
          name.forEach((s, n) => text(x + 20, top + 16 + n * 44, s, attr ? muted : ink, labelFont, 44))
          scalars.forEach((s, n) =>
            text(
              stacked ? x + 20 : x + w - 20 - numberWidth,
              stacked ? top + 16 + name.length * 44 + n * 58 : top + 16,
              s,
              attr ? ink : purple,
              numberFont,
              stacked ? 58 : 44
            )
          )
        })
        y += h + gap
      }
    } else if (group.label === '基本资料') {
      const values = new Map(group.values)
      const labelFace = font(32, 600)
      const valueFace = font(33)
      ctx.font = labelFace
      const indent = Math.max(160, Math.ceil(ctx.measureText('关联模组').width) + 20)
      for (const row of [['职业', '年龄'], ['性别', '居住地'], ['出生地'], ['关联模组']]) {
        const fields = row.filter((key) => values.has(key))
        if (!fields.length) continue
        const gap = 34
        const width = fields.length === 1 ? usable : (usable - gap) / 2
        let height = 0
        fields.forEach((key, index) => {
          const x = margin + index * (width + gap)
          const lines = wrap(values.get(key)!, width - indent, valueFace)
          text(x, y, key, muted, labelFace, 52)
          lines.forEach((s, n) => text(x + indent, y + n * 52, s, ink, valueFace, 52))
          height = Math.max(height, lines.length * 52)
        })
        y += height + 14
      }
    } else if (group.label === '财产与装备') {
      const items = group.values
        .flatMap(([, v]) => v.split(/\r\n?|\n/))
        .map((s) => s.trim())
        .filter(Boolean)
      const list = items
        .map((s, i) => (i === items.length - 1 || /[，。、；！？,;!?]$/u.test(s) ? s : s + '、'))
        .join('')
      for (const line of wrap(list, usable, font(33))) {
        text(margin, y, line, ink, font(33), 52)
        y += 52
      }
      y += 14
    } else if (group.label === '背景详情') {
      const labelFace = font(33, 700)
      for (const [label, value] of group.values) {
        const title = label.replace(/[：:]\s*$/, '') + '：'
        const chunks = wrap(title, usable, labelFace)
        let indent = ctx.measureText(chunks[chunks.length - 1]!).width
        for (const chunk of chunks) {
          text(margin, y, chunk, muted, labelFace, 52)
          y += 52
        }
        if (indent <= usable * 0.55) y -= 52
        else indent = 0
        for (const line of wrap(value, usable - indent, font(33))) {
          text(margin + indent, y, line, ink, font(33), 52)
          y += 52
        }
        y += 12
      }
    } else if (group.label === '调查员经历') {
      for (const [, story] of group.values) {
        const prose = story
          .split(/\r\n?|\n/)
          .map((p) => (p.trim() ? '　　' + p.trimStart() : ''))
          .join('\n')
        for (const line of wrap(prose, usable, font(33))) {
          text(margin, y, line, ink, font(33), 54)
          y += 54
        }
      }
      y += 14
    } else {
      for (const [label, value] of group.values) {
        const labels = label ? wrap(label, usable, font(29, 600)) : []
        const side = labels.length === 1 && ctx.measureText(label).width <= 184
        labels.forEach((s, n) => text(margin, y + n * 48, s, muted, font(29, 600), 48))
        if (!side) y += labels.length * 48
        const indent = side ? 210 : 0
        for (const line of wrap(value, usable - indent, font(33))) {
          text(margin + indent, y, line, ink, font(33), 52)
          y += 52
        }
        y += 14
      }
    }
    y += 26
  }
  if (content.report) {
    const report = content.report
    const right = imageWidth - margin
    const rule = () => {
      const top = y
      paint(top, 2, (c) => {
        c.fillStyle = '#e3deed'
        c.fillRect(margin, top, usable, 2)
      })
    }
    const alignEnd = (x: number, top: number, s: string, color: string, face: string, line: number) => {
      ctx.font = face
      text(x - ctx.measureText(s).width, top, s, color, face, line)
    }
    const headingFace = font(37, 700)
    const gradeFace = font(35, 700)
    ctx.font = font(37, 600)
    const countWidth = report.modules.reduce(
      (width, row) => Math.max(width, ctx.measureText(row.sessions + ' 场').width),
      124
    )
    const badge = right - countWidth - 174
    const space = badge - margin - 24
    const personal = report.personal ? fitReportNames(ctx, report.modules, space) : undefined
    const countFace = font(personal?.size ?? 37, 600)
    // Both sections reuse the same fitted type and role placement for each module.
    const moduleName = (index: number, top: number, width: number) => {
      if (!personal) {
        const lines = wrap(report.modules[index]!.name, width, font(37, 700))
        lines.forEach((line, i) => text(margin, top + i * 54, line, ink, font(37, 700), 54))
        return lines.length * 54
      }
      const { title, roles, titleWidth, roleWidth, gap } = personal.rows[index]!
      const { titleFace, roleFace, scale } = personal
      text(margin, top, title, ink, titleFace, 54, scale < 1 ? titleWidth * scale : undefined)
      if (roles) {
        text(
          margin + titleWidth * scale + gap,
          top,
          roles,
          purple,
          roleFace,
          54,
          scale < 1 ? roleWidth * scale : undefined
        )
      }
      return 54
    }
    for (const [index, row] of report.modules.entries()) {
      const h = moduleName(index, y + 11, space) + 22
      const center = y + (h - 50) / 2
      const done = row.status === '已结团'
      paint(center, 50, (c) => rounded(c, badge, center, 144, 50, done ? '#e2f6ec' : '#fff2d8'))
      ctx.font = font(28, 600)
      text(
        badge + (144 - ctx.measureText(row.status).width) / 2,
        center,
        row.status,
        done ? '#147354' : '#8c5108',
        font(28, 600),
        50
      )
      alignEnd(right, center, row.sessions + ' 场', muted, countFace, 50)
      y += h
    }
    y += 22
    rule()
    text(margin, y + 18, '本桌规则', purple, font(30, 700), 52)
    text(margin + 156, y + 18, '1–5 大成功  ·  96–100 大失败', muted, font(30), 52)
    y += 88
    rule()
    y += 34
    for (const line of wrap(reportSummary(report), usable, headingFace)) {
      text(margin, y, line, ink, headingFace, 54)
      y += 54
    }
    y += 4
    for (const line of wrap(reportDetail(report), usable, font(28))) {
      text(margin, y, line, muted, font(28), 44)
      y += 44
    }
    y += 26
    const gap = 16
    const w = (usable - gap) / 2
    const colors = [
      ['#6142a9', '#efe8ff'],
      ['#405e79', '#e2ecf6'],
      ['#106e58', '#e2f6ec'],
      ['#ae3652', '#ffebf0']
    ] as const
    const grades = reportGrades(report)
    const percentFace = font(35, 500)
    ctx.font = gradeFace
    const maxCount = w - 74 - ctx.measureText('大成功').width
    const stacked = grades.some((g) => ctx.measureText(g.count + ' 次').width > maxCount)
    const values = grades.map((g) => wrap(g.count + ' 次', w - 52, gradeFace))
    const tileHeight = (stacked ? 52 : 0) + Math.max(...values.map((v) => v.length)) * 58 + 70
    grades.forEach(({ label, percent }, i) => {
      const x = margin + (w + gap) * (i % 2)
      const top = y + (tileHeight + gap) * Math.floor(i / 2)
      const [color, fill] = colors[i]!
      paint(top, tileHeight, (c) => rounded(c, x, top, w, tileHeight, fill))
      text(x + 26, top + 12, label, color, gradeFace, 58)
      values[i]!.forEach((line, j) =>
        alignEnd(x + w - 26, top + (stacked ? 64 : 12) + j * 58, line, color, gradeFace, 58)
      )
      alignEnd(x + w - 26, top + tileHeight - 58, percent, color, percentFace, 42)
    })
    const gridTop = y
    const gridHeight = 2 * tileHeight + gap
    paint(gridTop, gridHeight, (c) => {
      c.save()
      c.translate(margin, gridTop)
      drawReportDivider(c, usable, gridHeight, 1)
      c.restore()
    })
    y += gridHeight + 36
    if (report.words !== undefined) {
      text(margin, y, wordCountTitle, purple, headingFace, 54)
      y += 64
      for (const [index, row] of report.modules.entries()) {
        const value = wordCountLabel(row.words)
        ctx.font = countFace
        const available = usable - ctx.measureText(value).width - 24
        // Move exceptionally long counts down instead of squeezing names on both lists.
        const fitted = personal?.rows[index]
        ctx.font = headingFace
        const nameWidth =
          fitted && personal
            ? (fitted.titleWidth + fitted.roleWidth) * personal.scale + fitted.gap
            : Math.min(space, ctx.measureText(row.name).width)
        const below = available < nameWidth
        const height = moduleName(index, y, below ? usable : available)
        alignEnd(right, y + (below ? height : (height - 54) / 2), value, muted, countFace, 54)
        y += height + (below ? 54 : 0) + 10
      }
      y += 8
      rule()
      y += 14
      const totalLabel = report.personal ? '个人合计' : '全桌合计'
      text(margin, y, totalLabel, ink, gradeFace, 54)
      const total = wordCountLabel(report.words)
      ctx.font = gradeFace
      if (ctx.measureText(total).width + ctx.measureText(totalLabel).width + 24 > usable) y += 54
      alignEnd(right, y, total, purple, gradeFace, 54)
      y += 80
    }
    for (const [label, detail] of [
      ['最活跃月份', reportPeakLabel(report.peak)],
      ['发言最多的人员', report.personal ? '' : report.person]
    ] as Pair[]) {
      if (!detail) continue
      text(margin, y, label, ink, gradeFace, 52)
      for (const s of wrap(detail, usable - 270, gradeFace)) {
        alignEnd(right, y, s, purple, gradeFace, 52)
        y += 52
      }
      y += 16
    }
    y += 30
  }
  const bottom = y + 52
  paint(y, 110, (c) => {
    c.fillStyle = '#e3deed'
    c.fillRect(margin, bottom - 48, usable, 2)
    c.fillStyle = '#fff'
    c.fillRect(imageWidth / 2 - 34, bottom - 50, 68, 10)
    c.save()
    c.translate(imageWidth / 2, bottom - 47)
    c.rotate(Math.PI / 4)
    c.fillStyle = '#ce9f52'
    c.fillRect(-9, -9, 18, 18)
    c.restore()
  })
  text(margin, bottom - 12, 'COC 跑团记录簿', muted, font(25, 600), 42)
  text(imageWidth - 276, bottom - 12, 'COC  /  LOGBOOK', muted, font(23, 600), 42)
  return { height: bottom + 70, ops }
}
