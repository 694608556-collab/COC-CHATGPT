import { readTravel, revisions, mergeLibrary, storedModuleIds } from '../shared/transfer'
import {
  applyLogAction, hasLogEdits, prepareManual, reconcileLog, type LogAction, type ManualFormat
} from '../shared/logbook'
import { editBodyText } from '../shared/body-text-edit'
import { randomUUID } from 'node:crypto'
import type { WorkspaceUpdate } from '../shared/workspace-view'
import type { StatementSync } from 'node:sqlite'
import type {
  AppSettings,
  AppSnapshot,
  ArchiveEntry,
  CharacterData,
  ModulePlayStatus,
  ModuleResource,
  ModuleResourceKind,
  NoteImage,
  NoteRecord,
  ModuleRecord,
  ParticipantPair,
  SessionRecord,
  SettingsPatch
} from '../shared/types'
import { DEFAULT_FILTER_PRESET, UNASSIGNED_GROUP } from '../shared/types'
import { readingPreset } from '../shared/reading-preset'
import { AppError } from '../shared/errors'
import { parseDateFromText, parseSeaLogUrl } from '../shared/sea-log'
import { calculateDerived, convertCharacterEdition, createEmptyCharacter } from '../shared/coc-rules'
import { sessionNameFor, sessionNumberFromName } from '../shared/session-number'
import { realignRecordSequences } from './database'
import type { AppDatabase } from './database'
import { TableImportService } from './table-import-service'

function now(): string {
  return new Date().toISOString()
}

function nextRecordVersion(previous: string): string {
  const last = Date.parse(previous)
  return new Date(Number.isFinite(last) ? Math.max(Date.now(), last + 1) : Date.now()).toISOString()
}

export function recordConflict(): AppError {
  return new AppError('MESSAGE_CONFLICT', 'DATA', '数据已变化，请取消后重新打开正文。')
}

function prepareLog<T>(derive: () => T): T {
  try {
    return derive()
  } catch (error) {
    throw new AppError('LOG_CHANGE_REJECTED', 'DATA',
      error instanceof Error ? error.message : '无法完成正文整理，已保留原始记录。')
  }
}

