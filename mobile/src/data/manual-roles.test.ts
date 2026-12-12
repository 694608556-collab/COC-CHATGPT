import { describe, expect, it } from 'vitest'
import { applyLogAction, moveLog, prepareManual, reconcileLog, roster } from '../../../src/shared/logbook'
import { manualRolePlan, savedManualRoles, type SyncRoles } from '../../../src/shared/manual-roles'
import type { SessionRecord } from '../../../src/shared/types'

const input =
  '海风: 01-01 18:02:05\r\n台词\r\n第二行\r\n海风: 01-01 18:02:09\r\n好\r\n塔(88992): 01-01 18:02:30\r\n投骰'
function row(id: string, manualContent = input): SessionRecord {
  return prepareManual({
    id,
    moduleId: 'g',
    name: id,
    sequenceNo: 1,
    order: 1,
    sourceType: 'manual',
    status: 'manual',
    dateSource: 'none',
    createdAt: '',
    updatedAt: '',
    manualContent
  })
}
function set(r: SessionRecord, key: string, name: string, role: string) {
  return applyLogAction([r], r.id, { kind: 'rename', scope: 'session', name, role, key })[0]!
}
const src = set(set(row('a'), 'name:海风', '本场化名', 'PC'), 'qq:88992', '测试骰', '骰子')
function sync(records: SessionRecord[], options: Partial<SyncRoles> = {}) {
  return applyLogAction(records, 'a', {
    kind: 'syncManualRoles',
    keys: ['name:海风', 'qq:88992'],
    overwrite: false,
    ...options
  })
}
const roles = (r: SessionRecord) => roster([r]).map((m) => m.role)
const online: SessionRecord = {
  ...row('net'),
  sourceType: 'online',
  status: 'valid',
  manualContent: undefined,
  link: 'https://example.org/'
}

describe('手动场次身份同步', () => {
  it('可只选一人，默认只补空缺，明确覆盖才更新冲突，反复同步不重写', () => {
    const target = set(row('b'), 'name:海风', '另一称呼', 'KP')
    const conflict = manualRolePlan([src, target], src).choices.get('name:海风')!.conflicts
    expect(conflict).toEqual([{ id: 'b', name: 'b', role: 'KP' }])
    const output = sync([src, target, online])
    expect(output[0]).toBe(src)
    expect(output[2]).toBe(online)
    expect(roles(output[1]!)).toEqual(['KP', '骰子'])
    expect(sync(output)[1]).toBe(output[1])
    const updated = sync([src, target], { keys: ['name:海风'], overwrite: true })[1]!
    expect(roles(updated)).toEqual(['PC', ''])
    expect(updated.manualContent).toBe(input)
    expect(updated.rawContent!.messages.map((m) => m.displayName)).toEqual(['另一称呼', '另一称呼', '塔'])
  })
  it('账号相同可改名，账号不同不串人，同一场有无法区分的重名则跳过', () => {
    const alt = row('b', input.replace('塔(88992)', '另一个名字(88992)'))
    const same = row('c', input.replace('塔(88992)', '塔(88993)'))
    const mixed = row('d', input.replace('塔(88992)', '海风(88993)'))
    const out = sync([src, alt, same, mixed], { overwrite: true })
    expect(roles(out[1]!)).toEqual(['PC', '骰子'])
    expect(out[1]!.rawContent!.messages[2]!.displayName).toBe('另一个名字')
    expect(roles(out[2]!)).toEqual(['PC', ''])
    expect(out[3]).toBe(mixed)
    expect(manualRolePlan([src, mixed], src).choices.get('name:海风')!.ambiguous).toBe(1)
  })
  it('只更新身份元数据，完整保留单条称呼、改写、删除及附件', () => {
    const current = row('b')
    current.rawContent!.messages[0]!.images.push({ url: 'https://example.org/a.webp' })
    const edit = applyLogAction([current], 'b', {
      kind: 'edit',
      scope: 'one',
      id: 'manual-0',
      name: '另一个人',
      text: '新词\r\n全文'
    })[0]!
    const deleted = applyLogAction([edit], 'b', { kind: 'delete', id: 'manual-1' })[0]!
    const before = JSON.stringify(deleted)
    const updated = sync([src, deleted])[1]!
    expect(JSON.stringify(deleted)).toBe(before)
    expect(updated.manualContent).toBe(input)
    expect(updated.rawContent!.messages[1]).toBe(deleted.rawContent!.messages[1])
    expect(updated.rawContent!.messages.map((m) => ({ ...m, raw: null }))).toEqual(
      deleted.rawContent!.messages.map((m) => ({ ...m, raw: null }))
    )
    expect(roles(updated)).toEqual(['PC', '骰子'])
  })
  it('只有明确允许才整理旧 QQ 文本，普通原文和不可靠的分段都不改变', () => {
    const old = { ...row('b'), rawContent: undefined }
    const plain = row('plain', '只是正文\r\n无称呼')
    const unsure = row('c', '序言\r\n' + input)
    const before = sync([src, old, plain, unsure])
    expect(before[1]).toBe(old)
    const next = sync(before, { includeUnparsed: true })
    expect(next[1]!.manualContent).toBe(input)
    expect(roles(next[1]!)).toEqual(['PC', '骰子'])
    expect(next[2]).toBe(plain)
    expect(next[3]).toBe(unsure)
  })
  it('后续沿用可启停，支持稍后批量解析，重载后不传播到在线、其他模组或移动目标', () => {
    const saved = JSON.parse(JSON.stringify(sync([src], { remember: true }))) as SessionRecord[]
    const another = { ...row('b'), moduleId: 'other' }
    expect(reconcileLog(online, undefined, saved)).toBe(online)
    expect(reconcileLog(another, undefined, saved)).toBe(another)
    expect(roles(reconcileLog(row('c'), undefined, saved))).toEqual(['PC', '骰子'])
    const old = { ...row('d'), rawContent: undefined }
    expect(
      roles(applyLogAction([...saved, old], '', { kind: 'parse', ids: ['d'], format: 'auto' })[1]!)
    ).toEqual(['PC', '骰子'])
    const moved = moveLog({ ...saved[0]!, moduleId: 'other' }, saved[0]!, [])
    expect(savedManualRoles([moved], 'other').size).toBe(0)
    const cleared = sync(saved, { remember: false })
    expect(roles(reconcileLog(row('b'), undefined, cleared))).toEqual(['', ''])
    expect(roles(cleared[0]!)).toEqual(['PC', '骰子'])
  })
  it('拒绝空名单、伪造或重复成员、在线来源、过期场次和混合模组', () => {
    for (const keys of [[], ['name:本场化名'], ['name:海风', 'name:海风']])
      expect(() => sync([src], { keys })).toThrow()
    expect(() => sync([{ ...online, id: 'a' }, row('b')])).toThrow()
    expect(() => sync([row('b')])).toThrow()
    expect(() => sync([src, { ...row('b'), moduleId: 'other' }])).toThrow()
  })
})
