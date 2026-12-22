import type { AppSnapshot, NormalizedLog } from './types'

/** Only an exact cursor match can reuse the renderer's existing bodies. */
export interface WorkspaceUpdate {
  cursor: string
  previous?: string
  pendingCacheFailures?: number
  headers: AppSnapshot
  bodies: { id: string; rawJson?: string; manualContent?: string }[]
}

interface Body {
  manualContent?: string
  read(): NormalizedLog | undefined
}

export interface WorkspaceCache {
  cursor: string
  bodies: Map<string, Body>
}

function keepBody({ rawJson, manualContent }: WorkspaceUpdate['bodies'][number]): Body {
  let parsed: NormalizedLog | undefined
  return {
    manualContent,
    read() {
      if (rawJson !== undefined) {
        try {
          parsed = JSON.parse(rawJson) as NormalizedLog
        } catch {
          // Match the repository's tolerant read of invalid legacy JSON.
          parsed = undefined
        }
        rawJson = undefined
      }
      return parsed
    }
  }
}

/**
 * All original data travels with the initial view. Parse a record once on first use,
 * including searches and exports. Unchanged bodies are shared across metadata edits.
 */
export function applyWorkspaceUpdate(
  update: WorkspaceUpdate,
  previous?: WorkspaceCache
): {
  snapshot: AppSnapshot
  cache: WorkspaceCache
} {
  if (update.previous && previous?.cursor !== update.previous) throw new Error('记录已变化，请重新读取。')
  const changes = new Map(update.bodies.map((item) => [item.id, keepBody(item)]))
  const bodies = new Map<string, Body>()
  const records = update.headers.records.map((header) => {
    const body = changes.get(header.id) ?? (update.previous ? previous?.bodies.get(header.id) : undefined)
    if (!body) throw new Error('场次正文没有完整读取，请重新读取。')
    bodies.set(header.id, body)
    return {
      ...header,
      manualContent: body.manualContent,
      get rawContent() {
        return body.read()
      }
    }
  })
  return {
    snapshot: { ...update.headers, records },
    cache: { cursor: update.cursor, bodies }
  }
}