function today(): string {
  const date = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function cleanKps(values: string[]): string[] {
  return values.map((value) => value.trim()).filter(Boolean)
}

function cleanPairs(values: ParticipantPair[]): ParticipantPair[] {
  return values
    .map((pair) => ({ pc: pair.pc.trim(), pl: pair.pl.trim(), characterId: pair.characterId }))
    .filter((pair) => pair.pc || pair.pl || pair.characterId)
}

function normalizeCharacter(value: CharacterData, validIds?: Set<string>): CharacterData {
  const moduleIds = [...new Set(storedModuleIds(value).filter((id) => id && (!validIds || validIds.has(id))))]
  return { ...value, moduleIds, moduleId: moduleIds[0] }
}

function rowToNote(row: Record<string, unknown>): NoteRecord {
  return {
    id: String(row.id),
    moduleName: String(row.module_name ?? ''),
    content: String(row.content ?? ''),
    images: parseJson<NoteImage[]>(row.images_json, []),
    noteDate: String(row.note_date),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

const RESOURCE_KINDS: ModuleResourceKind[] = ['mindmap', 'link', 'file']

/** 老库或备份里可能出现未知 kind，兜底成 file 免得界面拿到非法值 */
function normalizeResourceKind(value: unknown): ModuleResourceKind {
  const text = String(value ?? '')
  return (RESOURCE_KINDS as string[]).includes(text) ? (text as ModuleResourceKind) : 'file'
}

function rowToResource(row: Record<string, unknown>): ModuleResource {
  return {
    id: String(row.id),
    // 0.7.0 起允许为空：未归属任何模组的资料
    moduleId: row.module_id ? String(row.module_id) : undefined,
    kind: normalizeResourceKind(row.kind),
    title: String(row.title ?? ''),
    path: row.path ? String(row.path) : undefined,
    url: row.url ? String(row.url) : undefined,
    note: row.note ? String(row.note) : undefined,
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

function rowToModule(row: Record<string, unknown>): ModuleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    // 老库由 v4 迁移补列，理论上不会为空；仍兜底成 not_started 以免界面崩掉
    playStatus: normalizePlayStatus(row.play_status),
    kps: parseJson(row.kps_json, []),
    pairs: parseJson(row.pairs_json, []),
    order: Number(row.sort_order),
    collapsed: Boolean(row.collapsed),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

function normalizePlayStatus(value: unknown): ModulePlayStatus {
  return value === 'finished' || value === 'running' || value === 'not_started' ? value : 'not_started'
}

/** 跑团状态是必选项：界面强制用户选择，后端再挡一道，避免写入非法值。 */
function assertPlayStatus(value: unknown): ModulePlayStatus {
  if (value === 'finished' || value === 'running' || value === 'not_started') return value
  throw new Error('请选择跑团状态')
}

function rowToRecord(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    moduleId: String(row.module_id),
    name: String(row.name),
    sequenceNo: Number(row.sequence_no),
    link: row.link ? String(row.link) : undefined,
    sourceType: row.source_type as SessionRecord['sourceType'],
    status: row.status as SessionRecord['status'],
    previousStatus: row.previous_status
      ? (row.previous_status as SessionRecord['previousStatus'])
      : undefined,
    playDate: row.play_date ? String(row.play_date) : undefined,
    dateSource: row.date_source as SessionRecord['dateSource'],
    fetchedAt: row.fetched_at ? String(row.fetched_at) : undefined,
    rawContent: parseJson(row.raw_json, undefined),
    manualContent: row.manual_content == null ? undefined : String(row.manual_content),
    cacheSourceUrl: row.cache_source_url ? String(row.cache_source_url) : undefined,
    lastError: row.last_error ? String(row.last_error) : undefined,
    order: Number(row.sort_order),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

function defaultSettings(archiveDirectory: string): AppSettings {
  return {
    theme: 'light',
    archiveDirectory,
    filterPreset: { ...DEFAULT_FILTER_PRESET, hideEmpty: true, hideStickers: false },
    autoBackup: { enabled: true, interval: 'idle', retention: 10 }
  }
}

export class AppRepository {
  readonly tables: TableImportService
  private readonly connection

  constructor(
    private readonly database: AppDatabase,
    private readonly fallbackArchiveDirectory: string
  ) {
    this.connection = database.connection
    this.tables = new TableImportService(database, this)
    // A backup reader must never modify settings, reconcile groups or run migrations.
    if (database.readOnly) return
    this.ensureSettings()
    // 老库、从备份恢复的库、或被外部工具改过的库，都可能留下「分组既有资料
    // 又被标记为已移除」这种不一致状态。启动时纠正一次，否则那个分组是
    // 「靠例外规则才显示」的，资料一被拖走就会突然消失。
    this.reconcileResourceGroups()
  }

  /**
   * 0.7.2：纠正「分组既有资料、又被标记为已移除」的不一致状态。
   *
   * 背景（用户反馈）：把 A 分组的资料全部拖到 B 分组后，A 分组直接消失了。
   * 根因是两条规则打架——0.7.1 起「已移除」标记只对空分组生效，有资料的分组
   * 靠例外规则显示；而 A 身上还留着旧的已移除标记，于是它是「靠例外才显示」的，
   * 资料一被拖走，例外失效，分组立刻消失。
   *
   * 规则：一个分组只要有资料，就说明用户还在用它，其「已移除」标记应当被
   * 永久清掉；此后即使资料被拖空，它也照常作为空分组显示。
   * 真正空着的分组仍保留标记，否则用户删掉的分组会自己冒出来。
   *
   * 同时清掉指向「已不存在的模组」的标记，避免列表里堆积无效项。
   */
  reconcileResourceGroups(): AppSettings {
    const current = this.getSettings()
    const hidden = current.hiddenResourceGroups ?? []
    // 0.7.7：**旧字段也必须一起清**，否则这里白清。
    //
    // 0.7.0 用 hiddenResourceModules 存「已移除的分组」，0.7.1 改名成
    // hiddenResourceGroups，读取时（见 getSettings）会把旧字段合并进来，
    // 免得升级后用户删过的分组复活。但清理逻辑此前只更新新字段：
    // 旧字段里的条目每次读取又被合并回来，于是标记永远清不掉，
    // 那个分组始终「靠有资料这条例外才显示」，资料一被拖空就消失
    // ——正是用户反复反馈的「A 模组条目直接消失」。
    const legacy = current.hiddenResourceModules ?? []
    const retained = current.retainedResourceGroups ?? []
    if (!hidden.length && !legacy.length && !retained.length) return current
    const known = new Set(
      this.connection
        .prepare('SELECT id FROM modules')
        .all()
        .map((row) => String((row as Record<string, unknown>).id))
    )
    // 仍有资料的模组分组
    const occupied = new Set(
      this.connection
        .prepare('SELECT DISTINCT module_id FROM module_resources WHERE module_id IS NOT NULL')
        .all()
        .map((row) => String((row as Record<string, unknown>).module_id))
    )
    const hasUnassigned = Boolean(
      this.connection
        .prepare('SELECT 1 AS present FROM module_resources WHERE module_id IS NULL LIMIT 1')
        .get()
    )
    const keep = (key: string): boolean => {
      // 指向已不存在的模组 → 清掉
      if (key !== UNASSIGNED_GROUP && !known.has(key)) return false
      // 未归属分组：有未归属资料就清掉标记
      if (key === UNASSIGNED_GROUP) return !hasUnassigned
      // 模组分组：有资料就清掉标记
      return !occupied.has(key)
    }
    const next = hidden.filter(keep)
    // 旧字段同样按新规则过滤一遍：能保留的并入新字段，其余丢弃。
    // 这样历史数据被真正收敛，而不是每次读取再合并回来。
    const legacyKept = legacy.filter((key) => keep(key) && !next.includes(key))
    const merged = [...next, ...legacyKept]
    const removed = new Set(merged)
    const empty = retained.filter((id) => keep(id) && !removed.has(id))
    if (
      merged.length === hidden.length &&
      empty.length === retained.length &&
      legacy.length === 0 &&
      merged.every((key, index) => key === hidden[index])
    ) {
      return current
    }
    // 一次性把旧字段清空，避免它继续把已清除的标记带回来
    return this.updateSettings({
      hiddenResourceGroups: merged,
      hiddenResourceModules: [],
      retainedResourceGroups: empty
    })
  }

  snapshot(): AppSnapshot {
    const records = this.connection
      .prepare('SELECT * FROM records ORDER BY module_id, sort_order')
      .all()
      .map((row) => rowToRecord(row as Record<string, unknown>))
    return this.withRecords(records)
  }

  private lastView?: { cursor: string; dataVersion: number }

  /**
   * Temporary triggers belong to this connection. Dirty IDs roll back with their SQL
   * writes and also cover replacement and backup restore with unchanged timestamps.
   * A reload, missed response, or commit by a different connection sends all bodies.
   */
  workspaceView(previous?: string): WorkspaceUpdate {
    if (!this.lastView) {
      this.connection.exec(`
        CREATE TEMP TABLE IF NOT EXISTS coc_view_changes (id TEXT PRIMARY KEY);
        CREATE TEMP TRIGGER IF NOT EXISTS coc_view_insert AFTER INSERT ON main.records BEGIN
          INSERT INTO coc_view_changes VALUES(NEW.id) ON CONFLICT(id) DO NOTHING;
        END;
        CREATE TEMP TRIGGER IF NOT EXISTS coc_view_update
        AFTER UPDATE OF id,raw_json,manual_content ON main.records BEGIN
          INSERT INTO coc_view_changes VALUES(NEW.id) ON CONFLICT(id) DO NOTHING;
        END;
      `)
    }
    this.connection.exec('SAVEPOINT coc_workspace_view')
    try {
      const dataVersion = Number(this.connection.prepare('PRAGMA main.data_version').get()?.data_version)
      const reuse = this.lastView && previous === this.lastView.cursor && dataVersion === this.lastView.dataVersion
      const records = this.connection.prepare(`
        SELECT id, module_id, name, sequence_no, link, source_type, status, previous_status,
               play_date, date_source, fetched_at, cache_source_url, last_error, sort_order, created_at, updated_at
        FROM records ORDER BY module_id, sort_order
      `).all().map(rowToRecord)
      const bodies = this.connection.prepare(reuse
        ? 'SELECT id, raw_json, manual_content FROM records WHERE id IN (SELECT id FROM temp.coc_view_changes)'
        : 'SELECT id, raw_json, manual_content FROM records'
      ).all().map((row) => ({
        id: String(row.id),
        rawJson: typeof row.raw_json === 'string' ? row.raw_json : undefined,
        manualContent: row.manual_content == null ? undefined : String(row.manual_content)
      }))
      const headers = this.withRecords(records)
      const cursor = randomUUID()
      this.connection.exec('DELETE FROM temp.coc_view_changes; RELEASE coc_workspace_view')
      this.lastView = { cursor, dataVersion }
      return { cursor, previous: reuse ? previous : undefined, headers, bodies }
    } catch (error) {
      this.connection.exec('ROLLBACK TO coc_workspace_view; RELEASE coc_workspace_view')
      throw error
    }
  }

  private withRecords(records: SessionRecord[]): AppSnapshot {
    const modules = this.connection
      .prepare('SELECT * FROM modules ORDER BY sort_order')
      .all()
      .map((row) => rowToModule(row as Record<string, unknown>))
    // Older versions cleared module_id but left stale IDs in the character JSON.
    const existingIds = new Set(modules.map(m => m.id))
    const characters = this.connection
      .prepare('SELECT data_json FROM characters ORDER BY created_at')
      .all()
      .map((row) =>
        normalizeCharacter(parseJson((row as Record<string, unknown>).data_json, {} as CharacterData), existingIds)
      )
    const archiveEntries = this.connection
      .prepare('SELECT * FROM archive_entries ORDER BY created_at')
      .all()
      .map((raw) => {
        const row = raw as Record<string, unknown>
        return {
          id: String(row.id),
          ownerType: row.owner_type as ArchiveEntry['ownerType'],
          ownerId: String(row.owner_id),
          path: String(row.path),
          format: String(row.format),
          size: Number(row.size),
          hash: row.hash ? String(row.hash) : undefined,
          exists: Boolean(row.exists_flag),
          createdAt: String(row.created_at)
        }
      })
    const notes = this.listNotes()
    const resources = this.listResources()
    const importMappings = this.connection
      .prepare('SELECT data_json FROM import_mappings ORDER BY created_at')
      .all()
      .map((row) => parseJson((row as Record<string, unknown>).data_json, {}))
    return {
      schemaVersion: 2,
      exportedAt: now(),
      modules,
      records,
      characters,
      notes,
      settings: this.getSettings(),
      importMappings,
      archiveEntries,
      resources
    }
  }

  getSettings(): AppSettings {
    const row = this.connection.prepare('SELECT data_json FROM settings WHERE id = 1').get() as
      | { data_json?: string }
      | undefined
    const settings = parseJson(row?.data_json, defaultSettings(this.fallbackArchiveDirectory))
    settings.filterPreset = readingPreset({ ...DEFAULT_FILTER_PRESET, hideEmpty: true, ...settings.filterPreset })
    // 此字段只保存模组键。旧备份没有它，未归属分组仍由原有的隐藏列表决定。
    if (settings.retainedResourceGroups !== undefined) {
      const ids = Array.isArray(settings.retainedResourceGroups) ? settings.retainedResourceGroups : []
      settings.retainedResourceGroups = [...new Set(ids.filter(
        (id) => typeof id === 'string' && id.trim() && id !== UNASSIGNED_GROUP
      ))]
    }
    /**
     * 0.7.0 用 hiddenResourceModules 存「已移除的分组」，0.7.1 改名为
     * hiddenResourceGroups（因为未归属分组没有模组 id，也要能记进来）。
     * 读取时把旧字段合并过来，否则升级后用户此前删掉的分组会全部复活。
     *
     * 0.7.7：合并后**必须把旧字段清掉**，否则它会把已经移除的条目一次次带回来
     * ——reconcileResourceGroups 只更新新字段，旧字段里的条目下次读取又被合并，
     * 于是「有资料的分组」永远清不掉「已移除」标记，它只是靠例外规则显示，
     * 资料一被拖空就消失（用户反复反馈的「A 模组条目直接消失」）。
     */
    const merged = [
      ...new Set([...(settings.hiddenResourceGroups ?? []), ...(settings.hiddenResourceModules ?? [])])
    ]
    const legacyStillPresent = (settings.hiddenResourceModules ?? []).length > 0
    if (legacyStillPresent) {
      // 顺手收敛一次：把合并结果写进新字段、清空旧字段。
      // 之后每次读取都只走新字段，不会再被旧数据干扰。
      const next: AppSettings = {
        ...settings,
        hiddenResourceGroups: merged,
        hiddenResourceModules: []
      }
      // Read-only backup connections see the merged fields without migrating the live database.
      if (!this.database.readOnly) {
        this.connection
          .prepare('UPDATE settings SET data_json = ?, updated_at = ? WHERE id = 1')
          .run(JSON.stringify(next), now())
      }
      return next
    }
    return { ...settings, hiddenResourceGroups: merged }
  }

  updateSettings(patch: SettingsPatch): AppSettings {
    const current = this.getSettings()
    const next: AppSettings = {
      ...current,
      ...patch,
      filterPreset: readingPreset(current.filterPreset, patch.filterPreset),
      autoBackup: { ...current.autoBackup, ...patch.autoBackup }
    }
    this.connection
      .prepare('UPDATE settings SET data_json = ?, updated_at = ? WHERE id = 1')
      .run(JSON.stringify(next), now())
    return next
  }

  /**
   * 0.7.0：把一个分组从「资料汇总」页移除。
   *
   * 只记一条「已移除」标记，不动模组本身——场次、角色卡、跑团记录页全都不受影响。
   * 之所以要记，是因为分组是从模组列表实时算出来的，不记的话刷新后又会冒出来。
   *
   * 0.7.1：除了模组 id，也接受 UNASSIGNED_GROUP 哨兵，这样「未归属模组」
   * 分组同样能被真正删掉（0.7.0 时它没有 id，删了记不下来，刷新即复活）。
   *
   * 0.7.2：分组还有资料时【拒绝】记标记。
   *
   * 背景（用户反馈「把 A 的资料全拖到 B 后，A 条目直接消失了」）：
   * 界面上的「连分组一起删」是先删资料再记标记，所以正常操作不会留下
   * 「有资料还被标记」的状态。但数据可能来自备份恢复或直接改库，
   * 这种不一致状态下的分组是「靠例外规则才显示」的，资料一被拖走就会
   * 突然消失。这里从源头拒绝，配合构造函数的 reconcile 一起兜住。
   */
  hideResourceGroup(moduleId: string): AppSettings {
    const current = this.getSettings()
    // 还有资料的分组不允许被标记为已移除：否则它只是「靠例外显示」，
    // 资料一被拖走就会凭空消失。
    if (this.groupHasResources(moduleId)) return current
    const hidden = new Set(current.hiddenResourceGroups ?? [])
    hidden.add(moduleId)
    return this.updateSettings({
      hiddenResourceGroups: [...hidden],
      retainedResourceGroups: current.retainedResourceGroups?.filter((id) => id !== moduleId)
    })
  }

  /** 某个分组名下是否还有资料（未归属分组用 UNASSIGNED_GROUP 判断） */
  private groupHasResources(groupKey: string): boolean {
    const row =
      groupKey === UNASSIGNED_GROUP
        ? this.connection
            .prepare('SELECT 1 AS present FROM module_resources WHERE module_id IS NULL LIMIT 1')
            .get()
        : this.connection
            .prepare('SELECT 1 AS present FROM module_resources WHERE module_id = ? LIMIT 1')
            .get(groupKey)
    return Boolean(row)
  }

  /** 0.7.0：把资料归属到这个分组时，取消它的「已移除」标记，让分组重新出现。 */
  showResourceGroup(moduleId: string): AppSettings {
    const current = this.getSettings()
    const hidden = (current.hiddenResourceGroups ?? []).filter((id) => id !== moduleId)
    const retained = current.retainedResourceGroups?.filter((id) => id !== moduleId)
    if (hidden.length === current.hiddenResourceGroups?.length &&
        retained?.length === current.retainedResourceGroups?.length) return current
    return this.updateSettings({ hiddenResourceGroups: hidden, retainedResourceGroups: retained })
  }

  /** 仅当最后一条资料离开时保留空分组，和资料写入处于同一事务。 */
  private retainEmptiedGroup(moduleId: string | undefined): void {
    if (!moduleId || this.groupHasResources(moduleId)) return
    const current = this.getSettings()
    const retained = new Set(current.retainedResourceGroups ?? [])
    retained.add(moduleId)
    this.updateSettings({
      retainedResourceGroups: [...retained],
      hiddenResourceGroups: current.hiddenResourceGroups?.filter((id) => id !== moduleId)
    })
  }

  createModule(input: {
    name: string
    playStatus: ModulePlayStatus
    kps?: string[]
    pairs?: ParticipantPair[]
  }): ModuleRecord {
    const name = input.name.trim()
    if (!name) throw new Error('模组名不能为空')
    const playStatus = assertPlayStatus(input.playStatus)
    const existing = this.connection.prepare('SELECT id FROM modules WHERE lower(name) = lower(?)').get(name)
    if (existing) throw new Error('已有同名模组')
    const id = randomUUID()
    const timestamp = now()
    const order = Number(
      (
        this.connection.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM modules').get() as {
          next: number
        }
      ).next
    )
    this.database.transaction(() => {
      this.connection
        .prepare(
          'INSERT INTO modules (id,name,play_status,kps_json,pairs_json,sort_order,collapsed,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?)'
        )
        .run(
          id,
          name,
          playStatus,
          JSON.stringify(cleanKps(input.kps ?? [])),
          JSON.stringify(cleanPairs(input.pairs ?? [])),
          order,
          timestamp,
          timestamp
        )
      this.connection.prepare('INSERT INTO module_sequences (module_id, maximum) VALUES (?, 0)').run(id)
    })
    return this.getModule(id)
  }

  updateModule(
    id: string,
    patch: {
      name?: string
      playStatus?: ModulePlayStatus
      kps?: string[]
      pairs?: ParticipantPair[]
      collapsed?: boolean
    }
  ): ModuleRecord {
    const current = this.getModule(id)
    const name = patch.name === undefined ? current.name : patch.name.trim()
    if (!name) throw new Error('模组名不能为空')
    const playStatus =
      patch.playStatus === undefined ? current.playStatus : assertPlayStatus(patch.playStatus)
    const duplicate = this.connection
      .prepare('SELECT id FROM modules WHERE lower(name) = lower(?) AND id <> ?')
      .get(name, id)
    if (duplicate) throw new Error('已有同名模组')
    this.connection
      .prepare(
        'UPDATE modules SET name=?, play_status=?, kps_json=?, pairs_json=?, collapsed=?, updated_at=? WHERE id=?'
      )
      .run(
        name,
        playStatus,
        JSON.stringify(patch.kps ? cleanKps(patch.kps) : current.kps),
        JSON.stringify(patch.pairs ? cleanPairs(patch.pairs) : current.pairs),
        patch.collapsed === undefined ? Number(current.collapsed) : Number(patch.collapsed),
        now(),
        id
      )
    return this.getModule(id)
  }

  deleteModule(id: string): void {
    this.database.transaction(() => {
      const live = this.liveModuleIds()
      live.delete(id)
      for (const row of this.connection.prepare('SELECT data_json FROM characters').all()) {
        const current = JSON.parse(String(row.data_json)) as CharacterData
        if (current.moduleId !== id && !current.moduleIds?.includes(id)) continue
        const retained = normalizeCharacter(current, live)
        this.writeCharacter({ ...retained, updatedAt: nextRecordVersion(current.updatedAt) })
      }
      this.connection.prepare('DELETE FROM modules WHERE id = ?').run(id)
      this.compactOrders('modules', 'sort_order')
      this.reconcileResourceGroups()
    })
  }

  moveModule(id: string, direction: -1 | 1): void {
    this.moveRow('modules', id, direction)
  }

  createRecord(input: {
    moduleId: string
    name?: string
    link?: string
    manualContent?: string
    manualFormat?: ManualFormat
    manualNames?: string[]
    playDate?: string
    sequenceNo?: number
    status?: SessionRecord['status']
    fetchedAt?: string
  }): SessionRecord {
    const module = this.getModule(input.moduleId)
    const timestamp = now()
    const id = randomUUID()
    return this.database.transaction(() => {
      const sequenceRow = this.connection
        .prepare('SELECT maximum FROM module_sequences WHERE module_id = ?')
        .get(input.moduleId) as { maximum: number }
      const storedMaximum = Number(sequenceRow.maximum)
      const usedRows = this.connection
        .prepare('SELECT sequence_no FROM records WHERE module_id = ?')
        .all(input.moduleId) as Array<{ sequence_no: number }>
      const usedNumbers = new Set(usedRows.map((row) => Number(row.sequence_no)))
      // 默认接续现存场次的最大编号。0.6.2 起不再参考 module_sequences 的历史最大值：
      // 删除末尾场次不会留下空缺，界面不会弹出编号选择窗口，历史最大值会让编号
      // 凭空跳到“第 17 场”这类从未存在过的号段。删除场次造成的中间空缺仍由界面
      // 提示用户主动选择是否填补。
      const largestUsed = usedRows.reduce((value, row) => Math.max(value, Number(row.sequence_no)), 0)
      let sequenceNo: number
      if (input.sequenceNo !== undefined && input.sequenceNo !== null) {
        const requested = Number(input.sequenceNo)
        if (!Number.isInteger(requested) || requested < 1) throw new Error('场次编号必须是大于 0 的整数')
        if (requested > 9999) throw new Error('场次编号不能超过 9999')
        if (usedNumbers.has(requested)) throw new Error(`第 ${requested} 场已存在，请选择其他编号`)
        sequenceNo = requested
      } else {
        // 0.6.6：名称里的“第 N 场”优先于“接续最大编号”。导入表格带进来的场次名
        // 已经写明了它是第几场，编号必须跟着名称走，否则名称连续、编号却有空洞，
        // 界面就会误判“编号缺失”并弹出选择窗口。名称没写编号（用户自己起的名）
        // 或该编号已被占用时，才退回接续最大编号。
        const named = sessionNumberFromName(input.name)
        sequenceNo = named !== undefined && !usedNumbers.has(named) ? named : largestUsed + 1
      }
      const nextMaximum = Math.max(storedMaximum, sequenceNo)
      this.connection
        .prepare('UPDATE module_sequences SET maximum = ? WHERE module_id = ?')
        .run(nextMaximum, input.moduleId)
      const order = Number(
        (
          this.connection
            .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM records WHERE module_id = ?')
            .get(input.moduleId) as { next: number }
        ).next
      )
      const manualContent = input.manualContent?.trim() ? input.manualContent : undefined
      const link = input.link?.trim() || undefined
      if (link) parseSeaLogUrl(link)
      const sourceType = manualContent ? 'manual' : 'online'
      // 0.6.2 起导入不再采信表格里的历史状态：链接必须重新检测才能抓取正文。
      // 手动记录始终为 manual，其余情况默认 pending。
      const status = manualContent ? 'manual' : (input.status ?? 'pending')
      const parsedDate = !input.playDate && manualContent ? parseDateFromText(manualContent) : undefined
      const playDate = input.playDate || parsedDate
      const dateSource = input.playDate ? 'manual' : parsedDate ? 'parsed' : 'none'
      const fetchedAt = input.fetchedAt?.trim() || undefined
      const name = input.name?.trim() || sessionNameFor(module.name, sequenceNo)
      this.connection
        .prepare(
          `INSERT INTO records (id,module_id,name,sequence_no,link,source_type,status,play_date,date_source,fetched_at,manual_content,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          input.moduleId,
          name,
          sequenceNo,
          link ?? null,
          sourceType,
          status,
          playDate ?? null,
          dateSource,
          fetchedAt ?? null,
          manualContent ?? null,
          order,
          timestamp,
          timestamp
        )
      const record = this.getRecord(id)
      if (!manualContent) return record
      const prepared = this.prepareManualRecord(record, input.manualFormat, input.manualNames)
      if (!prepared.rawContent) return record
      this.connection.prepare('UPDATE records SET raw_json=? WHERE id=?').run(JSON.stringify(prepared.rawContent), id)
      return this.getRecord(id)
    })
  }

  /**
   * 同一模组内该编号是否已被别的场次占用。改名推导编号时用来避让，
   * 编号是模组内唯一的，撞号时宁可保留原编号也不能写重复值。
   */
  private sequenceNumberTaken(moduleId: string, sequenceNo: number, excludingId: string): boolean {
    const row = this.connection
      .prepare('SELECT 1 AS found FROM records WHERE module_id=? AND sequence_no=? AND id<>? LIMIT 1')
      .get(moduleId, sequenceNo, excludingId) as { found?: number } | undefined
    return Boolean(row?.found)
  }

  /**
   * 在当前数据库版本上修改一条消息，保留完整正文及场次元数据。
   * @param id 场次ID。
   * @param messageId 消息稳定ID。
   * @param text 完整新正文。
   * @param speaker 新团内称呼。
   * @param expectedUpdatedAt 打开编辑草稿时的版本，过期时拒绝写入。
   * @returns 提交后的完整场次。
   */
  editMessage(
    id: string,
    messageId: string,
    text: string,
    speaker: string,
    expectedUpdatedAt: string
  ): SessionRecord {
    return this.database.transaction(() => {
      const current = this.getRecord(id)
      if (current.updatedAt !== expectedUpdatedAt)
        throw new AppError('MESSAGE_CONFLICT', 'DATA', '数据已变化，请取消后重新打开正文。')
      let next: SessionRecord
      try {
        next = editBodyText(current, messageId, text, speaker)
      } catch {
        throw new AppError('MESSAGE_MISSING', 'DATA', '正文已变化，请重新打开后编辑。')
      }
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString()
      this.connection
        .prepare('UPDATE records SET raw_json=?,manual_content=?,updated_at=? WHERE id=?')
        .run(
          next.rawContent ? JSON.stringify(next.rawContent) : null,
          next.manualContent ?? null,
          updatedAt,
          id
        )
      return this.getRecord(id)
    })
  }

  /** 只有携带本地整理信息的场次才需要为新增记录提供模组称呼。 */
  private aliasSources(moduleId: string): SessionRecord[] {
    return this.connection
      .prepare("SELECT * FROM records WHERE module_id=? AND instr(raw_json, '__logbook110')>0 ORDER BY sort_order")
      .all(moduleId)
      .map((row) => rowToRecord(row as Record<string, unknown>))
  }

  private prepareManualRecord(record: SessionRecord, format?: ManualFormat, names?: string[]): SessionRecord {
    const prepared = prepareLog(() => prepareManual(record, format, names))
    if (!prepared.rawContent) return prepared
    return prepareLog(() => reconcileLog(prepared, undefined, this.aliasSources(record.moduleId)))
  }

  /** 仅在完整的同模组版本集上执行用户确认的命令。单条和跨场操作走同一事务。 */
  organize(
    moduleId: string,
    recordId: string | undefined,
    action: LogAction,
    versions: Array<Pick<SessionRecord, 'id' | 'updatedAt'>>
  ): SessionRecord[] {
    return this.database.transaction(() => {
      this.getModule(moduleId)
      const records = this.connection.prepare('SELECT * FROM records WHERE module_id=? ORDER BY sort_order')
        .all(moduleId).map((row) => rowToRecord(row as Record<string, unknown>))
      const expected = new Map(versions.map((row) => [row.id, row.updatedAt]))
      if (expected.size !== versions.length || records.length !== expected.size ||
          records.some((row) => row.updatedAt !== expected.get(row.id)) ||
          (recordId ? !expected.has(recordId) :
            action.kind !== 'parse' && !(action.kind === 'rename' && action.scope === 'module')) ||
          (action.kind === 'parse' && action.ids.some((id) => !expected.has(id)))) throw recordConflict()
      const next = prepareLog(() => applyLogAction(records, recordId ?? '', action))
      const changed: SessionRecord[] = []
      const update = this.connection.prepare(
        'UPDATE records SET raw_json=?,manual_content=?,updated_at=? WHERE id=? AND module_id=? AND updated_at=?'
      )
      if (next.length !== records.length) throw recordConflict()
      for (const [index, record] of next.entries()) {
        const previous = records[index]!
        if (record === previous) continue
        if (previous.id !== record.id || record.moduleId !== moduleId) throw recordConflict()
        const version = nextRecordVersion(previous.updatedAt)
        const result = update.run(record.rawContent ? JSON.stringify(record.rawContent) : null,
          record.manualContent ?? null, version, record.id, moduleId, previous.updatedAt)
        if (result.changes !== 1) throw recordConflict()
        changed.push(this.getRecord(record.id))
      }
      return changed
    })
  }

  /** The previous version and pending cache digest commit together with the new log.
   * File I/O is staged while rollback is still possible. No body from disk is ever imported here. */
  commitFetchedLog(
    id: string, patch: Parameters<AppRepository['updateRecord']>[1],
    stage: (saved: SessionRecord) => string
  ): SessionRecord {
    return this.database.transaction(() => {
      const before = this.findRecord(id)
      if (!patch.expectedUpdatedAt || before.updatedAt !== patch.expectedUpdatedAt ||
          before.sourceType !== 'online' || !patch.rawContent?.messages.length ||
          patch.cacheSourceUrl !== (patch.link ?? before.link) ||
          patch.rawContent.sourceUrl !== patch.cacheSourceUrl) throw recordConflict()
      const saved = this.updateRecord(id, patch)
      const digest = stage(saved)
      this.queueCache(saved, digest, before)
      return saved
    })
  }

  /** Called only within the transaction writing the associated body.
   * A restore already saves the complete pre-restore library in safety-backups. */
  private queueCache(saved: SessionRecord, digest: string, before?: SessionRecord): void {
    this.connection.exec('CREATE TABLE IF NOT EXISTS pending_log_cache (record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE, revision TEXT NOT NULL, digest TEXT NOT NULL, previous TEXT)')
    this.connection.prepare('INSERT OR REPLACE INTO pending_log_cache(record_id,revision,digest,previous) VALUES(?,?,?,?)')
      .run(saved.id, saved.updatedAt, digest, before?.rawContent ? JSON.stringify(before) : null)
  }

  pendingCaches(): { id: string; revision: string; digest: string }[] {
    if (!this.connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_log_cache'").get()) return []
    return this.connection.prepare('SELECT record_id AS id,revision,digest FROM pending_log_cache').all() as { id: string; revision: string; digest: string }[]
  }

  finishCache(id:string, revision:string):void {
    this.connection.prepare('DELETE FROM pending_log_cache WHERE record_id=? AND revision=?').run(id,revision)
  }

  updateRecord(
    id: string,
    patch: Partial<
      Pick<
        SessionRecord,
        | 'name'
        | 'link'
        | 'manualContent'
        | 'playDate'
        | 'dateSource'
        | 'status'
        | 'rawContent'
        | 'fetchedAt'
        | 'lastError'
        | 'cacheSourceUrl'
      >
    > & { manualFormat?: ManualFormat; manualNames?: string[]; expectedUpdatedAt?: string }
  ): SessionRecord {
    const current = this.getRecord(id)
    if (patch.expectedUpdatedAt !== undefined && patch.expectedUpdatedAt !== current.updatedAt)
      throw recordConflict()
    const link = patch.link === undefined ? current.link : patch.link?.trim() || undefined
    if (link) parseSeaLogUrl(link)
    const linkChanged = patch.link !== undefined && link !== current.link
    const manualContent =
      patch.manualContent === undefined ? current.manualContent : patch.manualContent?.trim() ? patch.manualContent : undefined
    const sourceType = manualContent ? 'manual' : current.sourceType
    const replacing = linkChanged && !!patch.rawContent && patch.cacheSourceUrl === link && patch.status === 'valid'
    const status = manualContent ? 'manual' : linkChanged && !replacing ? 'pending' : (patch.status ?? current.status)
    const changedBody = manualContent !== current.manualContent
    if ((linkChanged || changedBody || patch.manualFormat !== undefined) && hasLogEdits(current)) {
      throw new AppError('LOG_HAS_EDITS', 'DATA', '本场有本地整理记录。请先备份，再到正文整理中恢复原始正文后更换来源。')
    }
    let rawContent = current.rawContent
    if (manualContent && (changedBody || patch.manualFormat !== undefined)) {
      rawContent = this.prepareManualRecord(
        { ...current, rawContent: undefined, manualContent, sourceType: 'manual' },
        patch.manualFormat, patch.manualNames
      ).rawContent
    } else if (changedBody) rawContent = undefined
    else if (patch.rawContent) {
      rawContent = prepareLog(() => reconcileLog(
        { ...current, rawContent: patch.rawContent, link, cacheSourceUrl: patch.cacheSourceUrl },
        current.cacheSourceUrl && current.cacheSourceUrl !== link ? undefined : current,
        this.aliasSources(current.moduleId)
      )).rawContent
    }
    const name = patch.name?.trim() || current.name
    // 0.6.6：改名时编号跟着名称里的“第 N 场”走。导入表格按“场次名”重排编号后，
    // 若只改名称不改编号，两者就会分家，界面随即误判“编号缺失”。名称里没有编号、
    // 或该编号已被同一模组的其他场次占用时，保持原编号不动。
    const named = patch.name === undefined ? undefined : sessionNumberFromName(name)
    const sequenceNo =
      named !== undefined &&
      named !== current.sequenceNo &&
      !this.sequenceNumberTaken(current.moduleId, named, id)
        ? named
        : current.sequenceNo
    this.connection
      .prepare(
        `UPDATE records SET name=?,sequence_no=?,link=?,source_type=?,status=?,previous_status=?,play_date=?,date_source=?,fetched_at=?,raw_json=?,manual_content=?,cache_source_url=?,last_error=?,updated_at=? WHERE id=?`
      )
      .run(
        name,
        sequenceNo,
        link ?? null,
        sourceType,
        status,
        (linkChanged && !replacing) || status === 'fetch_failed'
          ? current.status
          : status === 'valid'
            ? null
            : (current.previousStatus ?? null),
        patch.playDate === undefined ? (patch.dateSource === 'none' ? null : current.playDate ?? null) : patch.playDate || null,
        patch.dateSource ?? current.dateSource,
        patch.fetchedAt === undefined ? (current.fetchedAt ?? null) : (patch.fetchedAt ?? null),
        rawContent ? JSON.stringify(rawContent) : null,
        manualContent ?? null,
        linkChanged && !replacing
          ? (current.cacheSourceUrl ?? null)
          : (patch.cacheSourceUrl ?? current.cacheSourceUrl ?? null),
        status === 'valid'
          ? null
          : patch.lastError === undefined
            ? (current.lastError ?? null)
            : (patch.lastError ?? null),
        nextRecordVersion(current.updatedAt),
        id
      )
    return this.getRecord(id)
  }

  /**
   * 显式清理可丢弃未编辑的临时结果。重导表格只重置检测状态，保留离线正文和来源。
   * 已有本地校订的场次在两条路径中都要保留。
   * 手动正文的场次不会被在线内容覆盖，保持 manual 不变。
   */
  resetRecordProbeState(id: string, preserveBody = false): SessionRecord {
    const current = this.getRecord(id)
    if (current.sourceType === 'manual' || current.manualContent) return current
    if ((preserveBody && current.rawContent?.messages.length) || hasLogEdits(current)) {
      // 重新导入时重置链接状态，保留本地校订，待获取新正文后逐条核对。
      this.connection.prepare(
        "UPDATE records SET status='pending', previous_status=NULL, last_error=NULL, updated_at=? WHERE id=?"
      ).run(nextRecordVersion(current.updatedAt), id)
      return this.getRecord(id)
    }
    this.connection
      .prepare(
        `UPDATE records SET status='pending', previous_status=NULL, raw_json=NULL, fetched_at=NULL, cache_source_url=NULL, last_error=NULL, updated_at=? WHERE id=?`
      )
      .run(nextRecordVersion(current.updatedAt), id)
    return this.getRecord(id)
  }

  /**
   * 0.6.6：导入表格后统一校正一次编号。
   *
   * 导入是按行逐条改名改号的，遇到“两场编号互换”这类情况，逐条处理时目标编号
   * 还被对方占着，谁都动不了。整批改完再统一重排一次就能正确换过来。
   */
  realignModuleSequences(moduleId: string): number {
    this.getModule(moduleId)
    return this.database.transaction(() => realignRecordSequences(this.connection, moduleId))
  }

  deleteRecord(id: string): void {
    const record = this.getRecord(id)
    this.database.transaction(() => {
      this.connection.prepare('DELETE FROM records WHERE id = ?').run(id)
      this.compactRecordOrders(record.moduleId)
    })
  }

  moveRecord(id: string, direction: -1 | 1): void {
    const record = this.getRecord(id)
    this.moveRow('records', id, direction, 'module_id', record.moduleId)
  }

  createCharacter(input: {
    edition: 6 | 7
    moduleId?: string
    moduleIds?: string[]
    name?: string
  } | { draft: CharacterData }): CharacterData {
    return this.database.transaction(() => {
      let character: CharacterData
      if ('draft' in input) {
        // A local draft never owns an existing database id, even when saved
        // as a copy of an older editor. Validate everything before inserting.
        const blank = createEmptyCharacter({ edition: input.draft.edition })
        character = this.prepareCharacter(blank, input.draft)
      } else {
        character = createEmptyCharacter(input)
        for (const moduleId of character.moduleIds) this.getModule(moduleId)
      }
      this.connection
        .prepare(
          'INSERT INTO characters (id,module_id,edition,data_json,created_at,updated_at) VALUES (?,?,?,?,?,?)'
        )
        .run(
          character.id,
          character.moduleIds[0] ?? null,
          character.edition,
          JSON.stringify(character),
          character.createdAt,
          character.updatedAt
        )
      return this.getCharacter(character.id)
    })
  }

  /**
   * 将已补齐的导入草稿原子写为新角色，保留源表当前状态与伤害加值，不覆盖同名旧卡。
   * @param data 编辑器确认的完整角色草稿。
   * @returns 新建并持久保存的角色。
   */
  saveImportedCharacter(data: CharacterData): CharacterData {
    const next = structuredClone(data)
    next.id = randomUUID()
    next.createdAt = now()
    next.updatedAt = next.createdAt
    next.moduleIds = [...new Set(next.moduleIds)]
    for (const moduleId of next.moduleIds) this.getModule(moduleId)
    next.moduleId = next.moduleIds[0]
    next.basic.name = next.basic.name.trim()
    if (!next.basic.name) throw new Error('请填写角色名')
    next.editionSnapshots = { ...next.editionSnapshots, [next.edition]: { ...next.attrs } }
    this.database.transaction(() => {
      this.connection
        .prepare(
          'INSERT INTO characters (id,module_id,edition,data_json,created_at,updated_at) VALUES (?,?,?,?,?,?)'
        )
        .run(
          next.id,
          next.moduleId ?? null,
          next.edition,
          JSON.stringify(next),
          next.createdAt,
          next.updatedAt
        )
    })
    return this.getCharacter(next.id)
  }

  updateCharacter(id: string, nextData: CharacterData, expectedUpdatedAt = nextData.updatedAt): CharacterData {
    // BEGIN IMMEDIATE covers the version check, the card, and the linked PC names.
    return this.database.transaction(() => {
      const current = this.getCharacter(id)
      if (nextData.id !== id || !expectedUpdatedAt || current.updatedAt !== expectedUpdatedAt) {
        throw new AppError(
          'CHARACTER_CONFLICT', 'DATA',
          '角色卡已有更新，未覆盖新版本。草稿已保留，可另存为新卡，或取消后重新打开。'
        )
      }
      const next = this.prepareCharacter(current, nextData)
      this.writeCharacter(next)
      this.syncCharacterLinks(next)
      this.syncCharacterName(id, next.basic.name)
      return this.getCharacter(id)
    })
  }

  private prepareCharacter(current: CharacterData, nextData: CharacterData): CharacterData {
    const next = structuredClone(nextData)
    next.id = current.id
    next.moduleIds = [...new Set(next.moduleIds ?? current.moduleIds ?? [])].filter(Boolean)
    for (const moduleId of next.moduleIds) {
      if (!this.connection.prepare('SELECT 1 FROM modules WHERE id=?').get(moduleId)) {
        throw new AppError('CARD_MODULE_CHANGED','VALIDATION','关联的模组已不存在，请重新选择模组后保存。')
      }
    }
    next.moduleId = next.moduleIds[0]
    next.createdAt = current.createdAt
    next.updatedAt = nextRecordVersion(current.updatedAt)
    next.basic.name = next.basic.name.trim()
    next.basic.occupation = next.basic.occupation.trim()
    next.editionSnapshots = { ...next.editionSnapshots, [next.edition]: { ...next.attrs } }
    const limits = calculateDerived(next.edition, next.attrs, next.derived.luck7 ?? 50)
    // 导入时保留的当前值和自定义伤害加值不应因修改归属、姓名或技能而丢失。
    // 仅在版次、对应属性或当前值变化时重新校验各项。
    const editionChanged = next.edition !== current.edition
    const sizeChanged = next.attrs.SIZ !== current.attrs.SIZ
    const powerChanged = editionChanged || next.attrs.POW !== current.attrs.POW
    if (
      editionChanged ||
      sizeChanged ||
      next.attrs.CON !== current.attrs.CON ||
      next.derived.hpCurrent !== current.derived.hpCurrent
    ) {
      next.derived.hpCurrent = Math.max(0, Math.min(next.derived.hpCurrent, limits.hp))
    }
    if (powerChanged || next.derived.mpCurrent !== current.derived.mpCurrent) {
      next.derived.mpCurrent = Math.max(0, Math.min(next.derived.mpCurrent, limits.mp))
    }
    if (powerChanged || next.derived.sanCurrent !== current.derived.sanCurrent) {
      next.derived.sanCurrent = Math.max(0, Math.min(next.derived.sanCurrent, limits.san))
    }
    if (
      (editionChanged || sizeChanged || next.attrs.STR !== current.attrs.STR) &&
      next.derived.db === current.derived.db &&
      current.derived.db === calculateDerived(current.edition, current.attrs).db
    ) {
      next.derived.db = limits.db
    }
    if (next.edition === 6 && (powerChanged || next.derived.luck6 !== current.derived.luck6)) {
      next.derived.luck6 = next.attrs.POW * 5
    }
    return next
  }

  convertCharacter(id: string, target: 6 | 7): CharacterData {
    const current = this.getCharacter(id)
    const converted = convertCharacterEdition(current, target)
    converted.updatedAt = nextRecordVersion(current.updatedAt)
    this.writeCharacter(converted)
    return this.getCharacter(id)
  }

  moveCharacter(
    id: string,
    moduleId: string | undefined,
    oldModulePolicy: 'remove' | 'retain-name' | 'cancel'
  ): CharacterData {
    const current = this.getCharacter(id)
    if (oldModulePolicy === 'cancel') return current
    if (moduleId) this.getModule(moduleId)
    if (moduleId === current.moduleId) return current
    const next = {
      ...structuredClone(current),
      moduleId,
      moduleIds: moduleId ? [moduleId] : [],
      updatedAt: nextRecordVersion(current.updatedAt)
    }
    this.database.transaction(() => {
      if (current.moduleId) {
        const oldModule = this.getModule(current.moduleId)
        const pairs =
          oldModulePolicy === 'remove'
            ? oldModule.pairs.filter((pair) => pair.characterId !== id)
            : oldModule.pairs.map((pair) => (pair.characterId === id ? { pc: pair.pc, pl: pair.pl } : pair))
        this.writeModulePairs(oldModule.id, pairs)
      }
      this.writeCharacter(next)
    })
    return this.getCharacter(id)
  }

  deleteCharacter(id: string, expectedUpdatedAt: string): void {
    this.database.transaction(() => {
      if (this.getCharacter(id).updatedAt !== expectedUpdatedAt) {
        throw new AppError(
          'CHARACTER_CONFLICT', 'DATA',
          '角色卡已有更新，已取消删除。草稿已保留，请重新打开角色卡后再确认。'
        )
      }
      const modules = this.linkedModules()
      for (const module of modules) {
        const pairs = module.pairs.map((pair) =>
          pair.characterId === id ? { pc: pair.pc, pl: pair.pl } : pair
        )
        this.writeModulePairs(module.id, pairs)
      }
      this.connection.prepare('DELETE FROM characters WHERE id=?').run(id)
    })
  }

  findCharacter(id: string): CharacterData {
    return this.getCharacter(id)
  }

  findDuplicateLink(moduleId: string, link: string, excludingId?: string): SessionRecord | undefined {
    const row = excludingId
      ? this.connection
          .prepare('SELECT * FROM records WHERE module_id=? AND link=? AND id<>? LIMIT 1')
          .get(moduleId, link, excludingId)
      : this.connection
          .prepare('SELECT * FROM records WHERE module_id=? AND link=? LIMIT 1')
          .get(moduleId, link)
    return row ? rowToRecord(row as Record<string, unknown>) : undefined
  }

  findRecord(id: string): SessionRecord {
    return this.getRecord(id)
  }

  findModule(id: string): ModuleRecord {
    return this.getModule(id)
  }

  addArchiveEntry(input: Omit<ArchiveEntry, 'id' | 'createdAt'>): ArchiveEntry {
    const entry: ArchiveEntry = { ...input, id: randomUUID(), createdAt: now() }
    this.connection
      .prepare(
        'INSERT INTO archive_entries (id,owner_type,owner_id,path,format,size,hash,exists_flag,created_at) VALUES (?,?,?,?,?,?,?,?,?)'
      )
      .run(
        entry.id,
        entry.ownerType,
        entry.ownerId,
        entry.path,
        entry.format,
        entry.size,
        entry.hash ?? null,
        Number(entry.exists),
        entry.createdAt
      )
    return entry
  }

  archiveEntriesFor(ownerType?: ArchiveEntry['ownerType'], ownerId?: string): ArchiveEntry[] {
    return this.snapshot().archiveEntries.filter(
      (entry) => (!ownerType || entry.ownerType === ownerType) && (!ownerId || entry.ownerId === ownerId)
    )
  }

  saveImportMapping(data: Record<string, unknown>): void {
    this.connection
      .prepare('INSERT INTO import_mappings (id,data_json,created_at) VALUES (?,?,?)')
      .run(randomUUID(), JSON.stringify(data), now())
  }

  listNotes(): NoteRecord[] {
    return this.connection
      .prepare('SELECT * FROM notes ORDER BY created_at DESC')
      .all()
      .map((row) => rowToNote(row as Record<string, unknown>))
  }

  findNote(id: string): NoteRecord {
    const row = this.connection.prepare('SELECT * FROM notes WHERE id = ?').get(id)
    if (!row) throw new Error('闲记不存在')
    return rowToNote(row as Record<string, unknown>)
  }

  createNote(input: {
    moduleName?: string
    content?: string
    noteDate?: string
    images?: NoteImage[]
  }): NoteRecord {
    const id = randomUUID()
    const timestamp = now()
    this.connection
      .prepare(
        'INSERT INTO notes (id,module_name,content,images_json,note_date,created_at,updated_at) VALUES (?,?,?,?,?,?,?)'
      )
      .run(
        id,
        input.moduleName?.trim() ?? '',
        input.content ?? '',
        JSON.stringify(input.images ?? []),
        input.noteDate?.trim() || today(),
        timestamp,
        timestamp
      )
    return this.findNote(id)
  }

  updateNote(
    id: string,
    patch: {
      moduleName?: string
      content?: string
      noteDate?: string
      images?: NoteImage[]
    }
  ): NoteRecord {
    const current = this.findNote(id)
    this.connection
      .prepare(
        'UPDATE notes SET module_name=?, content=?, images_json=?, note_date=?, updated_at=? WHERE id=?'
      )
      .run(
        patch.moduleName === undefined ? current.moduleName : patch.moduleName,
        patch.content === undefined ? current.content : patch.content,
        JSON.stringify(patch.images === undefined ? current.images : patch.images),
        patch.noteDate === undefined ? current.noteDate : patch.noteDate.trim() || current.noteDate,
        now(),
        id
      )
    return this.findNote(id)
  }

  deleteNote(id: string): void {
    this.connection.prepare('DELETE FROM notes WHERE id = ?').run(id)
  }

  // ============ 0.6.8 模组资料汇总 ============

  /**
   * 列出资料。
   *
   * - 不传参数：全部
   * - 传模组 id：该模组的
   * - 传 undefined 且显式说明要未归属：用 listUnassignedResources()
   */
  listResources(moduleId?: string): ModuleResource[] {
    const rows = moduleId
      ? this.connection
          .prepare('SELECT * FROM module_resources WHERE module_id = ? ORDER BY sort_order')
          .all(moduleId)
      : this.connection.prepare('SELECT * FROM module_resources ORDER BY module_id, sort_order').all()
    return rows.map((row) => rowToResource(row as Record<string, unknown>))
  }

  /** 0.7.0：未归属任何模组的资料 */
  listUnassignedResources(): ModuleResource[] {
    return (
      this.connection
        .prepare('SELECT * FROM module_resources WHERE module_id IS NULL ORDER BY sort_order')
        .all() as Array<Record<string, unknown>>
    ).map((row) => rowToResource(row))
  }

  findResource(id: string): ModuleResource {
    const row = this.connection.prepare('SELECT * FROM module_resources WHERE id = ?').get(id)
    if (!row) throw new AppError('RESOURCE_MISSING', 'DATA', '这条资料不存在。')
    return rowToResource(row as Record<string, unknown>)
  }

  /**
   * 取某个归属下一条可用的排序号（末尾 + 1）。
   * moduleId 为 undefined 时算「未归属」那一组，两组各自独立编号。
   */
  private nextResourceOrder(moduleId: string | undefined): number {
    const row = (
      moduleId
        ? this.connection
            .prepare(
              'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM module_resources WHERE module_id = ?'
            )
            .get(moduleId)
        : this.connection
            .prepare(
              'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM module_resources WHERE module_id IS NULL'
            )
            .get()
    ) as { next?: number } | undefined
    return Number(row?.next ?? 0)
  }

  createResource(input: {
    moduleId?: string
    kind: ModuleResourceKind
    title?: string
    path?: string
    url?: string
    note?: string
  }): ModuleResource {
    // 归属是可选的：给了模组就校验它存在（外键虽然会拦，但先查一次能给出更清楚的提示）
    const moduleId = input.moduleId?.trim() || undefined
    if (moduleId) this.getModule(moduleId)
    const id = randomUUID()
    const timestamp = now()
    // 排序在「同一归属」内独立编号；未归属的那批共用一个序列
    return this.database.transaction(() => {
      const order = this.nextResourceOrder(moduleId)
      this.connection
        .prepare(
          'INSERT INTO module_resources (id,module_id,kind,title,path,url,note,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)'
        )
        .run(
          id,
          moduleId ?? null,
          input.kind,
          input.title?.trim() ?? '',
          input.path?.trim() || null,
          input.url?.trim() || null,
          input.note?.trim() || null,
          order,
          timestamp,
          timestamp
        )
      this.showResourceGroup(moduleId ?? UNASSIGNED_GROUP)
      return this.findResource(id)
    })
  }

  updateResource(
    id: string,
    patch: { title?: string; path?: string; url?: string; note?: string }
  ): ModuleResource {
    const current = this.findResource(id)
    this.connection
      .prepare('UPDATE module_resources SET title=?, path=?, url=?, note=?, updated_at=? WHERE id=?')
      .run(
        patch.title === undefined ? current.title : patch.title.trim(),
        patch.path === undefined ? (current.path ?? null) : patch.path.trim() || null,
        patch.url === undefined ? (current.url ?? null) : patch.url.trim() || null,
        patch.note === undefined ? (current.note ?? null) : patch.note.trim() || null,
        now(),
        id
      )
    return this.findResource(id)
  }

  deleteResource(id: string): void {
    this.database.transaction(() => {
      const row = this.connection.prepare('DELETE FROM module_resources WHERE id = ? RETURNING module_id').get(id)
      if (typeof row?.module_id === 'string') this.retainEmptiedGroup(row.module_id)
    })
  }

  /** 同一归属内调整资料顺序，索引从 0 开始 */
  moveResource(id: string, targetIndex: number): void {
    const current = this.findResource(id)
    const siblings = this.listResources(current.moduleId)
    const from = siblings.findIndex((item) => item.id === id)
    if (from < 0) return
    const to = Math.max(0, Math.min(siblings.length - 1, targetIndex))
    if (from === to) return
    const reordered = [...siblings]
    const [moved] = reordered.splice(from, 1)
    reordered.splice(to, 0, moved!)
    const statement = this.connection.prepare(
      'UPDATE module_resources SET sort_order = ?, updated_at = ? WHERE id = ?'
    )
    const timestamp = now()
    this.database.transaction(() => {
      reordered.forEach((item, index) => statement.run(index, timestamp, item.id))
    })
  }

  /**
   * 0.7.0：改资料的归属模组。
   *
   * 传 undefined 表示「不属于任何模组」。移动后按新归属重新排到末尾，
   * 避免和原归属的序号撞在一起。
   */
  setResourceModule(id: string, moduleId: string | undefined): ModuleResource {
    return this.database.transaction(() => {
      const current = this.findResource(id)
      const target = moduleId?.trim() || undefined
      if (target) this.getModule(target)
      if (current.moduleId === target) return current
      const order = this.nextResourceOrder(target)
      this.connection
        .prepare('UPDATE module_resources SET module_id = ?, sort_order = ?, updated_at = ? WHERE id = ?')
        .run(target ?? null, order, now(), id)
      this.showResourceGroup(target ?? UNASSIGNED_GROUP)
      this.retainEmptiedGroup(current.moduleId)
      return this.findResource(id)
    })
  }

  /** 仅更新用户选择的实体。保留本机的归档、设置、便签及编号高水位。 */
  mergeArchive(payload:unknown, selected:string[], expected:string):void {
    const pack=readTravel(payload)
    this.database.transaction(()=>{
      const current=this.snapshot()
      if(revisions(current)!==expected)throw recordConflict()
      const snapshot=mergeLibrary(current,pack,selected)
      const wanted=new Set(selected)
      for(const row of pack.records) if(wanted.has('records:'+row.id)&&row.link)parseSeaLogUrl(row.link)
      for (const module of snapshot.modules) {
        if (!wanted.has('modules:' + module.id)) continue
        this.connection
          .prepare(
            'INSERT INTO modules (id,name,play_status,kps_json,pairs_json,sort_order,collapsed,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,play_status=excluded.play_status,kps_json=excluded.kps_json,pairs_json=excluded.pairs_json,sort_order=excluded.sort_order,collapsed=excluded.collapsed,created_at=excluded.created_at,updated_at=excluded.updated_at'
          )
          .run(
            module.id,
            module.name,
            // 旧备份没有这个字段，恢复时统一落到 not_started
            normalizePlayStatus(module.playStatus),
            JSON.stringify(cleanKps(module.kps)),
            JSON.stringify(cleanPairs(module.pairs)),
            module.order,
            Number(module.collapsed),
            module.createdAt,
            module.updatedAt
          )
        const maximum = snapshot.records
          .filter((record) => record.moduleId === module.id)
          .reduce((value, record) => Math.max(value, record.sequenceNo), 0)
        this.connection
          .prepare('INSERT INTO module_sequences (module_id,maximum) VALUES (?,?) ON CONFLICT(module_id) DO UPDATE SET maximum=max(maximum,excluded.maximum)')
          .run(module.id, maximum)
      }
      for (const record of snapshot.records) {
        if (!wanted.has('records:' + record.id)) continue
        this.connection
          .prepare(
            `INSERT INTO records (id,module_id,name,sequence_no,link,source_type,status,previous_status,play_date,date_source,fetched_at,raw_json,manual_content,cache_source_url,last_error,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET module_id=excluded.module_id,name=excluded.name,sequence_no=excluded.sequence_no,link=excluded.link,source_type=excluded.source_type,status=excluded.status,previous_status=excluded.previous_status,play_date=excluded.play_date,date_source=excluded.date_source,fetched_at=excluded.fetched_at,raw_json=excluded.raw_json,manual_content=excluded.manual_content,cache_source_url=excluded.cache_source_url,last_error=excluded.last_error,sort_order=excluded.sort_order,created_at=excluded.created_at,updated_at=excluded.updated_at`
          )
          .run(
            record.id,
            record.moduleId,
            record.name,
            record.sequenceNo,
            record.link ?? null,
            record.sourceType,
            record.status,
            record.previousStatus ?? null,
            record.playDate ?? null,
            record.dateSource,
            record.fetchedAt ?? null,
            record.rawContent ? JSON.stringify(record.rawContent) : null,
            record.manualContent ?? null,
            record.cacheSourceUrl ?? null,
            record.lastError ?? null,
            record.order,
            record.createdAt,
            record.updatedAt
          )
      }
      for (const character of snapshot.characters) {
        if (!wanted.has('characters:' + character.id)) continue
        this.connection
          .prepare(
            'INSERT INTO characters (id,module_id,edition,data_json,created_at,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET module_id=excluded.module_id,edition=excluded.edition,data_json=excluded.data_json,created_at=excluded.created_at,updated_at=excluded.updated_at'
          )
          .run(
            character.id,
            character.moduleId ?? null,
            character.edition,
            JSON.stringify(character),
            character.createdAt,
            character.updatedAt
          )
      }
      for (const record of pack.records) {
        if(!wanted.has('records:'+record.id))continue
        this.connection.prepare('UPDATE module_sequences SET maximum=max(maximum,?) WHERE module_id=?').run(record.sequenceNo,record.moduleId)
      }
    })
  }

  /** Local undo journal. Never include its paths in a snapshot, ZIP or transfer. */
  journalRestoreFiles(operation: string, entries: readonly { slot: number; entry: string }[]): void {
    if (!entries.length) return
    this.database.transaction(() => {
      this.connection.exec('CREATE TABLE IF NOT EXISTS pending_restore_files (operation TEXT NOT NULL, slot INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY(operation,slot))')
      const insert = this.connection.prepare('INSERT OR REPLACE INTO pending_restore_files(operation,slot,entry) VALUES (?,?,?)')
      for (const row of entries) insert.run(operation, row.slot, row.entry)
    })
  }

  pendingRestoreFiles(): { operation: string; entry: string }[] {
    if (!this.connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_restore_files'").get()) return []
    return this.connection.prepare('SELECT operation,entry FROM pending_restore_files ORDER BY slot DESC').all() as
      { operation: string; entry: string }[]
  }

  registeredRestorePaths(): { archives: string[]; notes: string[] } {
    return {
      archives: this.connection.prepare('SELECT path FROM archive_entries').all().map(row => String(row.path)),
      notes: this.listNotes().flatMap(note => note.images.map(image => image.path))
    }
  }

  finishRestoreFiles(operation: string): void {
    const result = this.connection.prepare('DELETE FROM pending_restore_files WHERE operation=?').run(operation)
    if (!result.changes) throw new Error('恢复附件登记已变化，请重新校验。')
  }

  replaceFromBackup(
    snapshot: AppSnapshot,
    options: {
      restoreSettings: boolean
      archiveDirectory: string
      cacheDigests?: ReadonlyMap<string, string>
      restoreOperation?: string
    }
  ): void {
    if (snapshot.schemaVersion !== 1 && snapshot.schemaVersion !== 2) throw new Error('备份版本不受支持')
    this.database.transaction(() => {
      this.connection.exec(
        'DELETE FROM records; DELETE FROM characters; DELETE FROM notes; DELETE FROM module_resources; DELETE FROM module_sequences; DELETE FROM modules; DELETE FROM import_mappings; DELETE FROM archive_entries;'
      )
      for (const module of snapshot.modules) {
        this.connection
          .prepare(
            'INSERT INTO modules (id,name,play_status,kps_json,pairs_json,sort_order,collapsed,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)'
          )
          .run(
            module.id,
            module.name,
            // 旧备份没有这个字段，恢复时统一落到 not_started
            normalizePlayStatus(module.playStatus),
            JSON.stringify(cleanKps(module.kps)),
            JSON.stringify(cleanPairs(module.pairs)),
            module.order,
            Number(module.collapsed),
            module.createdAt,
            module.updatedAt
          )
        const maximum = snapshot.records
          .filter((record) => record.moduleId === module.id)
          .reduce((value, record) => Math.max(value, record.sequenceNo), 0)
        this.connection
          .prepare('INSERT INTO module_sequences (module_id,maximum) VALUES (?,?)')
          .run(module.id, maximum)
      }
      for (const record of snapshot.records) {
        this.connection
          .prepare(
            `INSERT INTO records (id,module_id,name,sequence_no,link,source_type,status,previous_status,play_date,date_source,fetched_at,raw_json,manual_content,cache_source_url,last_error,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          )
          .run(
            record.id,
            record.moduleId,
            record.name,
            record.sequenceNo,
            record.link ?? null,
            record.sourceType,
            record.status,
            record.previousStatus ?? null,
            record.playDate ?? null,
            record.dateSource,
            record.fetchedAt ?? null,
            record.rawContent ? JSON.stringify(record.rawContent) : null,
            record.manualContent ?? null,
            record.cacheSourceUrl ?? null,
            record.lastError ?? null,
            record.order,
            record.createdAt,
            record.updatedAt
          )
        const digest = options.cacheDigests?.get(record.id)
        if (digest) this.queueCache(record, digest)
      }
      for (const character of snapshot.characters) {
        this.connection
          .prepare(
            'INSERT INTO characters (id,module_id,edition,data_json,created_at,updated_at) VALUES (?,?,?,?,?,?)'
          )
          .run(
            character.id,
            character.moduleId ?? null,
            character.edition,
            JSON.stringify(character),
            character.createdAt,
            character.updatedAt
          )
      }
      for (const note of snapshot.notes ?? []) {
        this.connection
          .prepare(
            'INSERT INTO notes (id,module_name,content,images_json,note_date,created_at,updated_at) VALUES (?,?,?,?,?,?,?)'
          )
          .run(
            note.id,
            note.moduleName ?? '',
            note.content ?? '',
            JSON.stringify(note.images ?? []),
            note.noteDate,
            note.createdAt,
            note.updatedAt
          )
      }
      for (const resource of snapshot.resources ?? []) {
        // 未归属的资料照常恢复；有归属但模组已不在备份里的则跳过，
        // 否则外键会拦下整批恢复
        const moduleId = resource.moduleId || undefined
        if (moduleId && !this.connection.prepare('SELECT 1 AS found FROM modules WHERE id = ?').get(moduleId))
          continue
        this.connection
          .prepare(
            'INSERT INTO module_resources (id,module_id,kind,title,path,url,note,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)'
          )
          .run(
            resource.id,
            moduleId ?? null,
            normalizeResourceKind(resource.kind),
            resource.title ?? '',
            resource.path ?? null,
            resource.url ?? null,
            resource.note ?? null,
            resource.sortOrder ?? 0,
            resource.createdAt ?? now(),
            resource.updatedAt ?? now()
          )
      }
      for (const mapping of snapshot.importMappings) {
        this.connection
          .prepare('INSERT INTO import_mappings (id,data_json,created_at) VALUES (?,?,?)')
          .run(randomUUID(), JSON.stringify(mapping), now())
      }
      for (const entry of snapshot.archiveEntries) {
        this.connection
          .prepare(
            'INSERT INTO archive_entries (id,owner_type,owner_id,path,format,size,hash,exists_flag,created_at) VALUES (?,?,?,?,?,?,?,?,?)'
          )
          .run(
            entry.id,
            entry.ownerType,
            entry.ownerId,
            entry.path,
            entry.format,
            entry.size,
            entry.hash ?? null,
            Number(entry.exists),
            entry.createdAt
          )
      }
      if (options.restoreSettings) {
        const nextSettings = { ...snapshot.settings, archiveDirectory: options.archiveDirectory }
        this.connection
          .prepare('UPDATE settings SET data_json=?,updated_at=? WHERE id=1')
          .run(JSON.stringify(nextSettings), now())
      }
      this.reconcileResourceGroups()
      // Committed attachments and a live undo record must never coexist.
      if (options.restoreOperation) this.finishRestoreFiles(options.restoreOperation)
    })
  }

  clearBusinessData(options: { resetSettings: boolean; clearMappings: boolean }): void {
    this.database.transaction(() => {
      this.connection.exec(
        'DELETE FROM records; DELETE FROM characters; DELETE FROM notes; DELETE FROM module_resources; DELETE FROM module_sequences; DELETE FROM modules; DELETE FROM archive_entries;'
      )
      if (options.clearMappings) this.connection.exec('DELETE FROM import_mappings;')
      if (options.resetSettings)
        this.connection
          .prepare('UPDATE settings SET data_json=?,updated_at=? WHERE id=1')
          .run(JSON.stringify(defaultSettings(this.fallbackArchiveDirectory)), now())
      else this.reconcileResourceGroups()
    })
  }

  private ensureSettings(): void {
    const exists = this.connection.prepare('SELECT 1 AS found FROM settings WHERE id = 1').get()
    if (!exists)
      this.connection
        .prepare('INSERT INTO settings (id,data_json,updated_at) VALUES (1,?,?)')
        .run(JSON.stringify(defaultSettings(this.fallbackArchiveDirectory)), now())
  }

  private getModule(id: string): ModuleRecord {
    const row = this.connection.prepare('SELECT * FROM modules WHERE id = ?').get(id)
    if (!row) throw new Error('模组不存在')
    return rowToModule(row as Record<string, unknown>)
  }

  private getRecord(id: string): SessionRecord {
    const row = this.connection.prepare('SELECT * FROM records WHERE id = ?').get(id)
    if (!row) throw new Error('场次不存在')
    return rowToRecord(row as Record<string, unknown>)
  }

  private liveModuleIds(): Set<string> {
    return new Set(this.connection.prepare('SELECT id FROM modules').all().map((row) => String(row.id)))
  }

  private getCharacter(id: string): CharacterData {
    const row = this.connection.prepare('SELECT data_json FROM characters WHERE id=?').get(id) as
      | { data_json: string }
      | undefined
    if (!row) throw new AppError('CHARACTER_MISSING', 'DATA', '角色卡不存在，可能已被删除。')
    const card = parseJson(row.data_json, {} as CharacterData)
    return normalizeCharacter(card, card.moduleId || card.moduleIds?.length ? this.liveModuleIds() : undefined)
  }

  private writeCharacter(character: CharacterData): void {
    character = normalizeCharacter(character)
    this.connection
      .prepare('UPDATE characters SET module_id=?,edition=?,data_json=?,updated_at=? WHERE id=?')
      .run(
        character.moduleIds[0] ?? null,
        character.edition,
        JSON.stringify(character),
        character.updatedAt,
        character.id
      )
  }

  private writeModulePairs(moduleId: string, pairs: ParticipantPair[]): void {
    this.connection
      .prepare('UPDATE modules SET pairs_json=?,updated_at=? WHERE id=?')
      .run(JSON.stringify(cleanPairs(pairs)), now(), moduleId)
  }

  private linkedModules(): ModuleRecord[] {
    return this.connection.prepare('SELECT * FROM modules ORDER BY sort_order').all()
      .map(row => rowToModule(row as Record<string,unknown>))
  }

  private syncCharacterLinks(character: CharacterData): void {
    const selected = new Set(character.moduleIds)
    for (const module of this.linkedModules()) {
      if (selected.has(module.id)) continue
      if (!module.pairs.some((pair) => pair.characterId === character.id)) {
        continue
      }
      this.writeModulePairs(
        module.id,
        module.pairs.map((pair) => (pair.characterId === character.id ? { pc: pair.pc, pl: pair.pl } : pair))
      )
    }
  }

  private syncCharacterName(characterId: string, name: string): void {
    const modules = this.linkedModules()
    for (const module of modules) {
      if (!module.pairs.some((pair) => pair.characterId === characterId)) continue
      this.writeModulePairs(
        module.id,
        module.pairs.map((pair) => (pair.characterId === characterId ? { ...pair, pc: name } : pair))
      )
    }
  }

  private compactOrders(table: 'modules', column: 'sort_order'): void {
    const rows = this.connection.prepare(`SELECT id FROM ${table} ORDER BY ${column}`).all() as Array<{
      id: string
    }>
    const statement = this.connection.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`)
    rows.forEach((row, index) => statement.run(index, row.id))
  }

  private compactRecordOrders(moduleId: string): void {
    const rows = this.connection
      .prepare('SELECT id FROM records WHERE module_id=? ORDER BY sort_order')
      .all(moduleId) as Array<{ id: string }>
    const statement = this.connection.prepare('UPDATE records SET sort_order=? WHERE id=?')
    rows.forEach((row, index) => statement.run(index, row.id))
  }

  private moveRow(
    table: 'modules' | 'records',
    id: string,
    direction: -1 | 1,
    scopeColumn?: string,
    scopeValue?: string
  ): void {
    const where = scopeColumn ? `WHERE ${scopeColumn}=?` : ''
    const rows = this.connection
      .prepare(`SELECT id, sort_order FROM ${table} ${where} ORDER BY sort_order`)
      .all(...(scopeValue ? [scopeValue] : [])) as Array<{ id: string; sort_order: number }>
    const index = rows.findIndex((row) => row.id === id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= rows.length) return
    const first = rows[index]!
    const second = rows[target]!
    const statement: StatementSync = this.connection.prepare(`UPDATE ${table} SET sort_order=? WHERE id=?`)
    this.database.transaction(() => {
      statement.run(-1, first.id)
      statement.run(first.sort_order, second.id)
      statement.run(second.sort_order, first.id)
    })
  }
}

export { cleanKps, cleanPairs, defaultSettings }
