import { accountOf, object, revisionOf } from './logbook-identity'
import type { LogMessage } from './types'

/** Structured logs supply the message, search tuples supply only the visible fields. */
export type RollSource = LogMessage | Pick<LogMessage, 'timestamp' | 'platformAccount'>
type Pending = {
  actor: string
  hint: string
  skill: string
  reason?: string
  account: string
  aliases: string[]
  keys: string[]
  hidden: boolean
  delivered?: boolean
  order: number
  clock: number
}
type Receipt = {
  actor: string
  named: boolean
  expression: string
  skill?: string
  reason?: string
  privateRoll?: boolean
}

const key = (s: string) => s.normalize('NFKC').trim().toLowerCase()
function scalar(x: unknown) {
  return typeof x === 'string' ? x.trim() : typeof x === 'number' && Number.isSafeInteger(x) ? String(x) : ''
}
function account(x: unknown) {
  return scalar(x).replace(/^QQ:(?=\d+$)/i, '')
}
function rawOf(message?: RollSource) {
  const raw = message && 'raw' in message ? message.raw : undefined
  return object(raw) ? raw : {}
}
function clockOf(stamp?: string) {
  if (!stamp) return NaN
  const parts = /^(?:(\d{1,2})[./-](\d{1,2})\s+)?(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(stamp)
  if (parts)
    return (
      (((Number(parts[1] ?? 0) * 32 + Number(parts[2] ?? 0)) * 24 + Number(parts[3])) * 3600 +
        Number(parts[4]) * 60 +
        Number(parts[5] ?? 0)) *
      1000
    )
  return Date.parse(stamp)
}
function compatible(hint: string, expression: string) {
  const normalized = (s: string) => s.replace(/^1D/, 'D').replace(/^D%$/, 'D100')
  return !expression || !hint || normalized(hint) === normalized(expression)
}
function reference(source: string, message?: RollSource) {
  const raw = rawOf(message)
  const encoded = source
    .replace(/&#(?:91|x5b);/gi, '[')
    .replace(/&#(?:93|x5d);/gi, ']')
    .replace(/&#44;/g, ',')
  const id = /(?:\[|【)\s*cq\s*[:：]\s*repla?y\s*[,，]\s*id\s*=\s*([^,\]，】\s]+)/i.exec(encoded)?.[1]
  const mentioned = /(?:\[|【)\s*cq\s*[:：]\s*at\s*[,，]\s*(?:qq|id)\s*=\s*([^,\]，】\s]+)/i.exec(
    encoded
  )?.[1]
  return {
    id:
      id ||
      scalar(raw.replyTo) ||
      scalar(raw.replyId) ||
      scalar(raw.replyToId) ||
      scalar(raw.replyMessageId) ||
      scalar(object(raw.reply) ? raw.reply.id : undefined),
    account: account(mentioned) || account(raw.replyToAccount)
  }
}

// Only bound inference when we lack a durable link. These are association
// windows, never content limits. Every line, message and roll is still read.
const maxDistance = 24
const maxDelay = 120_000

/** One instance per raw session. No state survives switching records. */
export function createPendingRolls() {
  let queue: Pending[] = []
  let order = 0
  // Expiration limits inference, not explicit reply links. Keep only command
  // identity and keys here, never the original message or the session body.
  const references = new Map<string, Pending[]>()
  // A second message explicitly replying to a finished hidden command must
  // not become public or claim someone else's new command. Keep only its id.
  const resolvedPrivate = new Set<string>()
  const late = new Map<string, Pending>()
  function labels(item: Pending) {
    const names = item.aliases.map((name) => 'n:' + name)
    if (item.account) names.push('a:' + item.account)
    return names.length ? names : ['anonymous']
  }
  function clearLate(item: Pending) {
    for (const id of labels(item)) if (late.get(id) === item) late.delete(id)
  }
  function usedUp(item: Pending) {
    clearLate(item)
    for (const id of item.keys) {
      if (item.hidden) resolvedPrivate.add(id)
      const same = references.get(id)?.filter((candidate) => candidate !== item)
      if (same?.length) references.set(id, same)
      else references.delete(id)
    }
  }
  function advance(message?: RollSource) {
    ++order
    if (!queue.length) return
    const now = clockOf(message?.timestamp)
    queue = queue.filter((item) => {
      const recent = order - item.order <= maxDistance && !(Math.abs(now - item.clock) > maxDelay)
      if (!recent && item.hidden) for (const label of labels(item)) late.set(label, item)
      return recent
    })
  }
  function messageKeys(message?: RollSource) {
    const raw = rawOf(message)
    const id = message && 'id' in message ? message.id : undefined
    return [id, raw.id, raw.messageId, raw.message_id, raw.msgId, raw.rawId, raw.rawMsgId]
      .map(scalar)
      .filter((value) => value && value !== '0')
  }
  function attachReferences(item: Pending, message?: RollSource) {
    for (const id of messageKeys(message)) {
      if (item.keys.includes(id)) continue
      item.keys.push(id)
      const existing = references.get(id)
      if (existing) existing.push(item)
      else references.set(id, [item])
    }
  }
  function remember(
    actor: string,
    hint: string,
    hidden: boolean,
    message?: RollSource,
    skill = '',
    reason?: string
  ) {
    const full = message && 'id' in message ? message : undefined
    const rev = full && revisionOf(full)
    const sender = full ? accountOf(full) || account(full.platformAccount) : account(message?.platformAccount)
    const aliases = [actor, rev?.baseName, rev?.module?.name, rev?.session?.name]
      .map((s) => key(s || ''))
      .filter(Boolean)
    queue = queue.filter((item) => {
      if (sender && item.account) return sender !== item.account
      if (!actor && !item.actor) return false
      return !aliases.some((name) => item.aliases.includes(name))
    })
    const item: Pending = {
      actor,
      hint,
      skill,
      reason,
      account: sender,
      aliases,
      hidden,
      order,
      clock: clockOf(message?.timestamp),
      keys: []
    }
    attachReferences(item, message)
    for (const label of labels(item)) {
      const stale = late.get(label)
      if (stale && (!sender || !stale.account || sender === stale.account)) clearLate(stale)
    }
    queue.push(item)
  }
  function reply(source: string, message?: RollSource, numericMedia = false) {
    const ref =
      queue.length || references.size || late.size || resolvedPrivate.size
        ? reference(source, message)
        : undefined
    const repeatedPrivate = !!ref?.id && resolvedPrivate.has(ref.id)
    const full = message && 'id' in message ? message : undefined
    const revision = full && revisionOf(full)
    const role = revision?.session?.role || revision?.module?.role
    const player = role === 'PC' || role === 'PL' || role === 'KPC'
    const bot = role === '骰子' || rawOf(message).isDice === true
    const linked = ref?.id ? (references.get(ref.id) ?? []) : []
    // A structured public heading can disambiguate a weak name match, but
    // cannot override an explicit private reply id, account or source label.
    const publicCue =
      /^\s*(?:本[次场局]\s*)?(?:明骰|明掷|公开(?:掷骰|投掷|检定)|public roll)(?:结果|回执)?\s*[:：]/i.test(
        source
      )
    const addressed = ref?.account ? queue.filter((item) => item.account === ref.account) : []
    const byId = linked.length ? linked : addressed
    const active = publicCue && !byId.length ? queue.filter((item) => !item.hidden) : queue
    const options = repeatedPrivate
      ? []
      : byId.length
        ? byId
        : player
          ? active.filter((item) => item.aliases.includes(key(full!.displayName)))
          : active
    const seed = options.length === 1 ? options[0] : undefined
    // A split delivery can name the command or a previous header. Keep all
    // its ids live until a real outcome arrives, even through dialogue.
    function privateHeader() {
      const requests = (byId.length ? byId : queue).filter((item) => item.hidden)
      if (!requests.length) return remember('', '', true, message)
      if (requests.length === 1) requests[0]!.delivered = true
      for (const request of requests) attachReferences(request, message)
    }
    // Assign each explicit target separately, then consume commands once for
    // the whole message. Several dice in a single reply share one command.
    function bind(receipts: Receipt[], privateSource: boolean, flagged: boolean) {
      if (repeatedPrivate) {
        for (const roll of receipts) roll.privateRoll = true
        return byId.some((item) => !item.hidden)
      }
      const used = new Set<Pending>()
      let review = false
      for (const roll of receipts) {
        if (!queue.length && !byId.length && !late.size) {
          if (privateSource) roll.privateRoll = true
          continue
        }
        const target = roll.named ? key(roll.actor) : ''
        // A stale name alone is insufficient to assert ownership. Protect the
        // first possible late receipt, then dispose of this caution marker.
        const stale =
          !byId.length &&
          (late.get('a:' + ref?.account) ||
            late.get('n:' + target) ||
            (!queue.length && (late.get('anonymous') || (!target && late.values().next().value))))
        if (stale) {
          used.add(stale)
          if (!publicCue && !privateSource) {
            review = true
            roll.privateRoll = true
            continue
          }
        }
        const named = target ? active.filter((item) => item.aliases.includes(target)) : []
        const possible = options.filter((item) => compatible(item.hint, roll.expression))
        let matches = byId.length ? byId : named
        if (!matches.length && !ref?.id && !ref?.account) {
          if (!target) matches = possible
          else if (possible.length === 1) {
            const only = possible[0]!
            // Untagged plain-text commands cannot carry a player name. A
            // legacy reply wrongly flagged as a command may be a delegated roll.
            if (
              !only.actor ||
              only.delivered ||
              ((!only.hidden || flagged) && only.order + 1 === order) ||
              privateSource
            )
              matches = possible
          }
        }
        const match = matches.length === 1 ? matches[0] : undefined
        const conflict =
          !!byId.length &&
          ((named.length > 0 && !byId.some((item) => item.aliases.includes(target))) ||
            (addressed.length > 0 && !addressed.some((item) => byId.includes(item))))
        const uncertain =
          (matches.length > 1 && matches.some((item) => item.hidden)) ||
          (conflict && [...matches, ...named, ...addressed].some((item) => item.hidden))
        if (uncertain) review = true
        if (privateSource || uncertain || match?.hidden) roll.privateRoll = true
        if (!roll.named) roll.actor = match?.actor ?? ''
        // A nearby command is only a hint. Never borrow its skill for a
        // delegated target, another participant or a third-party private roll.
        if (
          match &&
          !roll.privateRoll &&
          !roll.skill &&
          !roll.reason &&
          !conflict &&
          (!target || match.aliases.includes(target))
        ) {
          if (match.skill && roll.expression === 'D100') roll.skill = match.skill
          else if (match.reason && compatible(match.hint, roll.expression)) roll.reason = match.reason
        }
        if (match) used.add(match)
      }
      if (used.size) {
        queue = queue.filter((item) => !used.has(item))
        for (const item of used) usedUp(item)
      }
      return review
    }
    const attachment = numericMedia || !!full?.images?.length || /<img\b|\[CQ:(?:image|file),/i.test(source)
    const participant = player || role === 'KP' || /^(?:KP|KPC|PL|PC)$/i.test(full?.displayName.trim() || '')
    // A bare result cannot choose between outstanding commands. Project
    // ambiguous bot deliveries privately without settling a particular roll.
    // A player's number alone is dialogue, even after a private header.
    const bareReceipt =
      repeatedPrivate ||
      byId.some((item) => item.hidden) ||
      ((bot || !participant) &&
        options.some(
          (item) => item.hidden && (bot || item.delivered || !item.actor || (attachment && !role))
        ))
    return { seed, bind, bareReceipt, bot, participant, privateHeader }
  }
  return { advance, remember, reply, hasPrivate: () => queue.some((item) => item.hidden) }
}
