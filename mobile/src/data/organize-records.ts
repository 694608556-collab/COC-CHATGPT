import type { MobileSnapshot } from './types'
import type { Edit } from './edit'
import { applyEdit } from './edit'
import type { SessionRecord } from '../../../src/shared/types'
import {
  applyLogAction,
  hasLogEdits,
  moveLog,
  prepareManual,
  reconcileLog,
  type LogAction,
  type ManualFormat
} from '../../../src/shared/logbook'

/** 只向整理逻辑传入目标模组，提交时保留整库及全部关联。 */
export function organizeRecords(
  snapshot: MobileSnapshot,
  moduleId: string,
  recordId: string,
  action: LogAction
): MobileSnapshot {
  const moduleRows = snapshot.records.filter((row) => row.moduleId === moduleId)
  if (
    !snapshot.modules.some((m) => m.id === moduleId) ||
    (recordId && !moduleRows.some((row) => row.id === recordId))
  )
    throw new Error('场次或所属模组已变化，请重新打开。')
  const rows = applyLogAction(moduleRows, recordId, action)
  const updates = new Map<string, SessionRecord>()
  const updatedAt = new Date().toISOString()
  for (const [i, row] of rows.entries()) {
    if (row !== moduleRows[i]) updates.set(row.id, { ...row, updatedAt })
  }
  return { ...snapshot, records: snapshot.records.map((row) => updates.get(row.id) ?? row) }
}

/** 移动有正文的场次时先解除旧模组称呼。只改场次名称时完整保留原整理结果。 */
export async function prepareStructuredEdit(
  current: MobileSnapshot,
  draft: Extract<Edit, { kind: 'record' }>,
  format?: ManualFormat,
  names?: string[]
): Promise<MobileSnapshot> {
  const old = current.records.find((row) => row.id === draft.value.id)
  if (
    old?.sourceType === 'manual' &&
    hasLogEdits(old) &&
    (format !== undefined || old.manualContent !== draft.value.manualContent)
  ) {
    throw new Error(
      '本场有本地修改。请双击发言编辑。若要替换原始正文，请先备份并在「正文整理」中恢复原始正文。'
    )
  }
  const next = await applyEdit(current, draft)
  const prepared = next.records.find((row) => row.id === draft.value.id)!
  const moduleRows = current.records.filter((row) => row.moduleId === prepared.moduleId)
  let updated = prepared
  if (
    prepared.sourceType === 'manual' &&
    (old?.sourceType !== 'manual' || old.manualContent !== prepared.manualContent || format !== undefined)
  ) {
    const parsed = prepareManual({ ...prepared, rawContent: undefined }, format ?? 'auto', names)
    updated = parsed.rawContent ? reconcileLog(parsed, undefined, moduleRows) : parsed
  } else if (old && old.moduleId !== prepared.moduleId && prepared.rawContent) {
    updated = moveLog(prepared, old, moduleRows)
  }
  return { ...next, records: next.records.map((row) => (row.id === updated.id ? updated : row)) }
}
