import { isSummarySkill, skillFinal } from './coc-rules'
import type { CharacterData, LogMessage, SessionRecord } from './types'
import type { LogAction } from './logbook'
import type { MarkAnchor } from './mark-location'
export const categories = [
  '书签',
  '批注',
  '收藏',
  '线索',
  '待办',
  '人物',
  '地点',
  '物品',
  '事件',
  '推测'
] as const
// Keep the old wire value for lossless imports. Present and edit legacy annotations as bookmarks.
export const visibleCategories = categories.filter((kind) => kind !== '批注')
export function visibleMark(mark: Mark): Mark {
  return mark.kind === '批注' ? { ...mark, kind: '书签' } : mark
}
export type Mark = {
  id: string
  recordId: string
  moduleId: string
  messageId: string
  kind: (typeof categories)[number]
  text: string
  quote: string
  anchor?: MarkAnchor
  pending?: boolean
  createdAt: string
  updatedAt: string
  done?: boolean
  aliases?: string
}
export type Milestone = {
  id: string
  characterId: string
  date: string
  title: string
  detail: string
  updatedAt: string
  recordId?: string
}
export type History = {
  id: string
  title: string
  date: string
  before: SessionRecord[]
  after: SessionRecord[]
}
export interface Extras {
  marks: Mark[]
  life: Milestone[]
}
// Reuse the private journal's v1 history store. Pending work is never exported,
// shown as an undoable change, or confused with an already saved bookmark.
export interface PendingExtras {
  id: string
  date: string
  values: Extras
  expected: [string, string][]
}
type Stores = 'marks' | 'life' | 'history'
let connection: Promise<IDBDatabase> | undefined
function open() {
  if (!connection)
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('coc-logbook-journal-v1', 1)
      request.onupgradeneeded = () => {
        for (const key of ['marks', 'life', 'history'])
          request.result.createObjectStore(key, { keyPath: 'id' })
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          connection = undefined
        }
        resolve(db)
      }
    }).catch((e) => {
      connection = undefined
      throw e
    })
  return connection
}
async function write(stores: Stores[], apply: (tx: IDBTransaction) => void) {
  const db = await open()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || new Error('档案保存失败，请检查可用空间。'))
    try {
      apply(tx)
    } catch (e) {
      tx.abort()
      reject(e)
    }
  })
}
async function all<T>(store: Stores): Promise<T[]> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).getAll()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
export async function listMarks(recordId?: string) {
  return (await all<Mark>('marks')).filter((m) => !recordId || recordId === m.recordId)
}
export function saveMark(m: Mark) {
  return write(['marks'], (tx) => {
    tx.objectStore('marks').put(m)
  })
}
export function removeMark(id: string) {
  return write(['marks'], (tx) => {
    tx.objectStore('marks').delete(id)
  })
}
export function listLife() {
  return all<Milestone>('life')
}
export function saveLife(m: Milestone) {
  return write(['life'], (tx) => {
    tx.objectStore('life').put(m)
  })
}
export function removeLife(id: string) {
  return write(['life'], (tx) => {
    tx.objectStore('life').delete(id)
  })
}
export function listHistory() {
  return all<History | PendingExtras>('history').then((r) =>
    r.filter((item): item is History => 'before' in item).sort((a, b) => b.date.localeCompare(a.date))
  )
}
export async function pendingExtras(): Promise<PendingExtras[]> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const store = db.transaction('history').objectStore('history')
    const request = store.getAll(IDBKeyRange.bound('merge:', 'merge:\uffff'))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
export async function stageExtras(values: Extras, expected: PendingExtras['expected']) {
  const item: PendingExtras = {
    id: 'merge:' + journalId(), date: new Date().toISOString(), values, expected
  }
  await write(['history'], (tx) => tx.objectStore('history').add(item))
  return item
}
export function discardExtras(id: string) {
  if (!id.startsWith('merge:')) throw new Error('待重试的合并编号无效。')
  return write(['history'], (tx) => tx.objectStore('history').delete(id))
}
export function clearJournal() {
  return write(['marks', 'life', 'history'], (tx) => {
    for (const key of ['marks', 'life', 'history']) tx.objectStore(key).clear()
  })
}
export function addExtras(values: Extras, receiptId?: string) {
  return write(['marks', 'life', 'history'], (tx) => {
    function insert(items: Extras) {
      for (const key of ['marks', 'life'] as const) {
        if (!items[key].length) continue
        const store = tx.objectStore(key)
        const request = store.getAllKeys()
        request.onsuccess = () => {
          const ids = new Set(request.result)
          for (const value of items[key]) {
            if (ids.has(value.id)) continue
            store.add(value)
            ids.add(value.id)
          }
        }
      }
    }
    if (!receiptId) return insert(values)
    // Existence check, inserts and receipt removal succeed or roll back together.
    const history = tx.objectStore('history')
    const receipt = history.get(receiptId)
    receipt.onsuccess = () => {
      if (!receipt.result?.values) return
      insert(receipt.result.values)
      history.delete(receiptId)
    }
  })
}
export function journalId() {
  const b = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}
export const actionTitles: Record<LogAction['kind'], string> = {
  delete: '删除发言',
  undelete: '恢复发言',
  edit: '修改发言',
  rename: '修改团员',
  syncManualRoles: '同步团员身份',
  parse: '重新整理正文',
  restore: '还原原始正文'
}
export async function recordChange(title: string, previous: SessionRecord[], updated: SessionRecord[]) {
  const index = new Map(previous.map((row) => [row.id, row]))
  const after = updated.filter((row) => {
    const old = index.get(row.id)
    return old && row.updatedAt !== old.updatedAt
  })
  if (!after.length) return
  const entry: History = {
    id: journalId(),
    date: new Date().toISOString(),
    title,
    before: after.map((row) => index.get(row.id)!),
    after
  }
  await write(['history'], (tx) => {
    tx.objectStore('history').put(entry)
  })
}
export function summarizeCard(card: CharacterData) {
  const d = card.derived
  return [
    card.basic.occupation,
    'HP ' + d.hpCurrent + ' · MP ' + d.mpCurrent + ' · SAN ' + d.sanCurrent,
    Object.entries(card.attrs)
      .map(([k, v]) => k + ' ' + v)
      .join('  '),
    '仅列有加点或成长的技能，以及导入或自定义的非默认技能值。显示当前总值。',
    card.skills
      .filter((s) => isSummarySkill(s, card.edition))
      .map((s) => s.name + ' ' + skillFinal(s))
      .join('  ')
  ]
    .filter(Boolean)
    .join('\n')
}
export function diffMessages(a: SessionRecord, b: SessionRecord) {
  const index = new Map(b.rawContent?.messages.map((m) => [m.id, m]))
  const shown = (m: LogMessage) =>
    m.type === 'logbook-deleted' ? '（已删除）' : m.displayName + ' ' + m.text
  const result: { left: string; right: string }[] = []
  for (const old of a.rawContent?.messages ?? []) {
    const row = index.get(old.id)
    if (!row || JSON.stringify(old) !== JSON.stringify(row))
      result.push({ left: shown(old), right: row ? shown(row) : '（无）' })
    index.delete(old.id)
  }
  for (const row of index.values()) result.push({ left: '（无）', right: shown(row) })
  if (!result.length && a.manualContent !== b.manualContent)
    result.push({ left: a.manualContent ?? '', right: b.manualContent ?? '' })
  return result
}
