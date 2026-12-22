import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { createEmptyCharacter } from '../../src/shared/coc-rules'
import { compare, readTravel, revisions, exportRoster, checkLinks } from '../../src/shared/transfer'

describe('角色卡归属与跨设备档案合并', () => {
  let db: AppDatabase
  let repo: AppRepository

  beforeEach(() => {
    db = new AppDatabase(':memory:')
    db.initialize()
    repo = new AppRepository(db, '.')
  })
  afterEach(() => db.close())

  it('只改归属、名称或技能时不丢导入的当前值和自定义伤害加值', () => {
    const a = repo.createModule({ name: '甲', playStatus: 'running' })
    const b = repo.createModule({ name: '乙', playStatus: 'running' })
    const draft = createEmptyCharacter({ name: '测试卡', edition: 7 })
    Object.assign(draft.derived, { hpCurrent: 12, mpCurrent: 14, sanCurrent: 75, db: '特殊 +3' })
    const saved = repo.saveImportedCharacter(draft)
    const linked = repo.updateCharacter(saved.id, { ...saved, moduleIds: [a.id, b.id] })
    expect(linked.derived).toEqual(draft.derived)
    const edited = structuredClone(linked)
    edited.skills[0]!.growth = 3
    edited.basic.name = '新名'
    edited.attrs.DEX += 5
    const renamed = repo.updateCharacter(edited.id, edited)
    expect(renamed.derived).toEqual(draft.derived)
    const reloaded = repo.snapshot().characters[0]!
    expect(reloaded.derived).toEqual(draft.derived)
    expect(reloaded.moduleIds).toEqual([a.id, b.id])
    expect(reloaded.skills[0]!.growth).toBe(3)
    expect(reloaded.basic.name).toBe('新名')
    const corrected = repo.updateCharacter(saved.id, {
      ...reloaded,
      attrs: { ...reloaded.attrs, CON: 30 },
      derived: { ...reloaded.derived, db: '自填 +4' }
    })
    expect(corrected.derived).toMatchObject({ hpCurrent: 8, mpCurrent: 14, sanCurrent: 75, db: '自填 +4' })
    const changedPow = repo.updateCharacter(saved.id, {
      ...corrected,
      attrs: { ...corrected.attrs, POW: 40 }
    })
    expect(changedPow.derived).toMatchObject({ hpCurrent: 8, mpCurrent: 8, sanCurrent: 40, db: '自填 +4' })
  })

  it('自动伤害加值随对应属性变化，显式修改当前数值仍检查上下界', () => {
    const c = repo.createCharacter({ edition: 7 })
    const next = repo.updateCharacter(c.id, {
      ...c,
      attrs: { ...c.attrs, STR: 80 },
      derived: { ...c.derived, hpCurrent: -2, mpCurrent: 99, sanCurrent: 99 }
    })
    expect(next.derived).toMatchObject({ hpCurrent: 0, mpCurrent: 10, sanCurrent: 50, db: '+1D4' })
  })

  it('合法主关联在旧库和合并文件中均能保留，用户主动取消时不会回填', () => {
    const a = repo.createModule({ name: '甲', playStatus: 'running' })
    const b = repo.createModule({ name: '乙', playStatus: 'running' })
    const c = repo.createCharacter({ name: '本机', edition: 7, moduleId: a.id })
    db.connection
      .prepare('UPDATE characters SET data_json=? WHERE id=?')
      .run(JSON.stringify({ ...c, moduleIds: [] }), c.id)
    const first = repo.snapshot().characters[0]!
    expect(first.moduleIds).toEqual([a.id])
    expect(repo.findCharacter(c.id).moduleIds).toEqual([a.id])
    const attached = repo.updateCharacter(c.id, { ...first, moduleIds: [a.id, b.id] })
    expect(attached.moduleIds).toEqual([a.id, b.id])
    expect(repo.updateCharacter(c.id, { ...attached, moduleIds: [] }).moduleId).toBeUndefined()
    const old = createEmptyCharacter({ name: '异机', edition: 6, moduleId: b.id })
    const pack = readTravel({
      format: 'coc-journal-1',
      exportedAt: c.createdAt,
      modules: [],
      records: [],
      marks: [],
      life: [],
      characters: [{ ...old, moduleIds: undefined }]
    })
    repo.mergeArchive(pack, ['characters:' + old.id], revisions(repo.snapshot()))
    const result = repo.snapshot()
    expect(result.characters.find((item) => item.id === old.id)).toMatchObject({
      moduleId: b.id,
      moduleIds: [b.id]
    })
    expect(compare(result, pack)).toEqual([])
  })

  it('单模组分发的角色卡不会移除本机其他关联，重发同一副本不重复显示差异', () => {
    const a = repo.createModule({ name: '本机先前关联', playStatus: 'running' })
    const b = repo.createModule({ name: '另一端单独发送的模组', playStatus: 'running' })
    const c = repo.createCharacter({ edition: 7, name: '调查员', moduleId: a.id })
    const pack = readTravel({
      format: 'coc-journal-1',
      exportedAt: c.createdAt,
      marks: [],
      life: [],
      records: [],
      modules: [b],
      characters: [{ ...c, moduleId: b.id, moduleIds: [b.id], basic: { ...c.basic, age: '26' } }]
    })
    const local = repo.snapshot()
    expect(compare(local, pack).map((item) => item.key)).toEqual(['characters:' + c.id])
    repo.mergeArchive(pack, ['characters:' + c.id], revisions(local))
    const result = repo.snapshot()
    expect(result.characters[0]).toMatchObject({
      moduleId: a.id,
      moduleIds: [a.id, b.id],
      basic: { age: '26' }
    })
    expect(compare(result, pack)).toEqual([])
    pack.characters[0]!.basic.age = '27'
    expect(compare(result, pack).map((item) => item.key)).toEqual(['characters:' + c.id])
  })

  it('解绑后单独导出该模组能在另一空库合并，并保留名单和正文', () => {
    const remote = new AppDatabase(':memory:')
    remote.initialize()
    try {
      const other = new AppRepository(remote, '.')
      const hidden = other.createCharacter({ edition: 6, name: '已解绑不导出' })
      const m = other.createModule({
        name: '范围内',
        playStatus: 'running',
        pairs: [{ pc: '保留PC', pl: '保留PL', characterId: hidden.id }]
      })
      const b = other.createModule({ name: '范围外', playStatus: 'finished' })
      const linked = other.createCharacter({ edition: 7, name: '仍有关联', moduleIds: [m.id, b.id] })
      const record = other.createRecord({ moduleId: m.id, manualContent: '测试正文' })
      const source = other.snapshot()
      const pack = readTravel({
        ...exportRoster(source, m.id),
        format: 'coc-journal-1',
        exportedAt: record.updatedAt,
        records: [record],
        marks: [],
        life: []
      })
      checkLinks(pack)
      expect(JSON.stringify(pack)).not.toContain(hidden.id)
      expect(JSON.stringify(pack)).not.toContain(b.id)
      expect(other.findModule(m.id)).toEqual(m)
      const local = repo.snapshot()
      repo.mergeArchive(
        pack,
        compare(local, pack).map((item) => item.key),
        revisions(local)
      )
      const result = repo.snapshot()
      expect(result.modules[0]!.pairs).toEqual([{ pc: '保留PC', pl: '保留PL' }])
      expect(result.characters).toEqual([{ ...linked, moduleIds: [m.id] }])
      expect(result.records[0]!.manualContent).toBe('测试正文')
      expect(compare(result, pack)).toEqual([])
    } finally {
      remote.close()
    }
  })

  it('外机模组序号与本机重叠，默认勾选后一起导入模组、角色和正文，重复文件无差异', () => {
    const a = repo.createModule({ name: '本机甲', playStatus: 'running' })
    const b = repo.createModule({ name: '本机乙', playStatus: 'running' })
    const remote = new AppDatabase(':memory:')
    remote.initialize()
    try {
      const other = new AppRepository(remote, '.')
      const c = other.createModule({ name: '外机丙', playStatus: 'running' })
      const d = other.createModule({ name: '外机丁', playStatus: 'finished' })
      const row = other.createRecord({ moduleId: c.id, manualContent: '公开正文' })
      const card = other.createCharacter({ edition: 7, name: '关联两团', moduleIds: [c.id, d.id] })
      const pack = readTravel({ ...other.snapshot(), format: 'coc-journal-1', life: [], marks: [] })
      const local = repo.snapshot()
      const changes = compare(local, pack)
      const keys = changes.filter((item) => !item.blocked && !item.conflict).map((item) => item.key)
      expect(keys).toHaveLength(4)
      expect(() => repo.mergeArchive(pack, ['characters:' + card.id], revisions(local))).toThrow(/关联/)
      expect(repo.snapshot().modules).toEqual(local.modules)
      repo.mergeArchive(pack, keys, revisions(local))
      const result = repo.snapshot()
      expect(result.modules.map((item) => [item.id, item.order])).toEqual([
        [a.id, 0],
        [b.id, 1],
        [c.id, 2],
        [d.id, 3]
      ])
      expect(result.characters[0]!.moduleIds).toEqual([c.id, d.id])
      expect(repo.findRecord(row.id).manualContent).toBe('公开正文')
      expect(compare(result, pack)).toEqual([])
      expect(() => repo.mergeArchive(pack, keys, revisions(local))).toThrow()
      const patch = { ...pack, modules: [{ ...c, name: '外机改名' }] }
      repo.mergeArchive(patch, ['modules:' + c.id], revisions(result))
      expect(repo.findModule(c.id)).toMatchObject({ order: 2, name: '外机改名' })
      expect(repo.findModule(a.id)).toEqual(a)
      expect(compare(repo.snapshot(), patch)).toEqual([])
    } finally {
      remote.close()
    }
  })
})
