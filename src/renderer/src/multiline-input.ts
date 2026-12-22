// Chromium can split one multi-line insert into thousands of input events.
// Keep small edits, composition, drops and native history commands untouched.
export function bulkText(event: InputEvent): string | undefined {
  if (!event.cancelable || event.defaultPrevented || event.isComposing) return
  if (event.inputType !== 'insertText' && event.inputType !== 'insertFromPaste') return
  const text = event.data ?? event.dataTransfer?.getData('text/plain')
  if (!text || text.length < 16384 || !/[\r\n]/.test(text) || text.includes('\0')) return
  return text.replace(/\r\n?/g, '\n')
}

// Keep unchanged lines in the native editor. Prefer complete lines so the
// reduced selection cannot bisect a surrogate pair or a combining sequence.
export function commonEdges(old: string, next: string): { prefix: number; suffix: number } {
  const limit = Math.min(old.length, next.length)
  let prefix = 0
  while (prefix < limit && old[prefix] === next[prefix]) prefix++
  if (prefix && prefix < limit) prefix = old.lastIndexOf('\n', prefix - 1) + 1
  let suffix = 0
  while (suffix < limit - prefix && old[old.length - suffix - 1] === next[next.length - suffix - 1]) {
    suffix++
  }
  if (suffix && prefix + suffix < limit) {
    const newline = old.indexOf('\n', old.length - suffix)
    suffix = newline < 0 ? 0 : old.length - newline
  }
  // A pure deletion needs a different editing command. Leave its replacement
  // intact. Do the same for malformed inputs at either proposed boundary.
  if (prefix + suffix === next.length ||
      (prefix && /[\uD800-\uDBFF]/.test(next.charAt(prefix - 1))) ||
      (suffix && /[\uDC00-\uDFFF]/.test(next.charAt(next.length - suffix)))) {
    return { prefix: 0, suffix: 0 }
  }
  return { prefix, suffix }
}

export function handleMultilineInput(event: Event): void {
  if (!(event instanceof InputEvent) || !(event.target instanceof HTMLTextAreaElement)) return
  const field = event.target
  const doc = field.ownerDocument
  if (field !== doc.activeElement || field.readOnly || field.disabled || field.maxLength >= 0) return
  const content = bulkText(event)
  if (!content || !doc.queryCommandSupported?.('insertHTML')) return
  const { value, selectionStart: start, selectionEnd: end, selectionDirection } = field
  const { prefix, suffix } = commonEdges(value.slice(start, end), content)
  const from = start + prefix
  const to = end - suffix
  // A selection including the last line break can lose its redo in Chromium.
  // Retain the native route for that boundary rather than sacrifice history.
  if (from < to && to === value.length && value.endsWith('\n')) return
  const expected = value.slice(0, start) + content + value.slice(end)

  // A detached element serializes a single TEXT node. Never pass markup from
  // the log or clipboard to the command. In this pinned Chromium version the
  // command provides one native undo unit, unlike assigning field.value.
  const plain = doc.createElement('span')
  plain.textContent = content.slice(prefix, content.length - suffix)
  let applied = false
  if (prefix || suffix) field.setSelectionRange(from, to)
  try {
    applied = doc.execCommand('insertHTML', false, plain.innerHTML)
  } catch {
    // Unsupported edit commands fall back to the original beforeinput.
  }
  if (!applied && field.value === value) {
    if (prefix || suffix) field.setSelectionRange(start, end, selectionDirection)
    return
  }
  event.preventDefault()
  if (field.value !== expected) {
    // Never accept a truncated/normalized payload from an engine variant.
    field.setRangeText(expected, 0, field.value.length, 'end')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const caret = start + content.length
  field.setSelectionRange(caret, caret)
  if (caret === expected.length) field.scrollTop = field.scrollHeight
}
