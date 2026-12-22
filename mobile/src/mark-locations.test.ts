import { expect, it } from 'vitest'
import { type Mark, summarizeCard } from '../../src/shared/journal'
import { type SessionRecord } from '../../src/shared/types'
import { createEmptyCharacter } from '../../src/shared/coc-rules'
import { pickExtras, readTravel } from '../../src/shared/transfer'
import { markLocator } from '../../src/shared/mark-location'
import { applyLogAction } from '../../src/shared/logbook'
import { structurePlain } from '../../src/shared/logbook-manual'

const target = '中行｜星标★、引号“”'
const empty = { marks: [], life: [] }
const source = ['首行', '前文', target, '后文', '尾行']
const original: Mark = {
  id: 'mark',
  recordId: 'record',
  moduleId: 'module',
  messageId: 'manual-2',
  kind: '批注',
  text: '保留备注',
  quote: target,
  createdAt: 'yesterday',
  updatedAt: 'today'
}
function record(lines: string[]): SessionRecord {
  return {
    id: 'record',
    moduleId: 'module',
    name: '第 1 场',
    order: 0,
    sequenceNo: 1,
    sourceType: 'manual',
    status: 'manual',
    dateSource: 'none',
    manualContent: lines.join('\n'),
    createdAt: 'yesterday',
    updatedAt: 'today'
  }
}
function migrate(saved: SessionRecord, mark = original, from = record(source)) {
  const pack = readTravel({
    format: 'coc-journal-1',
    exportedAt: 'today',
    modules: [],
    records: [from],
    characters: [],
    marks: [mark],
    life: []
  })
  const next = { modules: [], records: [saved], characters: [] }
  const extras = pickExtras(pack, next, empty)
  expect(pickExtras(pack, next, extras)).toEqual(empty)
  return extras.marks[0]
}

