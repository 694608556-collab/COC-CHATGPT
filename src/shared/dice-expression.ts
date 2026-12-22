/** Read printed results only. Never execute user input, evaluate dice math or reroll. */
export interface Outcome {
  start: number
  end: number
  expression: string
  d100: boolean
  raw: string
  target?: string
  implicit?: boolean
  // Optional presentation only. Scoring always consumes the outer raw value.
  steps?: string
  candidates?: string
}

const bonus =
  /(?:奖[励勵]|獎勵|惩罚|懲罰)(?:骰|投|点|點|[：:])|加骰|减骰|候选|候選|(?:bonus|penalty)\s*di(?:e|ce)/i
const finalToken =
  /(?:最[终終后後](?:取[值用]?)?|[实實][际際]|[选選]取|采用|採用|取[较較最]?[小大]|final)(?:[ \t]*(?:[结結]果|出目|点数|點數|值|骰[点點]|roll|result))?/i
const finalLabel = new RegExp(finalToken.source + String.raw`(?:\s*[:=→⇒为是為])?\s*$`, 'i')
// Delimiters around rolls can be punctuation or the closing bracket of a nickname.
// Separate sticky tokens avoid trying the same long expression from every operand.
const head =
  /(?:^|[^a-z0-9_.+*/×=^-])(\d{0,9}d(?:\d{1,9}|%|(?=[ \t]*[=:→⇒+*×-]))(?:k[hl]?\d{1,3})?|[bp]\d{1,3})(?![\dDd])/gi
const modifier = /[ \t]*[+*×x÷/^−-][ \t]*(?:\d{0,9}d(?:\d{1,9}|(?=[ \t]*[=:→⇒+*×-]))|\d{1,12})/iy
const delimiter = /[ \t]*(?:=>|=|:|→|⇒|为|為|是)[ \t]*/y
const percentile = /1?d100[ \t]*=[ \t]*/iy
const numericLabel = /(?:[检檢判鉴鑒]定|[检檢][验驗])(?:[结結]果)?|出目|掷骰结果|投掷结果/
const labeled = new RegExp(
  '(' +
    finalToken.source +
    '|' +
    numericLabel.source +
    ')' +
    String.raw`(?:[ \t]*[为是為])?(?:[ \t]*[:=→⇒])?[ \t]*(?=\d{1,9}(?![\dDd]))`,
  'gi'
)
const fraction = /(?:^|[^\d./=:+×*-])(\d{1,3})[ \t]*\/[ \t]*(\d{1,3})(?![\d./:]|[ \t]*\/)/g
const candidates = /^[ \t]*[、,，][ \t]*\d+(?![\ddD])/
const integer = /[+-]?\d+/y
// A styled single value can be the result. Never turn a list of candidates or
// the inside of a calculation into a roll. Keep offsets in the original line.
const decorated = /([（(【[])[ \t]*([+-]?\d+)[ \t]*([）)】\]])/y
const pairs: Record<string, string> = { '(': ')', '（': '）', '[': ']', '【': '】' }
const operator = /[ \t]*(=>|->|[=⇒→+*×x÷/^−-])[ \t]*/iy
const threshold = /[ \t]*\/[ \t]*(\d+)(?!\d|\.\d)/y

