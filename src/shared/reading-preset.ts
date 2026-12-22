import type { FilterPreset } from './types'

export const MEDIA_LABEL = '隐藏图片和表情包'
export const SYSTEM_HINT = '系统消息包括群通知、撤回消息和成员进退群提示。隐藏回复、@ 提及等 CQ 代码时保留正文。'

/** 旧库的两项偏好任一开启就沿用。显式修改任一项会同时切换两项。
 * 仍传递两个布尔值，保证旧正文中的混排文字、搜索和导出使用新过滤规则。
 */
export function readingPreset(base: FilterPreset, patch: Partial<FilterPreset> = {}): FilterPreset {
  const hasMediaPatch = patch.hideImages !== undefined || patch.hideStickers !== undefined
  const source = hasMediaPatch ? patch : base
  const hidden = source.hideImages === true || source.hideStickers === true
  return { ...base, ...patch, hideImages: hidden, hideStickers: hidden }
}
