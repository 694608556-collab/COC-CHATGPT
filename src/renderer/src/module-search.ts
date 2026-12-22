import { useEffect, useMemo, useState } from 'react'
import { searchModuleRecords, type ModuleSearchHit } from '../../shared/record-search'
import type { FilterPreset, SessionRecord } from '../../shared/types'

/** Yield between records without truncating a session or publishing partial results. */
export async function searchInSlices(
  records: SessionRecord[],
  query: string,
  preset: FilterPreset,
  signal: AbortSignal,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
): Promise<ModuleSearchHit[]> {
  const hits: ModuleSearchHit[] = []
  let started = performance.now()
  for (const record of records) {
    if (signal.aborted) return []
    hits.push(...searchModuleRecords([record], query, preset))
    if (performance.now() - started >= 9) {
      await pause()
      started = performance.now()
    }
  }
  return hits.sort((a, b) => b.matches - a.matches)
}

type SearchResult = {
  records: SessionRecord[]
  query: string
  preset: FilterPreset
  hits: ModuleSearchHit[]
}

export function useModuleSearch(
  groups: Map<string, SessionRecord[]>,
  keywords: Record<string, string>,
  preset: FilterPreset,
  onError: (message: string) => void
) {
  const jobs = useMemo(() => {
    const work = new Map<string, Omit<SearchResult, 'hits'>>()
    for (const [id, keyword] of Object.entries(keywords)) {
      const records = groups.get(id)
      const query = keyword.trim()
      if (records?.length && query) work.set(id, { records, query, preset })
    }
    return work
  }, [keywords, groups, preset])
  const [results, setResults] = useState(new Map<string, SearchResult>())
  const completed = useMemo(() => {
    const current = new Map<string, SearchResult>()
    for (const [id, job] of jobs) {
      const hit = results.get(id)
      if (hit && job.records === hit.records && job.preset === hit.preset && job.query === hit.query)
        current.set(id, hit)
    }
    return current
  }, [jobs, results])

  useEffect(() => {
    if (completed.size === jobs.size) {
      if (results.size !== completed.size) setResults(completed)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const run = async () => {
      const next = new Map(completed)
      for (const [id, job] of jobs) {
        if (next.has(id)) continue
        const hits = await searchInSlices(job.records, job.query, job.preset, signal)
        if (signal.aborted) return
        next.set(id, { ...job, hits })
      }
      setResults(next)
    }
    // Acknowledge typing first. Further edits cancel this search and invalidate its hits.
    const frame = requestAnimationFrame(() => {
      void run().catch(() => {
        if (!signal.aborted) onError('正文搜索失败，请重新输入关键词。')
      })
    })
    return () => {
      controller.abort()
      cancelAnimationFrame(frame)
    }
  }, [completed, jobs, onError, results])

  return { completed, jobs }
}
