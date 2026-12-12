import { describe, it, expect } from 'vitest'
import { DEFAULT_FILTER_PRESET } from '../../../src/shared/types'
import { roster, isDeleted } from '../../../src/shared/logbook'
import { collectFetchChanges } from '../MobileApp/staged-fetch'
import { searchSample } from '../dev/sample'
import { organizeRecords, prepareStructuredEdit } from './organize-records'
import { createSnapshotJobSession, type FetchUpload } from './snapshot-job'
import { previewBackup, encodeBackup } from './backup'
import { createExport } from './export'
import { normalizeSeaResponse } from './sea-parser'
import { recordMessages } from './search'
import { recordMetadata } from './backup-stream'
import type { SessionRecord } from '../../../src/shared/types'

const preset = { ...DEFAULT_FILTER_PRESET, hideTime: true, hideEmpty: true, hideStickers: true }
const text =
  '(456789) 2026/01/02 10:20:58\r\n正文第一行\r\n第二行[表情]\r\n\r\n卡片(567890) 2026/01/02 10:21:07\r\n\r\n\r\n卡片(567890) 2026/01/02 10:21:50\r\n删除测试'
const source = {
  items: [
    {
      id: 'online-first',
      rawMsgId: 'event-12',
      nickname: '',
      IMUserId: '456789',
      uniformId: 'QQ:456789',
      message: '第一段'
    },
    { id: 'online-second', rawMsgId: 'event-15', nickname: '另一个人', IMUserId: '567890', message: '另一段' }
  ]
}

function demo() {
  const data = searchSample()
  const [online, manual] = data.records
  online!.link = 'https://log.weizaima.com/?key=public-fixture'
  online!.rawContent = normalizeSeaResponse(source, online!.link)
  manual!.manualContent = text
  return data
}

