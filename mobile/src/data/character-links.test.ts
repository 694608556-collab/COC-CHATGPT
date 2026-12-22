import { describe, expect, it } from 'vitest'
import { createEmptyCharacter, convertCharacterEdition } from '../../../src/shared/coc-rules'
import { applyEdit, saveEdit } from './edit'
import { applyAction } from './actions'
import { previewBackup } from './backup'
import { characterDraft } from './character-links'
import { exampleBackup } from './fixtures'
import type { CharacterData } from '../../../src/shared/types'

async function fixture() {
  const source = exampleBackup()
  source.modules.push({ ...source.modules[0]!, id: 'm2', name: '乙', order: 1 })
  const current = (await previewBackup(new TextEncoder().encode(JSON.stringify(source)))).snapshot
  const first = createEmptyCharacter({ edition: 6, name: '公开角色', moduleIds: ['m1', 'm2'] })
  const c = convertCharacterEdition(first, 7)
  c.skills[0] = { ...c.skills[0]!, base: 12, occupation: 19, interest: 8, growth: 20, hidden: true }
  c.derived.db = '自定义加值'
  c.weapons = [{ name: '武器', damage: '1D6' }]
  current.characters = [c]
  return current
}

describe('角色模组归属与旧备份兼容', () => {
  it.each(['m1', 'm2'])('删除 %s 时仅解绑此模组，仍可保存另一归属', async (id) => {
    const start = await fixture()
    const old = start.characters[0]!
    const reduced = await applyAction(start, { type: 'delete', kind: 'module', id })
    const c = reduced.characters[0]!
    const remaining = id === 'm1' ? 'm2' : 'm1'
    expect(c).toEqual({ ...old, moduleIds: [remaining], moduleId: remaining })
    const next = await applyEdit(reduced, { kind: 'character', value: c })
    expect(next.characters[0]).toMatchObject({ ...c, updatedAt: expect.any(String) })
    expect(old.moduleIds).toEqual(['m1', 'm2'])
  })

  it('仅有主关联的旧版卡片编辑、删除其它模组、再次关联或主动解除时均保留正确选择', async () => {
    const start = await fixture()
    const old = start.characters[0]!
    old.moduleIds = []
    const draft = characterDraft(old, start.modules)
    expect(draft.moduleIds).toEqual(['m1'])
    const partial = await applyAction(start, { type: 'delete', kind: 'module', id: 'm2' })
    expect(partial.characters[0]).toMatchObject({ moduleId: 'm1', moduleIds: ['m1'] })
    const kept = await applyEdit(start, { kind: 'character', value: old })
    expect(kept.characters[0]!.moduleIds).toEqual(['m1'])
    const added = await applyEdit(start, { kind: 'character', value: { ...draft, moduleIds: ['m1', 'm2'] } })
    expect(added.characters[0]!.moduleIds).toEqual(['m1', 'm2'])
    const removed = await applyEdit(start, {
      kind: 'character',
      value: { ...draft, moduleIds: [], moduleId: undefined }
    })
    expect(removed.characters[0]!.moduleIds).toEqual([])
    expect(removed.characters[0]!.moduleId).toBeUndefined()
  })

  it('只清理原有的失效关联，保留快照和技能点分配，携带原修订号并拒绝新坏引用', async () => {
    const start = await fixture()
    const old = start.characters[0]!
    old.moduleIds = ['missing', 'm1']
    old.moduleId = 'missing'
    const before = JSON.stringify(start)
    const draft = characterDraft(old, start.modules)
    expect(draft.moduleIds).toEqual(['m1'])
    const result = await saveEdit(
      {
        commitModule: async () => {
          throw new Error('不应修改模组')
        },
        commitEntity: async ({ edit, expectedRevision }) => {
          expect(expectedRevision).toBe(12)
          expect(edit.kind).toBe('character')
          const c = edit.value as CharacterData
          expect(c.moduleIds).toEqual(['m1', 'm2'])
          expect(c).toMatchObject({
            moduleId: 'm1',
            skills: old.skills,
            attrs: old.attrs,
            editionSnapshots: old.editionSnapshots,
            derived: old.derived,
            weapons: old.weapons
          })
          return { revision: 13, exportedAt: c.updatedAt }
        }
      },
      start,
      { kind: 'character', value: { ...old, moduleIds: ['missing', 'm1', 'm2'] } },
      12
    )
    expect(result.snapshot.characters[0]!.moduleIds).toEqual(['m1', 'm2'])
    await expect(
      applyEdit(start, { kind: 'character', value: { ...old, moduleIds: ['newMissing'] } })
    ).rejects.toThrow('模组归属')
    expect(JSON.stringify(start)).toEqual(before)
  })
})
