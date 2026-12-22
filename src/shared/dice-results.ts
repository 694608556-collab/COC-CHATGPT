import { createPendingRolls, type RollSource } from './roll-requests'
import { outcomes, type Outcome } from './dice-expression'

/** 本桌规则只使用最终 D100 点数。保留骰子判词，不修改正文、属性或 SAN。 */
export function critical(roll: number) {
  if (!Number.isInteger(roll) || roll < 1 || roll > 100) return undefined
  return roll <= 5 ? '大成功' : roll >= 96 ? '大失败' : '普通'
}

/** Search uses the same final percentiles as the report, without excluding private rows. */
export function rollsIn(text: string) {
  if (!resultCue.test(text)) return []
  const body = cleanReceipt(text)
  return verifiedOutcomes(body, '')
    .filter((hit) => hit.d100)
    .map((hit) => Number(hit.raw))
}

// Remove only the machine-readable reference, leaving the reply itself and its punctuation intact.
const reply =
  /(?:\[|【|&#(?:91|x5b);)\s*cq\s*[:：]\s*repl(?:a)?y\s*(?:(?:[,，]|&#44;)\s*[^\]】\r\n]*?)?(?:\]|】|&#(?:93|x5d);)/gi
export function stripReply(text: string) {
  return text.replace(reply, '')
}

const narrow = (s: string) =>
  s.replace(/[０-９ＤｄＢｂＰｐ＝／：＋－＊％＜＞［］]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248))
const mention =
  /(?:\[|【|&#(?:91|x5b);)\s*cq\s*[:：]\s*at\s*(?:(?:[,，]|&#44;)[^\]】\r\n]*?)?(?:\]|】|&#(?:93|x5d);)/gi
const secretCommand = /^(?:[.。．/!！]\s*)?(?:rh|rah|rch|rha|rhc)(?=$|[^a-z]|d\d)/i
const rollCommand = /^[.。．/!！]\s*(?:r(?:a|c|d|b|p)?|sc|san|st)(?=$|[^a-z])/i
const secretMessage =
  /(?:暗(?:骰|投|掷|擲|检定|檢定)|暗中(?:投|掷|擲|进行|進行)|隐藏骰|隱藏骰|悄悄(?:投|掷)|\brh\b.{0,8}(?:结果|出目))/i
const groupInfo = /(?:来自|來自)\s*(?:群组?|群聊|群組)|(?:群号|群號|群名|群名称|群聊|群組)\s*[:\s(（【[]/u
// A platform group ID in a delivered result identifies the source of a private roll,
// even when the template drops the word "暗骰" or separates the header from the roll.
const providerGroup = /\b[a-z][a-z0-9_]{0,30}[-_]group\s*:\s*\d/i
const resultCue =
  /(?:[dＤ][ \t]*[\d０-９%％]|(?:^|[^a-z])[bpＢＰ]\d{0,3}\s*[=:]|[结結]果|出目|最[终終]|[检檢判鉴鑒]定|[检檢][验驗]|[\d０-９][ \t]*[／/][ \t]*[\d０-９])/i

// A source flag may be absent in imported or edited records. Hiding commands
// alone must not parse or project the rest of the conversation as roll replies.
export function isUnmarkedRollCommand(source: string) {
  if (!/[.。．/!！]\s*[rs]/i.test(source)) return false
  const text = cleanReceipt(source)
  return (
    /^[.。．/!！]/.test(text) &&
    (rollCommand.test(text) || secretCommand.test(text)) &&
    !providerGroup.test(text) &&
    !groupInfo.test(text)
  )
}

function commandHint(command: string) {
  if (/^[.。．/!！]\s*(?:ra|rc|sc|san)/i.test(command)) return 'D100'
  return (
    command
      .match(/^[.。．/!！]\s*rh?\s*(\d*d\d+(?:\s*[-+*×]\s*\d+)?)(?![\d+*-])/i)?.[1]
      ?.toUpperCase()
      .replace(/\s/g, '') ?? ''
  )
}

// Fill only an omitted check label. A numeric target, instruction or
// arbitrary sentence after a command is not a skill.
function commandSkill(command: string) {
  if (/^[.。．/!！]\s*(?:sc|san)(?=$|[\s\d])/i.test(command)) return '理智'
  const part = /^[.。．/!！]\s*r[ac]h?\s*([\p{L}·][\p{L}· \t]{0,63}?)(?:\s*\d{1,3})?$/iu.exec(command)?.[1]
  return part?.trim().replace(/(?:检定|判定)$/, '') || ''
}

// A free roll may carry a short label instead of a skill. Avoid collecting
// expressions, multiple lines, or arbitrary bot metadata as an omitted label.
function commandReason(command: string) {
  const prefix = /^[.。．/!！][ \t]*r(?=[^a-z]|d\d)[ \t]*/i.exec(command)
  if (!prefix) return
  const arg = command
    .slice(prefix[0].length)
    .replace(/^\d{0,9}d\d{1,9}(?:[ \t]*[-+*×][ \t]*\d{1,9})?/i, '')
    .trim()
  if (/^d$/i.test(arg) || !/^[\p{L}·][\p{L}\d· \t]{0,63}$/u.test(arg)) return
  return arg
}

function printedReason(header: string, offset?: number) {
  if (offset === undefined) return
  const lead = header.slice(0, offset).trimEnd()
  return /(?:^|[。！？\r\n])[ \t]*(?:由[于於]|因[为為]|[为為]了)([^，,。！？\r\n<>]+)[，,]?$/
    .exec(lead)?.[1]
    ?.trim()
}

function showReason(actor: string, reason?: string) {
  if (!reason || !actor || !reason.startsWith(actor)) return reason
  return reason
    .slice(actor.length)
    .trim()
    .replace(/^的\s*/, '')
}

interface RollContext {
  command: boolean
  hidden: boolean
  metadata: boolean
  actor: string
  hint: string
  privateRoll?: boolean
  privateNumber?: string
  reviewRoll?: boolean
  bot?: boolean
  participant?: boolean
  skill?: string
  projection?: Projection
}

/** Advance on every raw row, before pagination, CQ filtering, or hiding commands. */
export function createRollContext() {
  const calls = createPendingRolls()
  return (source: string, isCommand = false, speaker = '', message?: RollSource): RollContext => {
    const info: RollContext = { command: false, hidden: false, metadata: false, actor: '', hint: '' }
    if (!source.trim()) return info
    calls.advance(message)
    // Keep the ordering of ordinary dialogue without decoding CQ tags and
    // running the receipt grammar on every prose paragraph. A result contains
    // a number, a command starts with R/S, and privacy notices can omit both.
    if (!isCommand && !/[\d０-９暗隐隱悄群rRsS]/.test(source)) return info
    // Separate the transport envelope from the printable payload. CQ files,
    // mentions, group numbers and timestamps are never evidence of a roll.
    const envelope = cleanReceipt(source)
    const attached = numberWithMedia(envelope)
    const body = attached ?? envelope
    const dark = secretCommand.test(body)
    const delivered = providerGroup.test(body)
    const group = delivered || groupInfo.test(body)
    const secret = secretMessage.test(body)
    if ((dark || rollCommand.test(body)) && !group) {
      info.command = true
      calls.remember(
        speaker,
        commandHint(body),
        dark,
        message,
        commandSkill(body),
        dark ? undefined : commandReason(body)
      )
      return info
    }
    const numeric = /^\d{1,3}$/.test(body)
    const candidate = resultCue.test(body) && /\d/.test(body)
    if (!candidate && !group && !secret && !numeric) {
      info.command = isCommand
      return info
    }

    const request = calls.reply(source, message, attached !== undefined)
    info.actor = request.seed?.actor ?? ''
    info.hint = request.seed?.hint ?? ''
    info.bot = request.bot
    info.participant = request.participant
    info.skill = request.seed?.skill
    const parsed = parse(body, info)
    info.projection = parsed

    // Discussion and quoted examples leave the queue untouched. In particular
    // an earlier command must still be waiting for the actual response.
    if (!parsed.receipts.length && parsed.comments.length && !delivered && !group) return info
    const labeled = labeledNumber(body)
    const outcome =
      numeric ||
      !!labeled ||
      parsed.receipts.length > 0 ||
      ((secret || group) && verifiedOutcomes(body, info.hint).length > 0)
    const explicit =
      delivered ||
      (group && outcome) ||
      (secret && (outcome || group || /进行(?:了|一次)|進行(?:了|一次)|暗骰(?:提示|结果)|\bQQ:/i.test(body)))
    if (!outcome && (explicit || (group && calls.hasPrivate()))) {
      info.hidden = info.metadata = info.privateRoll = true
      request.privateHeader()
      return info
    }
    if (!parsed.receipts.length) {
      if (explicit || ((numeric || labeled) && request.bareReceipt)) {
        info.hidden = info.privateRoll = true
        if (numeric) info.privateNumber = body
        info.reviewRoll = request.bind([{ actor: '', named: false, expression: info.hint }], true, isCommand)
      } else info.command = isCommand
      return info
    }
    info.reviewRoll = request.bind(parsed.receipts, explicit, isCommand)
    info.privateRoll = parsed.receipts.some((r) => r.privateRoll)
    info.hidden = info.privateRoll && parsed.receipts.every((r) => r.privateRoll)
    return info
  }
}
export interface ParsedRoll {
  actor: string
  expression: string
  value: number
  d100: boolean
  grade?: '成功' | '失败' | '极难成功' | '困难成功' | '大成功' | '大失败'
}
type Grade = ParsedRoll['grade']
type Receipt = ParsedRoll & {
  reason?: string
  skill: string
  hit: Outcome
  named: boolean
  privateRoll?: boolean
}
type Projection = {
  receipts: Receipt[]
  updates: ReturnType<typeof changes>
  comments: { offset: number; end: number; text: string }[]
}

const gradeToken =
  /大成功|大失[败敗]|[极極][难難](?:成功)?|困[难難](?:成功)?|普通成功|一般成功|成功|失[败敗]|\b(?:critical(?:\s+success)?|fumble|extreme\s+success|hard\s+success|regular\s+success|success|fail(?:ure|ed)?)\b/i
const gradeOnly = new RegExp('^(?:' + gradeToken.source + ')$', 'i')
const gradeInReply = new RegExp(
  '(?:^|[^一-龥a-z]|结果为|判定为|檢定為)(' + gradeToken.source + ')(?![一-龥a-z])',
  'i'
)
function statedGrade(text: string): Grade {
  const word = gradeInReply.exec(text)?.[1]
  if (!word) return
  if (/大成功|critical/i.test(word)) return '大成功'
  if (/大失|fumble/i.test(word)) return '大失败'
  if (/[极極]|extreme/i.test(word)) return '极难成功'
  if (/困|hard/i.test(word)) return '困难成功'
  return /失败|失敗|fail/i.test(word) ? '失败' : '成功'
}

function checkGrade(hit: Outcome, label: Grade): Grade {
  if (!hit.d100) return label
  const n = Number(hit.raw)
  const boundary = critical(n)
  if (boundary !== '普通') return boundary
  if (label === '大成功' || label === '大失败') label = undefined
  if (!hit.target) return label
  const target = Number(hit.target)
  if (n > target) return '失败'
  if (label && label !== '失败') return label
  return n <= target / 5 ? '极难成功' : n <= target / 2 ? '困难成功' : '成功'
}

// Prefer explicit name markers, then grammatical subjects, then the preceding
// command. A grade in brackets belongs to a result, never to a second speaker.
const marker = /[<〈《〔〖]([^<>\r\n〈〉《》〔〕〖〗]+)[>〉》〕〗]/g
const bracket = /[[【「『]([^[\]【】「」『』\r\n]+)[\]】」』]/g
const plain =
  /(?:^|[\n，。！？：:])([^，。！？<>:：\n]{1,64}?)\s{0,6}(?:的\s{0,6}["“「【]?[^"”」】\n:：]{1,28}?["”」】]?\s{0,6}(?:[检檢判鉴鑒]定|[检檢][验驗])|(?:(?:开始|開始|正在|即将|即將|尝试|嘗試|准备|準備)\s{0,6})?(?:进行|進行|掷出|擲出|投出|掷骰|擲骰|投掷|投擲|roll(?:s|ed)?\b))/i
const skillToken =
  /(?:的|进行(?:了)?(?:一次)?|進行(?:了)?(?:一次)?)\s{0,6}["“「【]?([^“”"「」【】<>:：\r\n，。！？]{1,28}?)["”」】]?\s{0,6}(?:[检檢判鉴鑒]定|[检檢][验驗])/
const skillAlone =
  /^["“「【]?([^“”"「」【】<>:：\r\n，。！？]{1,28}?)["”」】]?\s{0,6}(?:[检檢判鉴鑒]定|[检檢][验驗])/
const parameterSkill = /[[【「『]([^[\]【】「」『』\r\n:]+):\s*\d+\s*[\]】」』]/
const namedSkill =
  /[[【「『]([^[\]【】「」『』\r\n]+)[\]】」』]\s*(?:[检檢判鉴鑒]定|[检檢][验驗]|\bcheck\b|$)/i
const angledSkill =
  /[<〈《〔〖]([^<>\r\n〈〉《》〔〕〖〗:]+)(?::\s*\d+)?[>〉》〕〗]\s*(?:[检檢判鉴鑒]定|[检檢][验驗]|\bcheck\b)/i
function markedSkill(header: string) {
  // <actor> performs <skill>. A name following "为" or "代替" remains a
  // delegated player, even when the name immediately precedes "检定".
  const tagged = angledSkill.exec(header)
  if (
    tagged &&
    tagged.index &&
    /(?:的|(?:进行|進行)(?:了)?(?:一次)?)\s*$/.test(header.slice(0, tagged.index))
  )
    return tagged
  const token = parameterSkill.exec(header) || namedSkill.exec(header)
  if (!token || !token.index || !usableName(token[1]!)) return
  const before = header.slice(0, token.index)
  if (
    !/[检檢判鉴鑒验驗]|check\b|:\s*\d+/i.test(token[0]) &&
    !/(?:的|进行|進行|[\]】」』>〉》〕〗])(?:了)?\s*$/.test(before)
  )
    return
  if (lastName(before, marker) || lastName(before, bracket) || /(?:的|进行|進行)(?:了)?\s*$/.test(before))
    return token
}
const signature =
  /(?:掷骰者|投掷者|擲骰者|投骰人|掷骰人|检定者|角色名|roller|rolled by|\bby\b|——)\s*[:：]?\s*([^，。！？<>:：\n]{1,64})$/i
// A labelled field is more specific than a decorative heading in brackets.
// Stop at field delimiters, including a closing bracket around the whole label.
const actorField =
  /(?:[掷擲]骰[者人]|投[掷擲骰][者人]|[检檢]定者|角色名|\broller|\brolled by)[ \t]*:[ \t]*[<〈《〔〖[【「『]?([^<>〈〉《》〔〕〖〗[\]【】「」『』:，,。！？|;；\r\n]+?)(?=[<>〈〉《》〔〕〖〗[\]【】「」『』:，,。！？|;；\r\n]|[ \t]+(?:进行|進行|[检檢判]定|掷出)|$)/i
function usableName(s: string) {
  const name = s.trim()
  return !name ||
    /^(?:img\b|https?:|CQ:|群号|群名|系统|检定|出目|结果|奖励骰|惩罚骰|未署名|未知发言者)/i.test(name) ||
    /:\s*\d+$/.test(name) ||
    /^(?:\d*d\d+\s*=|\d+(?:\s*\+\s*\d+)+$)/i.test(name) ||
    gradeOnly.test(name)
    ? ''
    : name
}
const delegate = /(?:代替|代为|代為|代理|为|為|幫|帮|替|给|給|代|受托人|目标|on behalf of)\s*[:：]?\s*$/i
function lastName(header: string, pattern: RegExp, expected = '') {
  let name, matching, beneficiary
  for (const match of header.matchAll(pattern)) {
    const candidate = usableName(match[1]!)
    if (!candidate) continue
    name = match
    if (expected) {
      if (candidate === expected) matching = match
      if (delegate.test(header.slice(Math.max(0, match.index! - 24), match.index))) beneficiary = match
    }
  }
  return beneficiary || matching || name
}
function identity(header: string, tail: string, expected = '') {
  const skillMatch = markedSkill(header)
  const tag = lastName(skillMatch ? header.slice(0, skillMatch.index) : header, marker, expected)
  const subject = tag ? undefined : plain.exec(header)
  const square = tag
    ? undefined
    : lastName(skillMatch ? header.slice(0, skillMatch.index) : header, bracket, expected)
  const explicit =
    square &&
    expected &&
    (usableName(square[1]!) === expected ||
      delegate.test(header.slice(Math.max(0, square.index! - 24), square.index)))
  const name =
    tag || (explicit ? square : subject && !/[[\]【】「」『』]/.test(subject[1]!) ? subject : square)
  let actor = name ? usableName(name[1]!) : ''
  const field = actorField.exec(header) || actorField.exec(tail)
  if (field && !(name && delegate.test(header.slice(Math.max(0, name.index! - 24), name.index))))
    actor = usableName(field[1]!) || actor
  if (
    subject &&
    name === subject &&
    /^(?:你|您|我|他|她|大家|你们|我们|他们|接下来)(?:将|會|会|即将|即將|要|將)?$/.test(actor)
  )
    actor = ''
  if (!actor) {
    const trailing = tail.match(signature) || lastName(tail, marker)
    actor = trailing ? usableName(trailing[1]!) : ''
  }
  const rest = name
    ? header
        .slice(name.index! + name[0].indexOf(name[1]!) + name[1]!.length)
        .replace(/^[>〉》〕〗\]】」』]/, '')
        .trim()
    : header.trim()
  const skill = (skillMatch || skillToken.exec(rest) || skillAlone.exec(rest))?.[1]?.trim() ?? ''
  return {
    actor,
    skill: skill.replace(/^(?:的|进行(?:了)?(?:一次)?|進行(?:了)?(?:一次)?)\s*/, ''),
    unmarked: !!subject && name === subject,
    offset: name?.index
  }
}

// Recognize both "HP减少2点" and "失去了2点生命", plus before/after pairs.
// Preserve the printed deduction including any sub-roll instead of counting it twice.
const attribute =
  /(?:理智|理性|精神|生命|体力|血量|魔法|魔力|幸运|神志|力量|敏捷|意志|体质|外貌|教育|体型|智力|SAN|HP|MP|LUCK|STR|CON|SIZ|DEX|APP|INT|POW|EDU|[一-龥a-z]{1,24}(?:成长|属性|技能))(?:值|点数)?/
const changeVerb =
  /(?:扣除|减少|增加|上升|下降|提升|降低|提高|损失|失去|获得|得到|回复|恢复|消耗|增长|扣减|丧失|损耗|扣去|丢失|失掉|损减)(?:了)?/
const changeField = String.raw`(?:[[【「<])?${attribute.source}(?:[\]】」>])?`
// Treat the complete printed amount as part of the change, even if its
// sub-roll has its own arithmetic. Never derive the loss from a check grade.
const amount = /(?:\d{0,9}d\d{1,9}(?:[-+*×]\d+)?[ \t]*=[ \t]*)?\d+(?:[ \t]*[+×*=-][ \t]*\d+)*(?:[ \t]*点)?/
const pair =
  /(?:(?:由|从)[ \t]*)?-?\d+(?:[ \t]*点)?(?:[ \t]*[（(][+-]\d+[）)])?[ \t]*(?:[=→⇒➜⟶➡⟹➯➝➞➟➠➔>]+\ufe0f?|->|变为|变成|调整为|(?:下降|上升|减少|增加|提升|降低|提高|降|升)?(?:到|至))了?[ \t]*-?\d+(?:[ \t]*点)?/
const formula = /-?\d+[ \t]*[+-][ \t]*(?:\d{0,9}d\d{1,9}|\d+)(?:[ \t]*=[ \t]*-?\d+)+/
const delta = String.raw`${changeVerb.source}(?:[ \t]*[:=为])?[ \t]*${amount.source}`
const adjusted = String.raw`${changeField}(?:[ \t]*的?(?:变[动化更]|修改|调整)(?:为|如下)?)?(?:[ \t]*[:=])?[ \t]*(?:${formula.source}|${pair.source}|${delta}|[+-][ \t]*${amount.source})`
const loss = String.raw`(?:${delta}|[+-][ \t]*\d+(?:[ \t]*点)?)[ \t]*${changeField}|${changeVerb.source}[ \t]*${changeField}(?:[ \t]*[:=为])?[ \t]*${amount.source}`
const remainder = /(?:当前|目前|剩余|剩下|现有|还剩|现在|现)/
const current = String.raw`(?:${remainder.source}[ \t]*${changeField}|${changeField}[ \t]*(?:剩余|剩下|还剩|现为))(?:[ \t]*[为是:=])?[ \t]*-?\d+(?:[ \t]*点)?`
const continuation = String.raw`(?:[，,；;][ \t]*${remainder.source}(?:剩余|剩下|还剩)?(?:[ \t]*[为是:=])?[ \t]*-?\d+(?:[ \t]*点)?)?`
const changePattern = new RegExp(
  String.raw`(?:${adjusted}|${loss}|${current})(?:[ \t]*[（(][^()（）\n]+[）)])?${continuation}`,
  'gi'
)
const unknownChange =
  /(?:[一-龥a-z]{1,30})\s*(?:(?:[：:]\s*)?\d+\s*(?:→|->|=>|⇒|变为|降至|升至)|增加|减少|损失|下降|上升|提升|降低|扣除|增长|[+-])\s*\d+/i

function changes(body: string) {
  const updates = [...body.matchAll(changePattern)].map((match) => ({
    offset: match.index!,
    end: match.index! + match[0].length,
    text: match[0]
      .trim()
      .replace(/(?:变化|变动|变更|调整|修改)(?:为)?\s*:?\s*/g, ' ')
      .replace(/\s*(?:=>|->|[→⇒➜⟶➡⟹➯➝➞➟➠➔]\ufe0f?)\s*/g, ' → ')
  }))
  // Keep unfamiliar numeric attributes verbatim too. Find them only outside known
  // changes so an HP loss with a formula cannot become a second line.
  const extra: typeof updates = []
  let previous = 0
  function appendUnknown(end: number) {
    const gap = body.slice(previous, end)
    for (const token of gap.matchAll(/[^，。；;,\r\n！!?？]+/g)) {
      if (!/[→⇒+-]|增加|减少|损失|下降|上升|提升|降低|扣除|增长|变为|降至|升至/.test(token[0])) continue
      const found = unknownChange.exec(token[0])
      if (!found) continue
      const offset = previous + token.index! + found.index
      const value = found[0] + (token[0].slice(found.index + found[0].length).match(/^\s*点/)?.[0] ?? '')
      extra.push({ offset, end: offset + value.length, text: value })
    }
  }
  for (const item of updates) {
    appendUnknown(item.offset)
    previous = item.end
  }
  appendUnknown(body.length)
  return [...updates, ...extra].sort((a, b) => a.offset - b.offset)
}

const quoted =
  /(?:^(?:[>＞“"]|例如|比如|举例|示例|例[子:：]|转述|引用|假设|如果|假如|听说|你说|example\b|quote\b)|(?:例如|比如|举例|示例|讨论|假设|上次|昨天|引用[：:])[^。\n]{0,48}$|[“‘"『「]\s*$)/i
// A separate sentence before a matching command receipt may be a template
// preamble. Never relax quote detection in dialogue or for another subject.
function isQuoted(header: string, expected: string) {
  if (!quoted.test(header)) return false
  if (!expected) return true
  const sentence = header
    .slice(Math.max(header.lastIndexOf('。'), header.lastIndexOf('！'), header.lastIndexOf('？')) + 1)
    .trim()
  if (quoted.test(sentence)) return true
  const named = lastName(sentence, marker) || lastName(sentence, bracket)
  return !named || usableName(named[1]!) !== expected.trim()
}
// An incidental time reference between an actor and an explicitly printed
// skill may be part of the bot's template. Require the entire result structure;
// an ordinary "上次 D100=..." or a quotation is still conversation.
function templateSkill(header: string, tail: string, hit: Outcome, info: RollContext) {
  if (info.participant || hit.implicit || !hit.d100 || !hit.target || !immediateGrade.test(tail)) return
  const name = lastName(header, marker, info.actor) || lastName(header, bracket, info.actor)
  if (!name) return
  const actor = usableName(name[1]!)
  const afterName = name.index! + name[0].length
  const prose = header.slice(afterName)
  // Different templates may use different separators or line breaks. Without a matching
  // request, require a bot, a marked skill and an explicit introduction to the result.
  const matching = info.skill && (!info.actor || actor === info.actor)
  if (!matching && !info.bot) return
  const label = /["“‘「『【]([^"”’」』】\n，。！？:]{1,64})["”’」』】]\s*(?:[,，；;:：—-]|$)/.exec(prose)
  const skill = label?.[1]?.trim()
  if (!skill || (skill !== info.skill && (!info.bot || !/:\s*$/.test(prose)))) return
  if (isQuoted(header.slice(0, afterName) + prose.replace(/上次|昨天/g, ''), info.actor)) return
  return skill
}
const discussion =
  /(?:^\s*[”」』"]|什么意思|怎么样|这种情况|这种格式|(?:成功|失[败敗])[吗嗎]|是否算|是不是|能不能)/
// A slash is also used for scores, dates, resources and damage. Require a check
// verb, a directly preceding check command, or an identified roller AND a grade.
const nonCheck =
  /(?:\b(?:HP|MP|SAN|LUCK|damage|score|date)\b|日期|年月|伤害|损伤|剩余|理智|生命|血量|魔力|魔法值|成绩|考了|考试|分数|比分|概率|几率|天数|进度|比率|总分|得分|当前|今天|昨天|明天)/i
const checkVerb =
  /(?:[检檢判鉴鑒]定|[检檢][验驗]|\bcheck\b)(?:[，,]?[ \t]*[结結]果)?[ \t]*(?:[为為是][ \t]*)?[:=⇒→]?$/i
const immediateGrade = new RegExp(
  '^[[【［「『（(《{:=→⇒/，,\\s]*(?:' + gradeToken.source + ')(?![一-龥a-z])',
  'i'
)
function trustedCheck(header: string, tail: string, hint: string, hit: Outcome) {
  if (!Number(hit.target)) return false
  const left = header.trim(),
    right = tail.trim()
  if (quoted.test(left) || /^\d{1,2}:\d\d/.test(right)) return false
  const explicit = checkVerb.test(left)
  const skill = markedSkill(left)
  const name = lastName(left, marker) || lastName(skill ? left.slice(0, skill.index) : left, bracket)
  const rest = name ? left.slice(name.index! + name[0].length).trim() : left
  const graded = immediateGrade.test(right) && !/^(?:成功|失[败敗])\s*[?？]/.test(right)
  if (
    !(graded && name) &&
    (discussion.test(right) || /^[^\n!?。！]{0,20}[?？]/.test(right) || /^[:/]/.test(right))
  )
    return false
  if (explicit) return !/(?:伤害|日期|成绩|考试|分数|比分)/.test(rest)
  if (hint && !/^1?D(?:100|%)$/.test(hint)) return false
  if (
    !graded &&
    hit.raw.length === 2 &&
    hit.target?.length === 2 &&
    Number(hit.raw) <= 12 &&
    Number(hit.target) <= 31
  )
    return false
  if (nonCheck.test(rest) || rest.length > 32 || /[，。！？“”?：=]/.test(rest)) return false
  if (right && !graded && !/^[。！!]+$/.test(right)) return false
  if (hint === 'D100' && (!left || !!name)) return true
  return !!name && graded
}
// Bound each inferred ratio to its own neighboring results, including on
// private replies. Do not rescan the full message for every pair of numbers.
function verifiedOutcomes(body: string, hint: string) {
  const hits = outcomes(body, hint)
  return hits.filter(
    (hit, i) =>
      !hit.implicit ||
      trustedCheck(
        body.slice(hits[i - 1]?.end ?? 0, hit.start),
        body.slice(hit.end, hits[i + 1]?.start),
        hint,
        hit
      )
  )
}
// Check text on both sides of this particular result. A grade inside a
// quotation is still a quotation. A new sentence can contain a real roll.
const exampleLead =
  /(?:规则(?:书|说明|示范|示例|讲解)|(?:手册|书上|教材|说明书|教程|攻略)(?:中|里|上|的|举|说|写)|(?:举|的|看)(?:个|的|一个)?例子|譬如|示范|演示|转述|复述|举例|引用(?:内容|原文|示范)?\s*[:：]|(?:刚才|之前|原来|上次)(?:说|写|提到)|\b(?:example|illustration|quoted?|suppose|hypothetical)\b)/i
const denied =
  /(?:并非|並非|不是|不算|不属于|不代表|不计入|不应计|不作|没有|并没有|非本场|不是真|只(?:是|作|做|为|供)|仅(?:是|作|做|为|供))[^。！？\r\n]{0,16}(?:骰|结果|本[次场局]|实[际战]|检定|判定|例子|演示|示范|说明|参考|假设|生效|有效|计数)|\b(?:not (?:an? |the )?(?:actual|real|live)|just an? example)\b/i
// A scope is one sentence around one result. Strip only the attribution of
// speech; don't search arbitrary character names or skill labels for keywords.
const attribution =
  /^(?:[^。！？；\n<>:：]{1,32}?(?:说|說|问|解释|写道|表示|提问|补充|举例)|kp|pl|pc|主持人|守秘人)\s*[:：,，]\s*/i
const hypothetical =
  /^(?:(?:要是|如果|假[如设使定]|倘[若使]|万一|即[便使]|只要|比方说|打个比方|举个例子|就?当(?:作|成|是)?(?:一)?个?例子|譬如|比如|例如)|若(?=\s|[<【「“（]|是|把|有|这|当)|(?:if|suppose|assuming)\b)/i
// Look for speech framing *before* a marked actor or skill. A past-tense
// attribution may instead follow the grade. Neither requires a secret roll.
const narrativeLead =
  /(?:^|[，,：:\s])(?:(?:我们?|你们?|大家)?(?:请|来|先|不妨|再|可以|试着)?(?:设想|试想|假想|想象|复盘|回顾|回看|回忆|重温)(?=[，,：:\s上下昨前这那一]|当时|如果|$)|(?:还?有|另有)?(?:一|另一|这)种可能|(?:上周|上星期|上个月|昨晚|前天|上一场|上回)(?=那|的|[:\s]|$))/
const retrospective =
  /(?:^|[，,：:\s】\]])(?:那|这)(?:都|还)?是(?:上周|上星期|上个月|昨[天晚]|前天|上[场次回]|上一场|之前)的(?:事|结果|掷骰|检定|记录)/
const recalling =
  /(?:复盘|回顾|回忆|梦见|听说|昨天|昨晚|上周|上次|那次|之前的|曾经|规则(?:里|说|上)|讨论|解释一下|还记得)/
function discussed(before: string, after: string) {
  const clause = before.trim().replace(attribution, '').trimStart()
  if (
    hypothetical.test(clause) ||
    narrativeLead.test(clause.split(/[<〈《〔〖[【「『]/, 1)[0]!) ||
    retrospective.test(after) ||
    /(?:^|[，,：:\s])(?:如果|假如|假设|万一|要是|倘[若使]|比如|例如|比方说|举个例子)\s*/.test(clause)
  )
    return true
  // Treat prose about a previous or hypothetical secret as speech. A
  // standalone private delivery (including a named, graded roll) still wins.
  if (secretMessage.test(before)) {
    const narration = before.replace(/[<〈【][^>〉】\n]*[>〉】]/g, '')
    if (
      recalling.test(narration) ||
      /(?:这个例子|也算.+例子|什么意思|怎么算|是不是|怎么判|已经解密)/.test(after)
    )
      return true
  }
  return false
}
function explanation(header: string, tail: string) {
  const boundary = Math.max(
    header.lastIndexOf('。'),
    header.lastIndexOf('！'),
    header.lastIndexOf('？'),
    header.lastIndexOf('；')
  )
  const before = header.slice(boundary + 1)
  const after = tail.split(/[。！？；]/, 1)[0]!
  if (discussed(before, after) || exampleLead.test(before) || denied.test(before) || denied.test(after))
    return true
  for (const [open, close] of [
    ['“', '”'],
    ['‘', '’'],
    ['「', '」'],
    ['『', '』'],
    ['"', '"']
  ] as const) {
    const quoted =
      open === close
        ? before.split(open).length % 2 === 0
        : before.lastIndexOf(open) > before.lastIndexOf(close)
    if (quoted && after.includes(close)) return true
  }
  return false
}
function rememberComment(
  comments: Projection['comments'],
  body: string,
  hit: Outcome,
  header: string,
  tail: string
) {
  const boundary = Math.max(
    header.lastIndexOf('。'),
    header.lastIndexOf('！'),
    header.lastIndexOf('？'),
    header.lastIndexOf('；')
  )
  const offset = hit.start - header.length + boundary + 1
  const finish = tail.search(/[。！？；]/)
  const end = hit.end + (finish < 0 ? tail.length : finish + 1)
  comments.push({ offset, end, text: body.slice(offset, end).trim() })
  return end
}
// Some bots emit a field pair rather than a sentence. Canonicalize these
// fields only inside an actual check, after validating sender and grade.
// Never reinterpret the same block quote from an ordinary player or KP.
function receiptHeader(header: string, tail: string, hit: Outcome, bot?: boolean) {
  if (!bot || !hit.target || !immediateGrade.test(tail)) return header
  const label = header.trim().replace(/^[>＞]\s*(?=[<〈【[])/, '')
  const pair =
    /^(?:<([^<>:]+):([^<>:]+)>|【([^【】:]+):([^【】:]+)】|\[([^[\]:]+):([^[\]:]+)\])\s*(.*)$/.exec(label)
  if (pair) {
    const actor = usableName(pair[1] || pair[3] || pair[5] || '')
    const value = (pair[2] || pair[4] || pair[6] || '').trim()
    if (actor) return '<' + actor + '>' + (pair[7] || (/^\d+$/.test(value) ? '' : '的' + value + '检定'))
  }
  const parens = /^[（(]([^()（）\n]+)[）)]\s*(的?.+检定[:：]?)$/.exec(label)
  if (parens) return '<' + parens[1] + '>' + parens[2]
  const fields = /^([^\s<>【】[\]，。！?？：:]{1,48})(?:\s+([^\s:：，。！？]{1,28}检定)[:：]?)?$/.exec(label)
  if (fields && !/的|进行|检定|结果|掷出|判定|投掷|暗骰|示例|例如|如果|掷骰|^出目/.test(fields[1]!))
    return '<' + fields[1] + '>' + (fields[2] || '')
  return label
}
function parse(body: string, info: RollContext): Projection {
  const hits = verifiedOutcomes(body, info.hint)
  const updates = hits.length ? changes(body) : []
  const receipts: Receipt[] = []
  const comments: Projection['comments'] = []
  let named = false
  let anonymousExpression = ''
  let actor = info.actor,
    priorEnd = 0,
    changeIndex = 0
  for (const [k, hit] of hits.entries()) {
    while (changeIndex < updates.length && updates[changeIndex]!.end <= hit.start) changeIndex++
    if (updates[changeIndex] && updates[changeIndex]!.offset <= hit.start) continue
    const originalHeader = body.slice(priorEnd, hit.start)
    const next = hits[k + 1]
    const tail = body.slice(hit.end, next?.start)
    const header = receiptHeader(originalHeader, tail, hit, info.bot)
    priorEnd = hit.end
    const template = templateSkill(header, tail, hit, info)
    if (explanation(originalHeader, tail) || (!template && isQuoted(header, info.actor))) {
      priorEnd = rememberComment(comments, body, hit, originalHeader, tail)
      continue
    }
    if (/https?:\/\/[^\s>]*$/i.test(header)) continue
    // An empty name marker on its own header line only establishes that a
    // result is present. It never identifies a player for a personal report.
    if (
      !actor &&
      !receipts.length &&
      !hit.implicit &&
      /(?:^|[\r\n])[ \t]*<[ \t]*>[^<>\r\n]*:[ \t]*[\r\n]+[ \t]*$/.test(header) &&
      /^[ \t]*[。！!]?(?:[\r\n]|$)/.test(tail)
    )
      anonymousExpression = hit.expression
    const anonymous = !actor && anonymousExpression === hit.expression
    const who = identity(header, next ? '' : tail, receipts.length ? '' : info.actor)
    // A complete grade on an attributed check ends the receipt. Dialogue in
    // the following narration does not turn that result into a quoted example.
    const directCheck = !!who.skill && checkVerb.test(header.trim())
    if (discussion.test(tail)) {
      const fromCommand = !!info.actor || info.hint === 'D100'
      const labeled = (who.actor || fromCommand) && immediateGrade.test(tail)
      const addressed = fromCommand && who.actor === info.actor && directCheck
      if (!(hit.target && (labeled || addressed))) {
        priorEnd = rememberComment(comments, body, hit, originalHeader, tail)
        continue
      }
    }
    const standalone =
      anonymous ||
      !header.trim() ||
      /^(?:出目|投掷结果|掷骰结果|检定结果|结果)\s*[:为是]?\s*$/.test(header.trim())
    if (!who.actor && !who.skill && !standalone && !actor && !receipts.length) continue
    if (who.actor && ((!anonymous && (!actor || !receipts.length)) || !who.unmarked || directCheck)) {
      actor = who.actor
      named = true
    }
    // Never copy a prior grade or another person's leading grade onto this roll.
    const nearby = tail.slice(0, 100).split(/[<〈《〔〖]/, 1)[0]!
    const after = next && gradeToken.test(nearby) ? nearby.slice(0, identity(nearby, '').offset) : nearby
    const before = k > 0 ? (who.offset === undefined ? '' : header.slice(who.offset)) : header.slice(-30)
    const reason = !hit.target && !who.skill && !template ? printedReason(header, who.offset) : undefined
    const label = statedGrade(after) || statedGrade(reason ? header.slice(who.offset) : before)
    const grade = checkGrade(hit, label)
    if (
      !actor &&
      !anonymous &&
      !who.skill &&
      !label &&
      tail.trim() &&
      !/^[\s。、,，;；!！]*$/.test(tail) &&
      !updates.length &&
      !next
    )
      continue
    receipts.push({
      actor,
      named,
      reason,
      skill: who.skill || template || '',
      expression: hit.expression,
      value: Number(hit.raw),
      d100: hit.d100,
      grade,
      hit
    })
  }
  return { receipts, updates, comments }
}

// Only an entire numeric delivery followed by media qualifies. Do not strip
// markers out of conversation, glue adjacent numbers or inspect remote files.
const mediaToken =
  /\[(?:图片|闪照|图片链接|图片已过期|表情|动画表情|表情包|动态表情|贴纸|\s*CQ\s*[:：]\s*(?:image|file|record|face|bface|sface|mface|sticker)\b[^\]\r\n]*)\]|!\[[^\]\r\n]*\]\([^)\r\n]*\)/iy
function numberWithMedia(body: string) {
  const head = /^(\d{1,3})\s*(?=[[【&!{])/.exec(body)
  if (!head) return
  const suffix = body
    .slice(head[0].length)
    .replace(/【|&#(?:91|x5b);/gi, '[')
    .replace(/】|&#(?:93|x5d);/gi, ']')
  if (suffix.startsWith('{')) {
    try {
      const item = JSON.parse(suffix)
      if (item.type === 'image' && typeof (item.file ?? item.url) === 'string') return head[1]
    } catch {
      // Malformed JSON is not evidence of a media-only suffix.
    }
    return
  }
  let offset = 0
  while (offset < suffix.length) {
    mediaToken.lastIndex = offset
    if (!mediaToken.test(suffix)) return
    offset = mediaToken.lastIndex
    while (offset < suffix.length && /\s/.test(suffix[offset]!)) offset++
  }
  return head[1]
}

function cleanReceipt(source: string) {
  return narrow(stripReply(source.replace(mention, '').replace(/引用[:：]\s*(?=\[CQ:repl)/gi, '')))
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000\uFEFF]/g, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/<\/?(?:img|font|span|div|br|em|strong)(?:\s[^<>\r\n]*)?\/?>|\[CQ:[^\]\r\n]*\]/gi, ' ')
    .trim()
}
/** Shared by statistics and simplified reading. The report never consumes simplified text. */
export function parsedRolls(source: string, info: RollContext): ParsedRoll[] {
  if (info.command || info.hidden || !source || !info.projection) return []
  return info.projection.receipts
    .filter((r) => !r.privateRoll)
    .map(({ actor, expression, value, d100, grade }) => ({
      actor,
      expression,
      value,
      d100,
      grade
    }))
}

function labeledNumber(body: string) {
  // Don't mistake “暗骰结果：19:10” for a result of 19, or a long identifier
  // for its first digits. A result has to belong to an explicit result field.
  return body.match(/(?:出目|结果|暗骰|暗投)\s*(?:=|:|为|是)\s*(\d{1,3})(?!\d|[.:/年-]\d)/)?.[1]
}

function darkOutcome(body: string, hint: string) {
  const hits = verifiedOutcomes(body, hint || 'D100')
  if (hits.length) return hits.map((hit) => hit.expression + '=' + hit.raw).join('、')
  const digits = labeledNumber(body)
  return digits || (/^\d{1,3}$/.test(body) ? body : '暗骰')
}

/** A derived projection only. Keep unfamiliar or unresolved messages intact. */
export function simplifyRoll(source: string, info: RollContext): string {
  if (info.command || !source) return source
  if (info.metadata) return ''
  if (!info.projection) return source
  const { receipts, updates, comments } = info.projection
  if (info.hidden && !receipts.length)
    return info.privateNumber ?? darkOutcome(cleanReceipt(source), info.hint)
  if (info.hidden) return receipts.map((r) => r.hit.expression + '=' + r.hit.raw).join('、')
  if (!receipts.length) return source
  const pieces = receipts.map(({ actor, skill, reason, grade, hit, privateRoll }) => ({
    offset: hit.start,
    text: privateRoll
      ? hit.expression + '=' + hit.raw
      : [
          [actor, skill ? skill + '检定' : !hit.target && showReason(actor, reason)]
            .filter(Boolean)
            .join(' · '),
          hit.candidates,
          hit.expression +
            '=' +
            (hit.steps ? hit.steps + '=' : '') +
            hit.raw +
            (hit.target ? '/' + hit.target : '') +
            (grade ? '（' + grade + '）' : '')
        ]
          .filter(Boolean)
          .join('\n')
  }))
  const changes = info.privateRoll
    ? []
    : updates.filter((u) => !comments.some((c) => c.offset <= u.offset && c.end > u.offset))
  const original = source.trim()
  const retained = comments.map((c) => {
    const text = original.slice(c.offset, c.end).trim()
    return narrow(text) === c.text ? { ...c, text } : c
  })
  return [...pieces, ...changes, ...retained]
    .sort((a, b) => a.offset - b.offset)
    .map((part) => part.text)
    .join('\n')
}