// Blanking preserves original UTF-16 offsets. An expansion such as [3d6=2+4+4]
// is part of the outer expression, not another rolled result.
function maskSteps(source: string) {
  const clean = source
    // Optional source annotations in percentile replies (including [1d100=...])
    // are not extra rolls. A missing closing bracket must not expose an inner die.
    .replace(/=\(\[[^\]\n]*\]\)/g, (part) => ' '.repeat(part.length))
    // b/p shorthand may contain full candidate dice and a nested choice list in braces.
    // Read a final value only if the outer expression has its own equals sign.
    .replace(
      /\b([bp]\d{0,3})[ \t]*=[ \t]*\{[^{}\r\n]*\}(?:[ \t]*\(\s*\d+\s*\))?([ \t]*=)?/gi,
      (part: string, roll: string, resolved: string | undefined) => {
        const head = resolved ? (roll.length === 1 ? roll + '0' : roll) + '=' : ''
        return head.padEnd(part.length)
      }
    )
  if (/\b[bp]\d{0,3}\s*=\s*\{|=\(\[|[\d=]\s*\[[^[\]]*$/i.test(clean)) return ''
  return clean.replace(
    /\[[^[\]\r\n]*\]|【[^【】\r\n]*】|\([^()\r\n]*\)|（[^（）\r\n]*）/g,
    (part: string, offset: number) => {
      const left = source
        .slice(Math.max(0, offset - 8), offset)
        .trimEnd()
        .slice(-1)
      if (!/[=\d]/.test(left)) return part
      if (!bonus.test(part) && !/(?:d\d+\s*=|^[[（(【]\s*\d+\s*[-+*×,，])/i.test(part)) return part
      return ' '.repeat(part.length)
    }
  )
}

// When a die omits the number of sides, accept only a complete ordered
// expansion with matching counts and known sides. Never choose a default die.
const expansion = /[ \t:=→⇒为是為0-9+*×x÷/^−-]*[[【][ \t]*(\d{0,9})d(\d{1,9})[ \t]*=[ \t]*[\d+×*/ -]+[\]】]/iy
function restoreFaces(formula: string, source: string, start: number) {
  let mismatch = false
  expansion.lastIndex = start
  const restored = formula.replace(/(\d*)D(\d*)/g, (_full, count: string, sides: string) => {
    if (mismatch) return ''
    const detail = expansion.exec(source)
    if (
      !detail ||
      Number(detail[1] || 1) !== Number(count || 1) ||
      !Number(detail[2]) ||
      (sides && detail[2] !== sides)
    ) {
      mismatch = true
      return ''
    }
    return count + 'D' + detail[2]
  })
  return mismatch ? '' : restored
}

// d=84[D100]=84 prints the same value twice. Read the outer value once,
// but only recover the missing faces from a matching die and repeated subtotal.
const annotatedDie = /(\d{1,18})[ \t]*([[【])[ \t]*(\d{0,9})d(\d{1,9})[ \t]*([\]】])[ \t]*=[ \t]*/iy
function annotatedValue(body: string, start: number, position: number, formula: string) {
  if (!/^\d*D$/.test(formula)) return
  annotatedDie.lastIndex = position
  const tag = annotatedDie.exec(body)
  if (!tag || pairs[tag[2]!] !== tag[5]) return
  if (Number(tag[3] || 1) !== Number(formula.slice(0, -1) || 1)) return
  const final = annotatedDie.lastIndex
  const hit = readValue(body, start, final, formula + tag[4], false)
  if (!hit || Number(tag[1]) !== Number(hit.raw)) return
  // A repeated subtotal cannot be followed by another arithmetic adjustment.
  if (hit.d100 || hit.end === final + hit.raw.length) return hit
}

function readValue(
  body: string,
  start: number,
  position: number,
  formula: string,
  choice: boolean
): Outcome | undefined {
  const shorthand = /^[BP]\d+$/.test(formula)
  const d100 = shorthand || /^1?D(?:100|%)$/.test(formula)
  const expression = d100 ? 'D100' : formula
  let cursor = position
  // "P1=1D100=10[惩罚骰:8]=80/55" and "2d10=[3+7]=10".
  if (shorthand) {
    percentile.lastIndex = cursor
    if (percentile.test(body)) cursor = percentile.lastIndex
  }
  if (body[cursor] === '=') {
    cursor++
    while (body[cursor] === ' ' || body[cursor] === '\t') cursor++
  }
  let needsFinal = false
  for (;;) {
    let raw: string
    if (pairs[body[cursor]!]) {
      decorated.lastIndex = cursor
      const wrapped = decorated.exec(body)
      if (!wrapped || pairs[wrapped[1]!] !== wrapped[3]) return
      raw = wrapped[2]!
      cursor = decorated.lastIndex
    } else {
      integer.lastIndex = cursor
      const number = integer.exec(body)
      if (!number) return
      raw = number[0]
      cursor = integer.lastIndex
    }
    if (/[.dD]/.test(body[cursor] ?? '') && /\d/.test(body[cursor + 1] ?? '')) return
    operator.lastIndex = cursor
    const sign = operator.exec(body)?.[1]
    const arrow = sign === '=>' || sign === '->' || sign === '→' || sign === '⇒'
    if (sign && (!arrow || /\d/.test(body[operator.lastIndex] ?? '')) && !(d100 && sign === '/')) {
      // "D100=1+5=6" isn't an unmodified percentile. Discard ambiguous chains.
      if (d100 && (!(choice || shorthand) || !(sign === '=' || arrow))) return
      needsFinal = sign !== '=' && !arrow
      cursor = operator.lastIndex
      continue
    }
    if (needsFinal) return
    const value = Number(raw)
    if (!Number.isSafeInteger(value)) return
    const simple = /^(\d*)D(\d+)$/.exec(expression)
    if (simple) {
      const dice = Number(simple[1] || 1),
        sides = Number(simple[2])
      if (!dice || !sides || value < dice || value > dice * sides) return
    }
    let target: string | undefined
    if (d100 && sign === '/') {
      threshold.lastIndex = cursor
      const goal = threshold.exec(body)
      if (goal) {
        target = goal[1]
        if (!Number.isSafeInteger(Number(target))) return
        cursor = threshold.lastIndex
      } else if (body[operator.lastIndex] !== '/') return
    }
    if (candidates.test(body.slice(cursor, cursor + 24))) return
    return { start, end: cursor, expression, d100, raw, target }
  }
}

// The scanner blanks bracketed expansions so it can identify exactly one final
// value. Read only the numeric working from those same offsets in the source.
const trailingDetail =
  /[ \t]*(?:=[ \t]*\()?(?:\[[^\]\r\n]+\]|【[^】\r\n]+】|\([^()\r\n]+\)|（[^（）\r\n]+）)\)?/y
const expandedSum = /(\d{1,16})?(?:=\()?([[(（【])(?:(\d{0,9}D\d{1,9})=)?(\d+(?:\+\d+)*)([\])）】])\)?/gi
const numericSteps = /^[+-]?\(?\d+\)?(?:[+*×x÷/^−=-]\(?[+-]?\d+\)?)+$/i

function printedSteps(source: string, start: number, hit: Outcome) {
  trailingDetail.lastIndex = hit.end
  const tail = trailingDetail.exec(source)?.[0] || ''
  const printed = (source.slice(start, hit.end) + (/\d\s*\+\s*\d/.test(tail) ? tail : '')).replace(
    /[ \t]/g,
    ''
  )
  if (printed === hit.raw) return
  const dice = hit.expression.match(/\d*D\d+/g) || []
  let index = 0
  const work = printed
    .replace(
      expandedSum,
      (
        part: string,
        subtotal: string | undefined,
        left: string,
        label: string | undefined,
        sum: string,
        right: string,
        at: number
      ) => {
        if (pairs[left] !== right) return part
        const group = dice[index++]
        if (!group || (label && label.toUpperCase() !== group)) return part
        const [count, sides] = group.split('D').map(Number)
        const values = sum.split('+')
        if ((count || 1) !== values.length || values.some((n) => !Number(n) || Number(n) > sides!))
          return part
        if (values.length === 1) return subtotal === sum ? sum : part
        if (at === 0 && part.length === printed.length && subtotal === hit.raw) return sum + '=' + hit.raw
        // Parenthesize a sum when the outer formula changes its precedence.
        const prev = printed[at - 1],
          next = printed[at + part.length]
        return (prev && !/[+=]/.test(prev)) || (next && !/[+=-]/.test(next)) ? '(' + sum + ')' : sum
      }
    )
    .replace(/=>|->|[→⇒]/g, '=')
  if (numericSteps.test(work) && work.endsWith('=' + hit.raw)) return work.slice(0, -hit.raw.length - 1)
}

// Candidate dice are shown on a separate line; never turn their values into
// extra checks, and never copy free text from inside a bot's braces.
const listedChoices =
  /(?:(奖[励勵]骰|獎勵骰|惩罚骰|懲罰骰)[ \t]*)?1?d100[ \t]*=[ \t]*(\d{1,3}(?:[ \t]*[、，,][ \t]*\d{1,3})+)[ \t,，]*(?:最[终終]|取|采用|選取|选取|final)/i
const inlineChoices =
  /^(?:[bp]\d{0,3}\s*=\s*)?(?:1?d100\s*=\s*)?\d{1,3}\s*[[【](?:[奖獎][励勵]骰|[惩懲][罚罰]骰|候[選选])[:\s\d，,、]+[\]】]/i
const bracedChoices = /^[bp]\d{0,3}\s*=\s*\{\s*1?d100\s*=\s*\d{1,3}\s+(?:bonus|punish|penalty)[:\s\d,[\]]+\}/i
function printedChoices(source: string, hit: Outcome, previousEnd: number) {
  const receipt = source.slice(hit.start, hit.end)
  const detail = inlineChoices.exec(receipt) || bracedChoices.exec(receipt)
  if (detail) return detail[0]
  const list = listedChoices.exec(source.slice(previousEnd, hit.end))
  if (list) return (list[1] || '候选') + ' ' + list[2]
}

/** Parse one line at a time so a line of candidates cannot taint another clear roll. */
function lineOutcomes(source: string, hint: string): Outcome[] {
  const body = maskSteps(source)
  const results: Outcome[] = []
  const isChoice = bonus.test(source) || /\b[bp]\d{0,3}\s*=\s*\{/i.test(source)
  const hasFinal = finalToken.test(body)
  const hasPercentile = /1?d(?:100|%)\s*[:=⇒→]/i.test(body)
  head.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = head.exec(body))) {
    const start = head.lastIndex - match[1]!.length
    const shorthand = /^[bp]/i.test(match[1]!)
    if (!shorthand) {
      modifier.lastIndex = head.lastIndex
      while (modifier.test(body)) head.lastIndex = modifier.lastIndex
    }
    delimiter.lastIndex = head.lastIndex
    if (!delimiter.test(body)) continue
    let formula = body
      .slice(start, head.lastIndex)
      .replace(/\s/g, '')
      .toUpperCase()
      .replace(/X/g, '×')
      .replace(/−/g, '-')
    const formulaEnd = head.lastIndex
    let hit: Outcome | undefined
    if (/D(?![\d%])/.test(formula)) {
      hit = annotatedValue(body, start, delimiter.lastIndex, formula)
      if (!hit) formula = restoreFaces(formula, source, formulaEnd)
      if (!formula) continue
    }
    hit ??= readValue(body, start, delimiter.lastIndex, formula, isChoice)
    if (!hit) continue
    head.lastIndex = hit.end
    if (hit.d100) {
      if (shorthand && !isChoice && !hit.target) continue
      if (!shorthand && isChoice) {
        const resolved =
          finalLabel.test(body.slice(Math.max(0, start - 60), start)) ||
          /(?:=>|→|⇒|=)\s*\d+\s*(?:\/\s*\d+)?$/.test(body.slice(delimiter.lastIndex, hit.end))
        if (!resolved) continue
      }
    }
    if (!hit.d100) {
      // Start before any masked expansion, e.g. the [3+7] in 2D10=[3+7]=10.
      delimiter.lastIndex = formulaEnd
      if (delimiter.test(source)) hit.steps = printedSteps(source, delimiter.lastIndex, hit)
    }
    results.push(hit)
  }
  // A number is not a roll without a check, explicit final choice or preceding dice command.
  if (hint || hasFinal || body.includes('/')) {
    for (const marker of body.matchAll(labeled)) {
      const start = marker.index!,
        position = start + marker[0].length
      const final = finalToken.test(marker[1]!) && (isChoice || hasPercentile)
      const check = /定|验|驗/.test(marker[1]!)
      const formula = final || check ? 'D100' : hint
      if (!formula) continue
      const hit = readValue(body, start, position, formula, false)
      if (hit && (!results.length || (check && hit.target)) && (final || hint || hit.target)) {
        // Keep a check label in the header so the skill can be separated from the actor.
        if (check && hit.target) {
          hit.start = position
          hit.implicit = true
        }
        results.push(hit)
      }
    }
  }
  // Do not infer a percentile from a date or an arithmetic breakdown. Context
  // and a printed grade are checked by the caller before using any implicit hit.
  if (!results.length && !isChoice && body.includes('/') && !/(?:\d{0,9}d(?:\d+|%))\s*[:=→⇒]/i.test(body)) {
    for (const found of body.matchAll(fraction)) {
      const raw = found[1]!,
        target = found[2]!,
        start = found.index! + found[0].indexOf(raw)
      if (Number(raw) < 1 || Number(raw) > 100 || Number(target) < 1) continue
      results.push({
        start,
        end: found.index! + found[0].length,
        raw,
        target,
        expression: 'D100',
        d100: true,
        implicit: true
      })
    }
  }
  results.sort((a, b) => a.start - b.start)
  if (isChoice || hasFinal) {
    let previous = 0
    for (const hit of results) {
      if (hit.d100) hit.candidates = printedChoices(source, hit, previous)
      previous = hit.end
    }
  }
  return results
}

export function outcomes(source: string, hint = ''): Outcome[] {
  if (!/[\n\r]/.test(source)) return lineOutcomes(source, hint)
  const hits: Outcome[] = []
  for (const line of source.matchAll(/[^\r\n]+/g)) {
    for (const hit of lineOutcomes(line[0], hint)) {
      hits.push({ ...hit, start: line.index! + hit.start, end: line.index! + hit.end })
    }
  }
  return hits
}