it('冲突保留本机时在最终正文重找旧批注，采用传入时保留原行和原引文', () => {
  const local = record(['新增', '', ...source])
  expect(migrate(local)).toMatchObject({ ...original, messageId: 'manual-4' })
  expect(migrate(record(source))).toMatchObject(original)
  expect(migrate({ ...local, moduleId: 'other' })).toBeUndefined()
  expect(migrate(local, original, { ...record(source), moduleId: 'other' })).toBeUndefined()
  expect(migrate(local, { ...original, messageId: '', quote: '' })).toEqual({
    ...original,
    messageId: '',
    quote: ''
  })
})
it('无匹配和多解均保留引文与备注，不能按旧行号跳转', () => {
  for (const rows of [source.filter((row) => row !== target), [...source, ...source]]) {
    expect(migrate(record(rows))).toMatchObject({ ...original, messageId: '', pending: true })
  }
})
it('旧档案只保留原引文时，可唯一定位，歧义时需手动选择', () => {
  const legacy = readTravel({
    format: 'coc-journal-1',
    exportedAt: 'today',
    modules: [],
    records: [],
    characters: [],
    marks: [{ ...original, messageId: undefined }],
    life: []
  })
  const local = { modules: [], characters: [], records: [record(['新增', ...source])] }
  expect(pickExtras(legacy, local, empty).marks[0]).toMatchObject({
    ...original,
    messageId: 'manual-3'
  })
  local.records = [record([...source, ...source])]
  expect(pickExtras(legacy, local, empty).marks[0]).toMatchObject({
    ...original,
    messageId: '',
    pending: true
  })
})
it('只有一处邻文相符时才重新定位重复句，支持不同行尾', () => {
  const local = { ...record([]), manualContent: [target, '他处', ...source].join('\r\n') }
  expect(migrate(local)).toMatchObject({ ...original, messageId: 'manual-4' })
})
it('生涯快照说明技能选取方式，不把完整技能表误作差异', () => {
  const card = createEmptyCharacter({ edition: 7, name: '练习' })
  const skill = card.skills[0]!
  skill.growth = 15
  card.skills.find((s) => s.name === '侦查')!.occupation = 47
  card.skills.find((s) => s.name === '领航')!.interest = 5
  const before = JSON.stringify(card)
  const summary = summarizeCard(card)
  expect(summary).toContain('侦查 72')
  expect(summary).toContain('领航 15')
  expect(JSON.stringify(card)).toBe(before)
  expect(summary).toContain(skill.name + ' ' + (skill.base + skill.occupation + skill.interest + 15))
  expect(summary).toMatch(/仅列.*技能/)
})
it('保留未过滤原文的定位信息，传入摘录经过阅读过滤也不改变显示或丢失手工备注', () => {
  const row = record(['起', '[CQ:reply,id=7]隐藏前缀', '末'])
  const mark = markLocator(row).bind({ ...original, quote: '隐藏前缀' }, 'manual-1')
  const next = migrate(record(['新增', ...row.manualContent!.split('\n')]), mark, row)!
  expect(next).toMatchObject({ ...mark, messageId: 'manual-2', quote: '隐藏前缀' })
  expect(next.anchor?.text).toBe('[CQ:reply,id=7]隐藏前缀')
  expect(markLocator(row).resolve(next)).toMatchObject({ messageId: 'manual-1' })
})
it('正常单句改名改文、删除、恢复和撤销沿用原有编辑映射', () => {
  const row = record(source)
  const mark = markLocator(row).bind(original, original.messageId)
  const [edited] = applyLogAction([row], row.id, {
    kind: 'edit',
    id: original.messageId,
    scope: 'one',
    name: '林',
    text: '新暗号'
  })
  for (const saved of [mark, original]) {
    expect(markLocator(edited!).resolve(saved)).toMatchObject(original)
  }
  const afterEdit = markLocator(edited!).bind({ ...mark, quote: '新暗号' }, original.messageId)
  const [second] = applyLogAction([edited!], row.id, {
    kind: 'edit',
    id: original.messageId,
    scope: 'one',
    name: '林',
    text: '再次修改'
  })
  expect(markLocator(second!).resolve(afterEdit)).toMatchObject({ messageId: 'manual-2', quote: '新暗号' })
  const [deleted] = applyLogAction([second!], row.id, { kind: 'delete', id: original.messageId })
  const lost = markLocator(deleted!).resolve(mark)
  expect(lost).toMatchObject({ pending: true, quote: target, messageId: '' })
  const [restored] = applyLogAction([deleted!], row.id, { kind: 'undelete', id: original.messageId })
  expect(markLocator(restored!).resolve(lost)).toMatchObject(original)
  expect(markLocator(row).resolve(afterEdit)).toMatchObject({ messageId: 'manual-2', quote: '新暗号' })
})
it('同一内容的两个来源消息仅按可靠上游 ID 匹配，删除后不能跳到另一人', () => {
  const online = structurePlain(record([target, target]))
  online.sourceType = 'online'
  online.rawContent!.messages.forEach((m, i) => {
    m.id = 'message-' + (i + 1)
    m.raw = { rawMsgId: String(100 + i) }
    m.displayName = '同名'
  })
  const mark = markLocator(online).bind(original, 'message-2')
  const [edit] = applyLogAction([online], online.id, {
    kind: 'edit',
    id: 'message-2',
    scope: 'one',
    name: '改名',
    text: '临时改文'
  })
  const annotated = markLocator(edit!).bind({ ...original, quote: '临时改文' }, 'message-2')
  expect(markLocator(online).resolve(annotated)).toMatchObject({ messageId: 'message-2', quote: '临时改文' })
  const flipped = structuredClone(online)
  flipped.rawContent!.messages.reverse().forEach((m, i) => {
    m.id = 'message-' + (i + 1)
  })
  expect(markLocator(flipped).resolve(mark)).toMatchObject({ messageId: 'message-1' })
  flipped.rawContent!.messages.shift()
  expect(markLocator(flipped).resolve(mark)).toMatchObject({ pending: true, messageId: '' })
})
it('重复上下文的手选位置在原库重启仍可用，删去该段后不能重连到相同副本', () => {
  const row = record([...source, ...source])
  const mark = markLocator(row).bind(original, 'manual-7')
  expect(markLocator(structuredClone(row)).resolve(mark)).toMatchObject({ messageId: 'manual-7' })
  expect(markLocator(record(source)).resolve(mark)).toMatchObject({ pending: true, messageId: '' })
  expect(markLocator(record([...source, ...source, ...source])).resolve(mark)).toMatchObject({
    pending: true
  })
})
it('目标不存在时，即使同一行号已被新内容占用也不能覆盖引文', () => {
  const plain = record(['上文', '暗号蓝信封', '下文'])
  const mark = markLocator(plain).bind({ ...original, quote: '暗号蓝信封' }, 'manual-1')
  const inserted = record(['上文', '影子移动', '暗号蓝信封', '下文'])
  expect(markLocator(inserted).resolve(mark)).toMatchObject({ messageId: 'manual-2' })
  expect(markLocator(record(['上文', '影子移动', '下文'])).resolve(mark)).toMatchObject({
    pending: true,
    messageId: '',
    quote: '暗号蓝信封'
  })
})
