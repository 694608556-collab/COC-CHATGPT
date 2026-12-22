import type { FilterPreset } from './types'
import { readModulePreset } from './reading-state'
import { readingPreset } from './reading-preset'
import './export-preferences.css'

export type ExportPatch = Partial<FilterPreset>

export function exportPreset(global: FilterPreset, moduleId: string, patch: ExportPatch = {}) {
  return readingPreset(readingPreset(global, readModulePreset(moduleId)), patch)
}

const options = [
  ['hideTime', '隐藏时间'],
  ['hideYearMonthDay', '隐藏年月日'],
  ['hidePlatformAccount', '隐藏平台账号'],
  ['hideDiceCommands', '隐藏掷骰指令'],
  ['hideOffTopic', '隐藏题外话'],
  ['hideImages', '隐藏图片和表情包'],
  ['hideSystem', '隐藏系统消息'],
  ['hideEmpty', '隐藏空白消息']
] as const

export function ExportPreferences({
  global,
  modules,
  value,
  change,
  disabled
}: {
  global: FilterPreset
  modules: string[]
  value: ExportPatch
  change: (patch: ExportPatch) => void
  disabled?: boolean
}) {
  const ids = Array.from(new Set(modules))
  const prefs = ids.map((id) => readModulePreset(id))
  const filters = prefs.map((mod) => readingPreset(readingPreset(global, mod), value))
  if (!filters.length) filters.push(readingPreset(global, value))
  function mode(key: keyof FilterPreset) {
    const first = !!filters[0]![key]
    return filters.some((p) => !!p[key] !== first) ? undefined : first
  }
  const simple = mode('simplifyRolls')
  const origin =
    value.simplifyRolls !== undefined
      ? '本次指定'
      : !prefs.some((p) => p?.simplifyRolls !== undefined)
        ? '全局设置'
        : ids.length > 1
          ? '各模组设置'
          : '模组设置'
  return (
    <div className="ep-box">
      <strong>判定描述</strong>
      <div role="group" aria-label="本次导出的判定描述" className="ep-row">
        {(
          [
            ['沿用设置', undefined],
            ['原始描述', false],
            ['简化描述', true]
          ] as const
        ).map(([label, choice]) => (
          <button
            key={label}
            type="button"
            disabled={disabled}
            aria-pressed={choice === value.simplifyRolls}
            onClick={() => {
              const patch = { ...value }
              if (choice === undefined) delete patch.simplifyRolls
              else patch.simplifyRolls = choice
              change(patch)
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <small aria-live="polite">
        {simple === undefined
          ? '各模组分别沿用自己的描述'
          : '将导出' + (simple ? '简化描述' : '原始描述') + '（' + origin + '）'}
        。仅本次生效。
      </small>
      <details>
        <summary>其他正文过滤选项</summary>
        <div className="ep-checks">
          {options.map(([key, label]) => {
            const active = mode(key)
            return (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={active === true}
                  disabled={disabled}
                  ref={(el) => {
                    if (el) el.indeterminate = active === undefined
                  }}
                  onChange={(e) => change({ ...value, [key]: e.target.checked })}
                />
                {label}
              </label>
            )
          })}
        </div>
        <button type="button" className="ep-reset" disabled={disabled} onClick={() => change({})}>
          恢复沿用设置
        </button>
      </details>
    </div>
  )
}
