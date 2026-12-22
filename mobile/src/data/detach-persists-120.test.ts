import { expect, it, vi } from 'vitest'
import { createEmptyCharacter } from '../../../src/shared/coc-rules'
import { previewBackup } from './backup'
import { moduleDraft } from './character-links'
import { applyEdit, saveEdit } from './edit'
import { exampleBackup } from './fixtures'

it('旧名单里保留 PC/PL，取消归属后仅改模组名不会在本地或提交给原生时重挂，明确重选则恢复关联', async () => {
  const seed = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
  const card = createEmptyCharacter({ name: '公开角色', edition: 7, moduleIds: [] })
  const first = await applyEdit(seed, { kind: 'character', value: card })
  const m = seed.modules[0]!
  const pair = { pc: '初始角色名', pl: '玩家一', characterId: card.id }
  const joined = await applyEdit(first, { kind: 'module', value: { ...m, pairs: [pair] } })
  const getCard = (s: typeof joined) => s.characters.find((c) => c.id === card.id)!
  expect(getCard(joined).moduleIds).toEqual([m.id])
  const detached = await applyEdit(joined, {
    kind: 'character',
    value: { ...getCard(joined), moduleIds: [], moduleId: undefined }
  })
  const old = detached.modules[0]!
  expect(old.pairs).toEqual([pair])
  const clean = moduleDraft(old, old, detached.characters)
  const names = [{ pc: pair.pc, pl: pair.pl }]
  expect(clean.pairs).toEqual(names)
  const port = {
    commitEntity: vi.fn(),
    commitModule: vi.fn().mockResolvedValue({ revision: 8, exportedAt: new Date().toISOString() })
  }
  const changed = await saveEdit(port, detached, { kind: 'module', value: { ...old, name: '只改名字' } }, 7)
  expect(getCard(changed.snapshot).moduleIds).toEqual([])
  expect(port.commitModule).toHaveBeenCalledWith({
    value: expect.objectContaining({ pairs: names }),
    expectedRevision: 7
  })
  expect(port.commitModule.mock.calls[0]![0].value.pairs[0]).not.toHaveProperty('characterId')
  const again = await saveEdit(
    port,
    detached,
    { kind: 'module', value: { ...clean, pairs: [pair] }, fromCleanDraft: true },
    7
  )
  expect(getCard(again.snapshot).moduleIds).toEqual([m.id])
  expect(port.commitModule).toHaveBeenLastCalledWith({
    value: expect.objectContaining({ pairs: [pair] }),
    expectedRevision: 7
  })
  expect(getCard(detached).moduleIds).toEqual([])
  expect(old.pairs).toEqual([pair])
})