describe('正文整理的移动端保存、刷新与输出边界', () => {
  it('关联同一账号的在线与手动记录，解析不改原文，删除经过备份恢复后仍不进入搜索和导出', async () => {
    const data = demo()
    const [mod] = data.modules
    const [online, manual, unrelated] = data.records
    const renamed = organizeRecords(data, mod!.id, '', {
      kind: 'rename',
      scope: 'module',
      name: '公开守秘人',
      role: 'KP',
      key: 'qq:456789'
    })
    const parsed = organizeRecords(renamed, mod!.id, manual!.id, {
      kind: 'parse',
      ids: [manual!.id],
      format: 'auto'
    })
    expect(parsed.records[2]).toBe(unrelated)
    expect(parsed.records[1]!.manualContent).toBe(text)
    expect(parsed.records[1]!.rawContent!.messages[0]!.displayName).toBe('公开守秘人')
    expect(roster(parsed.records).find((m) => m.key === 'qq:456789')).toMatchObject({
      role: 'KP',
      count: 2,
      sessions: 2
    })
    const deleted = organizeRecords(parsed, mod!.id, manual!.id, { kind: 'delete', id: 'manual-2' })
    const saved = (await previewBackup(encodeBackup(deleted))).snapshot
    const record = saved.records[1]!
    expect(record.manualContent).toBe(text)
    expect(isDeleted(record.rawContent!.messages[2]!)).toBe(true)
    expect(recordMessages(record, preset)).toMatchObject([
      { header: '公开守秘人', text: '正文第一行\r\n第二行' }
    ])
    const exported = await createExport(mod!, [record], preset, 'txt')
    const txt = new TextDecoder().decode(exported.bytes)
    expect(txt).toContain('公开守秘人')
    expect(txt).toContain('第二行')
    expect(txt).not.toMatch(/456789|2026|删除测试|\[表情\]/)
    expect(
      organizeRecords(saved, mod!.id, record.id, { kind: 'undelete', id: 'manual-2' }).records[1]!.rawContent!
        .messages[2]!.text
    ).toBe('删除测试')
    const original = organizeRecords(saved, mod!.id, record.id, { kind: 'restore' }).records[1]!
    expect(original.manualContent).toBe(text)
    expect(original.rawContent).toBeUndefined()
    expect(online!.rawContent!.messages[0]!.displayName).toBe('未署名')
    expect(manual!.rawContent).toBeUndefined()
  })

  it('新建手动场次继承本模组称呼，修改名称不覆盖正文，本人明确选择普通文本才取消结构化', async () => {
    const data = demo()
    const moduleId = data.modules[0]!.id
    const renamed = organizeRecords(data, moduleId, '', {
      kind: 'rename',
      scope: 'module',
      name: '示例甲',
      role: 'PC',
      key: 'qq:456789'
    })
    const draft = { ...data.records[1]!, id: 'new-manual', name: '新场' }
    const parsed = await prepareStructuredEdit(renamed, { kind: 'record', value: draft })
    const last = parsed.records.at(-1)!
    expect(last.rawContent!.messages[0]!.displayName).toBe('示例甲')
    const changed = await prepareStructuredEdit(parsed, {
      kind: 'record',
      value: { ...draft, name: '仅改场名' }
    })
    expect(changed.records.at(-1)!.rawContent).toEqual(last.rawContent)
    expect(changed.records.at(-1)!.name).toBe('仅改场名')
    await expect(prepareStructuredEdit(parsed, { kind: 'record', value: draft }, 'plain')).rejects.toThrow(
      '本场有本地修改'
    )
    await expect(
      prepareStructuredEdit(parsed, { kind: 'record', value: { ...draft, manualContent: '替换原文' } })
    ).rejects.toThrow('本场有本地修改')
    const plain = await prepareStructuredEdit(data, { kind: 'record', value: draft }, 'plain')
    expect(plain.records.at(-1)!.rawContent).toBeUndefined()
    expect(plain.records.at(-1)!.manualContent).toBe(text)
  })

  it('移动场次不携带原模组的账号对应关系，目标模组已有称呼仍然生效', async () => {
    const data = demo()
    const [online, manual, other] = data.records
    const first = organizeRecords(data, online!.moduleId, '', {
      kind: 'rename',
      scope: 'module',
      name: '原模组',
      role: 'KP',
      key: 'qq:456789'
    })
    const second = await prepareStructuredEdit(first, {
      kind: 'record',
      value: { ...other!, manualContent: text }
    })
    const named = organizeRecords(second, other!.moduleId, '', {
      kind: 'rename',
      scope: 'module',
      name: '新模组',
      role: 'PL',
      key: 'qq:456789'
    })
    const moved = await prepareStructuredEdit(named, {
      kind: 'record',
      value: { ...online!, moduleId: other!.moduleId }
    })
    expect(moved.records[0]!.moduleId).toBe(other!.moduleId)
    expect(moved.records[0]!.rawContent!.messages[0]!.displayName).toBe('新模组')
    expect(moved.records[0]!.rawContent!.messages[0]!.text).toBe('第一段')
    expect(moved.records[2]).toBe(named.records[2])
    expect(moved.records[1]).toBe(manual)
  })
  it('旧正文分批核对，避免泄漏其他模组，单场上传保留删除和改名，远端冲突拒绝发布', async () => {
    const data = demo()
    const [online, manual] = data.records
    const named = organizeRecords(data, online!.moduleId, '', {
      kind: 'rename',
      scope: 'module',
      name: '甲',
      role: 'KP',
      key: 'qq:456789'
    })
    const edited = organizeRecords(named, online!.moduleId, online!.id, {
      kind: 'delete',
      id: 'online-second'
    })
    const overview = { ...edited, records: edited.records.map(recordMetadata) }
    const read = async (ids: string[]) => ({
      ...edited,
      records: edited.records.filter((row) => ids.includes(row.id))
    })
    const checked = await collectFetchChanges(overview, [online!], {
      deferred: new Set(overview.records.map((r) => r.id)),
      read: async (ids) => {
        expect(ids).toEqual([online!.id, manual!.id])
        return read(ids)
      }
    })
    expect([...checked.edited.keys()]).toEqual([online!.id])
    expect(checked.aliases).toHaveLength(1)
    const prepare = createSnapshotJobSession()
    const job = {
      type: 'prepare-fetch-upload' as const,
      snapshot: { ...overview, records: [] },
      record: recordMetadata(online!),
      previous: checked.edited.get(online!.id),
      aliases: checked.aliases
    }
    const lease = (await prepare({ ...job, text: JSON.stringify(source) })) as FetchUpload
    const chunks = await Promise.all(
      Array.from({ length: lease.count }, async (_, index) =>
        Buffer.from((await prepare({ type: 'upload-chunk', id: lease.id, index })) as string, 'base64')
      )
    )
    const rows = JSON.parse(Buffer.concat(chunks).toString('utf8')).records as SessionRecord[]
    expect(rows).toHaveLength(1)
    expect(recordMessages(rows[0]!, preset)).toMatchObject([{ header: '甲', text: '第一段' }])
    await prepare({ type: 'upload-close', id: lease.id })
    await expect(
      prepare({ ...job, text: JSON.stringify({ items: source.items.slice(0, 1) }) })
    ).rejects.toThrow('已保留')
    await expect(
      collectFetchChanges(overview, [online!], {
        deferred: new Set([online!.id]),
        read: async () => read([])
      })
    ).rejects.toThrow('正文读取不完整')
  })
})
