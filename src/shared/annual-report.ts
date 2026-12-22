import type { ModuleRecord, SessionRecord } from './types'
import { playDay, type Stats } from './insights'
import { safeExcerpt } from './reading-state'
import type { ReportImage } from './image-layout'

type ModulePreview = ReportImage['modules'][number] & { tableSessions?: number }
export type AnnualPreview = Omit<ReportImage, 'modules'> & { modules: ModulePreview[] }

export function reportSessionLabel(row: ModulePreview) {
  return row.tableSessions === undefined
    ? row.sessions + ' 场'
    : '个人 ' + row.sessions + ' 场 / 全桌 ' + row.tableSessions + ' 场'
}

/** Only the preview compares attendance. Exports retain the single count for the selected scope. */
export function reportForImage(report: AnnualPreview): ReportImage {
  if (!report.personal) return report
  return {
    ...report,
    modules: report.modules.map(({ name, status, sessions, characters, words }) => ({
      name,
      status,
      sessions,
      characters,
      ...(words === undefined ? {} : { words })
    }))
  }
}

export function reportScope(modules: ModuleRecord[], records: SessionRecord[], selection?: string[]) {
  const selected = selection && new Set(selection)
  const started = modules.filter((m) => m.playStatus === 'running' || m.playStatus === 'finished')
  const available = new Set(started.filter((m) => !selected || selected.has(m.id)).map((m) => m.id))
  const entries = records.filter((row) => available.has(row.moduleId))
  const years = Array.from(new Set(entries.map((row) => playDay(row).slice(0, 4)).filter(Boolean)))
    .sort()
    .reverse()
  return { started, entries, years }
}

export function annualReport(
  modules: ModuleRecord[],
  entries: SessionRecord[],
  year: string,
  stats: Stats,
  selected?: ReadonlyMap<string, string[]>,
  tableSessions?: ReadonlyMap<string, number>,
  words?: ReadonlyMap<string, number>
): AnnualPreview {
  const counts = new Map<string, number>()
  const months = new Map<string, number>()
  const active = new Set(modules.filter((m) => m.playStatus !== 'not_started').map((m) => m.id))
  for (const row of entries) {
    const month = playDay(row).slice(0, 7)
    if (!active.has(row.moduleId) || (year && !month.startsWith(year))) continue
    if (month) months.set(month, (months.get(month) ?? 0) + 1)
    counts.set(row.moduleId, (counts.get(row.moduleId) ?? 0) + 1)
  }
  const peak = [...months].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  const most = selected ? undefined : [...stats.people].sort((a, b) => b[1] - a[1])[0]
  return {
    year,
    ...(words ? { words: [...counts.keys()].reduce((sum, id) => sum + (words.get(id) ?? 0), 0) } : {}),
    modules: modules
      .filter((m) => counts.has(m.id))
      .map((m) => ({
        name: safeExcerpt(m.name),
        status: m.playStatus === 'finished' ? '已结团' : '进行中',
        sessions: counts.get(m.id)!,
        ...(words ? { words: words.get(m.id) ?? 0 } : {}),
        ...(selected
          ? {
              characters: selected.get(m.id)?.map(safeExcerpt) ?? [],
              tableSessions: tableSessions?.get(m.id)
            }
          : {})
      })),
    ...(selected ? { personal: true } : {}),
    total: stats.total,
    d100: stats.d100,
    normalSuccess: stats.normalSuccess,
    normalFailure: stats.normalFailure,
    success: stats.success,
    failure: stats.failure,
    peak: peak ? peak[0] + ' · ' + peak[1] + ' 场' : '',
    person: most ? safeExcerpt(most[0]) + ' · ' + most[1] + ' 条' : ''
  }
}
