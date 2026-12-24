import { createRollContext } from './dice-results'
import { isDeleted } from './logbook-identity'
import { isInvisible } from './logbook-manual'
import type { RenderedLogMessage } from './log-filter'
import { safeExcerpt } from './reading-state'
import type { SessionRecord } from './types'

/** 按当前阅读过滤结果分享。私密回执即使与指令被分开选择，也不能带出原始发言人。 */
export function shareRows(record: SessionRecord, messages: RenderedLogMessage[]) {
  const speakers = new Map<string, string>()
  const privateRows = new Set<string>()
  const inspect = createRollContext()
  if (record.rawContent) {
    for (const row of record.rawContent.messages) {
      if (isDeleted(row)) continue
      const info = inspect(row.text, row.isDiceCommand, row.displayName, row)
      if (info.privateRoll) privateRows.add(row.id)
      else speakers.set(row.id, row.displayName)
    }
  } else {
    record.manualContent?.split(/\r\n?|\n/).forEach((line, i) => {
      if (inspect(line).privateRoll) privateRows.add('manual-' + i)
    })
  }
  return messages.map(m => {
    const hidden = m.privateRoll || privateRows.has(m.id)
    const text = hidden ? '（暗骰内容已隐藏）' : isInvisible(m.text) ? '' : safeExcerpt(m.text).trim()
    const name = text && !hidden ? safeExcerpt(speakers.get(m.id) ?? '').trim() : ''
    return { name, text }
  })
}
