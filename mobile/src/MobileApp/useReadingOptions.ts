import { useCallback, useMemo, useRef, useState } from 'react'
import type { FilterPreset } from '../../../src/shared/types'
import { readingPreset } from '../../../src/shared/reading-preset'

// Local reading choices, like font size. Never add unknown keys to the native backup schema.
const storageKey = 'coc-reading-v1'
const defaults = {
  hideEmpty: true,
  hideStickers: false,
  hideSystem: false,
  simplifyRolls: false,
  mergeConsecutive: false
}

function localChoices(source: unknown) {
  const choices = { ...defaults }
  if (source && typeof source === 'object') {
    for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
      const value = (source as Record<string, unknown>)[key]
      if (typeof value === 'boolean') choices[key] = value
    }
  }
  return choices
}

export function useReadingOptions(
  base: FilterPreset,
  update: (patch: Partial<FilterPreset>) => void | Promise<void>
): [FilterPreset, (patch: Partial<FilterPreset>) => Promise<void>] {
  const [extra, setExtra] = useState(() => {
    try {
      return localChoices(JSON.parse(localStorage.getItem(storageKey) || '{}'))
    } catch {
      return { ...defaults }
    }
  })
  const latest = useRef(extra)
  const merged = useMemo(() => readingPreset({ ...base, ...extra }), [base, extra])
  const save = useCallback(
    async (patch: Partial<FilterPreset>) => {
      // 原生只存 hideImages。关闭时先清除旧的本地表情偏好，避免重开后再次覆盖。
      // 新开启只写原生设置，慢写、回滚和重试都跟随同一笔事务。
      const native = { ...patch }
      for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) delete native[key]
      const local =
        patch.hideImages === false && latest.current.hideStickers ? { ...patch, hideStickers: false } : patch
      if (Object.keys(local).some((key) => Object.prototype.hasOwnProperty.call(defaults, key))) {
        const next = localChoices({ ...latest.current, ...local })
        try {
          localStorage.setItem(storageKey, JSON.stringify(next))
        } catch {
          throw new Error('本机无法保存阅读选项，请检查可用空间。')
        }
        latest.current = next
        setExtra(next)
      }
      if (Object.keys(native).length) await update(native)
    },
    [update]
  )
  return [merged, save]
}
