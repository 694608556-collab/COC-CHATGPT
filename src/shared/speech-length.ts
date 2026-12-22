import { filterMediaText, isSystemNotice } from './log-filter'
import { DEFAULT_FILTER_PRESET } from './types'

const speech = { ...DEFAULT_FILTER_PRESET, hideImages: true, hideStickers: true, hideSystem: true }
const letterOrDigit = /[\p{L}\p{Nd}]/u
const commandOrOoc =
  /^(?:[.。．!！/](?:r(?:a|b|c|d|p|h|ah|ch|ha|hc)?|sc|san|st|log|en|nn|pc|set)(?![a-z])|[（(【[]?ooc\b)/i

/** Count spoken text, never a rendered header, a dice result, or a user's current filter settings.
 * Parentheses may nest, mix widths or cross a line within one message. */
export function speechLength(source: string): number {
  let text = filterMediaText(source, speech)
  if (text.includes('<')) text = text.replace(/<img\b[^<>\r\n]*>/gi, '')
  if (text.includes('![')) text = text.replace(/!\[[^\]\r\n]*\]\([^)\r\n]*\)/g, '')
  let depth = 0
  let count = 0
  for (const line of /[\r\n]/.test(text) ? text.split(/\r\n?|\n/) : [text]) {
    if (!depth && (isSystemNotice(line) || commandOrOoc.test(line.trimStart()))) continue
    for (const ch of line) {
      if (ch === '(' || ch === '（') depth++
      else if (ch === ')' || ch === '）') depth = Math.max(0, depth - 1)
      else if (!depth && letterOrDigit.test(ch)) count++
    }
  }
  return count
}
