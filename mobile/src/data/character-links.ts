import type { CharacterData, ModuleRecord } from '../../../src/shared/types'

/** Some desktop backups carried just a single primary key. Preserve it until explicitly unchecked. */
export function hasLegacyPrimary(card: CharacterData): boolean {
  return !!card.moduleId && !card.moduleIds.includes(card.moduleId)
}

export function characterDraft(card: CharacterData, modules: ModuleRecord[]): CharacterData {
  const available = new Set(modules.map((m) => m.id))
  const ids = hasLegacyPrimary(card) ? [card.moduleId!, ...card.moduleIds] : card.moduleIds
  const moduleIds = [...new Set(ids.filter((id) => available.has(id)))]
  return { ...card, moduleIds, moduleId: moduleIds[0] }
}

/** Only discard stale links carried over from the saved card. Reject newly introduced invalid IDs. */
export function editedLinks(
  card: CharacterData,
  previous: CharacterData | undefined,
  modules: ModuleRecord[]
) {
  const available = new Set(modules.map((m) => m.id))
  const old = new Set([...(previous?.moduleIds ?? []), previous?.moduleId])
  if (
    [...card.moduleIds, card.moduleId].some((id) => id !== undefined && !available.has(id) && !old.has(id))
  ) {
    throw new Error('模组归属已变化，请重新打开角色卡后再保存。')
  }
  // An empty moduleIds list is an explicit detach on a modern card. A saved legacy
  // primary, on the other hand, has never been represented in that list.
  const keepLegacy = previous && hasLegacyPrimary(previous) && previous.moduleId === card.moduleId
  const ids = keepLegacy ? [card.moduleId!, ...card.moduleIds] : card.moduleIds
  return [...new Set(ids.filter((id) => available.has(id)))]
}

/**
 * Old PC/PL rows may still name a character after its card was detached. Preserve the
 * two names, but do not turn that old reference into a fresh selection on a rename.
 * New choices and unknown IDs are left for the usual relationship validation.
 */
export function moduleDraft(
  value: ModuleRecord,
  previous: ModuleRecord | undefined,
  cards: CharacterData[]
): ModuleRecord {
  if (!previous) return value
  const prior = new Set(previous.pairs.map((p) => p.characterId))
  const detached = new Set(
    cards
      .filter(
        (card) => prior.has(card.id) && card.moduleId !== value.id && !card.moduleIds.includes(value.id)
      )
      .map((card) => card.id)
  )
  if (!detached.size) return value
  return {
    ...value,
    pairs: value.pairs.map((p) => (p.characterId && detached.has(p.characterId) ? { pc: p.pc, pl: p.pl } : p))
  }
}
