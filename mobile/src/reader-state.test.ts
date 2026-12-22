import { vi, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_FILTER_PRESET } from '../../src/shared/types'
import {
  DEFAULT_STYLE,
  expandedPreset,
  readModulePreset,
  readProgress,
  readStyle,
  readingProfile,
  safeExcerpt,
  saveModulePreset,
  saveProgress,
  saveStyle
} from '../../src/shared/reading-state'

describe('1.2 阅读偏好及隐私', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      setItem: (key: string, value: string) => store.set(key, value),
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key)
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  it('进度只记发言 ID，重读可定位，损坏时失效', () => {
    saveProgress('R', 'manual-207', 104, 200)
    expect(readProgress('R')).toMatchObject({ id: 'manual-207', index: 104, total: 200 })
    expect(readProgress('R2')).toBeUndefined()
    const entry = [...store.entries()][0]!
    store.set(entry[0], JSON.stringify({ ...JSON.parse(entry[1]), index: 200 }))
    expect(readProgress('R')).toBeUndefined()
    store.set(entry[0], 'bad')
    expect(readProgress('R')).toBeUndefined()
  })
  it('模组互相独立，临时展开不泄露平台账号、不改原偏好', () => {
    const chosen = readingProfile({ ...DEFAULT_FILTER_PRESET }, '沉浸阅读')
    saveModulePreset('M', chosen)
    expect(readModulePreset('M')).toMatchObject({
      hideImages: true,
      hideStickers: true,
      hideDiceCommands: false,
      simplifyRolls: true
    })
    expect(readModulePreset('M2')).toBeUndefined()
    expect(expandedPreset(chosen)).toMatchObject({
      hideImages: false,
      hideStickers: false,
      hidePlatformAccount: true,
      hideDiceCommands: false
    })
    expect(readModulePreset('M')?.hideStickers).toBe(true)
    expect(chosen.hideDiceCommands).toBe(false)
    expect(chosen.simplifyRolls).toBe(true)
    expect(expandedPreset(chosen).simplifyRolls).toBe(false)
    saveModulePreset('M')
    expect(readModulePreset('M')).toBeUndefined()
  })
  it('本机字号和排版可恢复，损坏时不采用越界字号', () => {
    saveStyle({ ...DEFAULT_STYLE, layout: '小说', size: 135 })
    expect(readStyle()).toMatchObject({ size: 135, layout: '小说' })
    saveStyle({ ...DEFAULT_STYLE, size: -5 })
    expect(readStyle()).toEqual(DEFAULT_STYLE)
  })
  it('摘录去除图片路径、分享链接和平台号码，保留短检定结果', () => {
    const clean = safeExcerpt(
      '掷骰 96/99\n<img src="file:///C:/secret folder/name.png"/> QQ 123456789\nhttps://example.invalid/?key=hidden#111111'
    )
    expect(clean).toContain('掷骰 96/99')
    expect(clean).not.toMatch(/secret|123456789|hidden|111111|\.png/)
  })
})
