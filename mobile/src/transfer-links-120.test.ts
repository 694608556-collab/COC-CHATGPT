import { expect, it } from 'vitest'
import { createEmptyCharacter } from '../../src/shared/coc-rules'
import { readTravel, compare, mergeLibrary, exportRoster, checkLinks } from '../../src/shared/transfer'
import { exampleBackup } from './data/fixtures'

it('合并旧主关联、异机同序号模组，保留本机排序且再次导入无差异', () => {
  const first = { ...exampleBackup().modules[0]!, order: 4, playStatus: 'running' as const }
  const incoming = { ...first, id: 'm2', name: '外机模组', order: 4 }
  const card = createEmptyCharacter({ edition: 7, name: '旧角色', moduleId: incoming.id })
  const pack = readTravel({
    format: 'coc-journal-1',
    exportedAt: card.createdAt,
    marks: [],
    life: [],
    records: [],
    modules: [incoming],
    characters: [{ ...card, moduleIds: undefined }]
  })
  const base = { modules: [first], characters: [], records: [] }
  const keys = compare(base, pack).map((change) => change.key)
  expect(keys).toHaveLength(2)
  expect(() => mergeLibrary(base, pack, ['characters:' + card.id])).toThrow(/关联/)
  const next = mergeLibrary(base, pack, keys)
  expect(next.modules.map((item) => [item.id, item.order])).toEqual([
    [first.id, 4],
    [incoming.id, 5]
  ])
  expect(next.characters[0]).toMatchObject({ moduleId: incoming.id, moduleIds: [incoming.id] })
  expect(compare(next, pack)).toEqual([])
  const changed = { ...pack, modules: [{ ...incoming, order: 0, name: '只改名称' }] }
  const edited = mergeLibrary(next, changed, ['modules:' + incoming.id])
  expect(edited.modules[1]).toMatchObject({ name: '只改名称', order: 5 })
  expect(compare(edited, changed)).toEqual([])
  expect(base.modules).toEqual([first])
  expect(pack.modules[0]!.order).toBe(4)
})

it('按单模组导出后可导入空库，保留 PC/PL 名单，不携带已解除关联的角色信息', () => {
  const m = { ...exampleBackup().modules[0]!, playStatus: 'running' as const }
  const b = { ...m, id: 'm2', name: '其他模组', order: 1 }
  const detached = createEmptyCharacter({ edition: 7, name: '不导出的角色', moduleId: b.id })
  const linked = createEmptyCharacter({ edition: 6, name: '仍有关联的角色', moduleIds: [b.id, m.id] })
  const pairs = [
    { pc: '原有姓名', pl: '原有玩家', characterId: detached.id },
    { pc: '当前姓名', pl: '当前玩家', characterId: linked.id }
  ]
  const source = { modules: [{ ...m, pairs }, b], characters: [detached, linked], records: [] }
  const before = structuredClone(source)
  const pack = readTravel({
    format: 'coc-journal-1',
    exportedAt: linked.createdAt,
    marks: [],
    life: [],
    records: [],
    ...exportRoster(source, m.id)
  })
  checkLinks(pack)
  const empty = { modules: [], characters: [], records: [] }
  const next = mergeLibrary(
    empty,
    pack,
    compare(empty, pack).map((change) => change.key)
  )
  expect(next.modules).toHaveLength(1)
  expect(next.modules[0]!.pairs).toEqual([{ pc: '原有姓名', pl: '原有玩家' }, pairs[1]])
  expect(next.characters).toEqual([{ ...linked, moduleId: m.id, moduleIds: [m.id] }])
  expect(JSON.stringify(pack)).not.toContain(detached.id)
  expect(JSON.stringify(pack)).not.toContain('不导出的角色')
  expect(source).toEqual(before)
  expect(exportRoster(source, '')).toEqual({ modules: source.modules, characters: source.characters })
  const broken = { ...source, characters: [linked] }
  expect(() => checkLinks({ ...exportRoster(broken, m.id), records: [] })).toThrow(/关联/)
})
