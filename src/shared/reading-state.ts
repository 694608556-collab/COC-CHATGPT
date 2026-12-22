import type { FilterPreset } from './types'
import { readingPreset } from './reading-preset'

export interface Progress {
  id: string
  index: number
  total: number
  updatedAt: number
}
export type ReaderStyle = {
  layout: '卡片' | '紧凑' | '小说'
  paper: '跟随应用' | '暖纸' | '夜读'
  size: number
  line: number
  padding: number
  gap: number
  width: number
  names: '主题色' | '墨色' | '茶色'
}
export const DEFAULT_STYLE: ReaderStyle = {
  layout: '卡片',
  paper: '跟随应用',
  size: 100,
  line: 175,
  padding: 14,
  gap: 12,
  width: 710,
  names: '主题色'
}

const positionKey = 'coc-reader-position-v1/'
const moduleKey = 'coc-reader-preset-v1/'
const styleKey = 'coc-reader-style-v1'

// 仅存本机阅读偏好、稳定发言 ID 和进度。不写正文、姓名、链接或批注。
function read(key: string) {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {
    /* 损坏或系统禁止访问时使用默认值 */
  }
}

export function readProgress(recordId: string): Progress | undefined {
  const data = read(positionKey + recordId)
  if (
    !data ||
    typeof data.id !== 'string' ||
    !data.id ||
    typeof data.index !== 'number' ||
    !Number.isSafeInteger(data.index) ||
    data.index < 0 ||
    typeof data.total !== 'number' ||
    !Number.isSafeInteger(data.total) ||
    data.total <= data.index ||
    typeof data.updatedAt !== 'number' ||
    !Number.isFinite(data.updatedAt)
  )
    return
  return { id: data.id, index: data.index, total: data.total, updatedAt: data.updatedAt }
}

export function saveProgress(recordId: string, id: string, index: number, total: number) {
  localStorage.setItem(positionKey + recordId, JSON.stringify({ id, index, total, updatedAt: Date.now() }))
}

export function readStyle(): ReaderStyle {
  const value = read(styleKey)
  const style = { ...DEFAULT_STYLE }
  if (!value) return style
  if (value.layout === '小说' || value.layout === '紧凑') style.layout = value.layout
  if (value.paper === '暖纸' || value.paper === '夜读') style.paper = value.paper
  if (value.names === '墨色' || value.names === '茶色') style.names = value.names
  const ranges = {
    size: [85, 145],
    line: [120, 240],
    padding: [0, 48],
    gap: [0, 28],
    width: [360, 980]
  } as const
  for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
    const n = value[key]
    if (typeof n === 'number' && n >= ranges[key][0] && n <= ranges[key][1]) style[key] = n
  }
  return style
}
export function saveStyle(style: ReaderStyle) {
  localStorage.setItem(styleKey, JSON.stringify(style))
}

const filterKeys = [
  'hideImages',
  'hideStickers',
  'hideSystem',
  'simplifyRolls',
  'hideTime',
  'hidePlatformAccount',
  'hideYearMonthDay',
  'hideOffTopic',
  'hideDiceCommands',
  'hideEmpty',
  'mergeConsecutive'
] as const
export function readModulePreset(moduleId: string): Partial<FilterPreset> | undefined {
  const data = read(moduleKey + moduleId)
  if (!data) return
  const patch: Partial<FilterPreset> = {}
  for (const key of filterKeys) if (typeof data[key] === 'boolean') patch[key] = data[key]
  return Object.keys(patch).length ? patch : undefined
}
export function saveModulePreset(moduleId: string, preset?: Partial<FilterPreset>) {
  if (!preset) localStorage.removeItem(moduleKey + moduleId)
  else localStorage.setItem(moduleKey + moduleId, JSON.stringify(preset, [...filterKeys]))
}

// 只暂时展开过滤内容。隐藏账号和用户已删除发言的规则仍有效。
export function expandedPreset(base: FilterPreset): FilterPreset {
  return readingPreset(base, {
    hideTime: false,
    hideYearMonthDay: false,
    hideImages: false,
    hideDiceCommands: false,
    hideOffTopic: false,
    hideEmpty: false,
    hideSystem: false,
    simplifyRolls: false,
    mergeConsecutive: false
  })
}
export function readingProfile(base: FilterPreset, name: '原始记录' | '跑团阅读' | '沉浸阅读') {
  if (name === '原始记录') return expandedPreset(base)
  return readingPreset(base, {
    hideTime: true,
    hideYearMonthDay: true,
    hidePlatformAccount: true,
    hideImages: true,
    hideSystem: true,
    hideEmpty: true,
    hideOffTopic: name !== '跑团阅读',
    hideDiceCommands: false,
    simplifyRolls: name === '沉浸阅读',
    mergeConsecutive: name === '沉浸阅读'
  })
}

// 分享内容从可见发言重建，不包含私人批注、原链接、图片路径或平台账号元数据。
export function safeExcerpt(text: string) {
  return text
    .replace(/<img\b[^>]*>/gi, '[图片]')
    .replace(/(?:https?:\/\/|file:\/\/|[a-z]:[\\/])\S+/gi, '[链接已隐藏]')
    .replace(/\b\d{5,12}\b/g, '[号码已隐藏]')
}
