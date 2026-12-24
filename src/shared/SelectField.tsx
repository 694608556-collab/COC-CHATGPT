import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import './select-field.css'

/** 下拉选项，不把显示名称当作存储标识。 */
export interface SelectOption {
  /** 稳定选项值，类型为 string；空串可表示尚未选择。 */
  value: string
  /** 用户可见名称，类型为 string。 */
  label: string
}

/** 桌面与移动端共用的可访问选择控件。 */
interface SelectFieldProps {
  /** 显示及读屏标签，类型为 string。 */
  label: string
  /** 当前持久化或草稿值，类型为 string。 */
  value: string
  /** 可选项，类型为 SelectOption[]。 */
  options: SelectOption[]
  /** 无匹配选项时的提示，不添加到可选列表。 */
  placeholder?: string
  /** 独立渲染的选项弹层与调用方保持同一字号。 */
  menuFontSize?: string
  /** 是否禁用，类型为 boolean | undefined。 */
  disabled?: boolean
  /** 确认选择后的回调；返回 void，不直接写入数据。 */
  onChange(value: string): void
  /** 暂停选择菜单所在的临时提示自动关闭。 */
  onOpenChange?(expanded: boolean): void
}

/**
 * 自绘下拉，避免 Android/Windows 原生选择列表使用系统字体与蓝色高亮。
 * @param props - 选项、当前值、标签、忙状态和草稿更新回调。
 * @returns 应用风格的选择按钮及打开时的视口内菜单，不依赖新式 Popover API。
 */
export function SelectField(props: SelectFieldProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const optionNodes = useRef(new Map<string, HTMLButtonElement>())
  const [expanded, setExpanded] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const onOpenChange = props.onOpenChange
  useEffect(() => {
    if (!expanded || !onOpenChange) return
    onOpenChange(true)
    return () => onOpenChange(false)
  }, [expanded, onOpenChange])
  const selectedIndex = props.options.findIndex((option) => option.value === props.value)
  const selected = props.options[selectedIndex]

  /** @returns 无返回值；关闭菜单并将键盘焦点交回触发按钮。 */
  function close() {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }

  /** @returns 无返回值；从当前选项打开菜单，必要时翻到按钮上方。 */
  function open() {
    if (props.disabled || !props.options.length || !trigger.current) return
    setHighlight(Math.max(0, selectedIndex))
    setExpanded(true)
  }

  // 菜单脱离滚动容器。按实际内容高度和可见视口决定展开方向，滚动或软键盘收起时跟随按钮。
  useLayoutEffect(() => {
    if (!expanded) return
    const viewport = window.visualViewport
    function place() {
      const anchor = trigger.current
      const menu = list.current
      if (!anchor || !menu) return
      const rect = anchor.getBoundingClientRect()
      const top = (viewport?.offsetTop ?? 0) + 12
      const left = (viewport?.offsetLeft ?? 0) + 12
      const bottom = top + (viewport?.height ?? innerHeight) - 24
      const right = left + (viewport?.width ?? innerWidth) - 24
      if (rect.bottom < top || rect.top > bottom) {
        setExpanded(false)
        return
      }
      const width = Math.min(rect.width, right - left)
      menu.style.width = width + 'px'
      menu.style.left = Math.max(left, Math.min(rect.left, right - width)) + 'px'
      const below = bottom - rect.bottom - 5
      const above = rect.top - top - 5
      const desired = Math.min(menu.scrollHeight + 2, 288)
      const upward = below < desired && above > below
      let height = Math.min(desired, bottom - top, Math.max(56, above, below))
      // 长菜单优先露出完整选项，避免首屏恰好截断下一行文字。
      if (menu.scrollHeight + 2 > height) {
        let fit = 0
        for (const row of menu.children) {
          const end = (row as HTMLElement).offsetTop + (row as HTMLElement).offsetHeight + 7
          if (end > height) break
          fit = end
        }
        if (fit) height = fit
      }
      menu.style.maxHeight = height + 'px'
      const y = upward ? rect.top - 5 - height : rect.bottom + 5
      menu.style.top = Math.max(top, Math.min(y, bottom - height)) + 'px'
    }
    function follow(event: Event) {
      if (event.target !== list.current) place()
    }
    place()
    document.addEventListener('scroll', follow, true)
    window.addEventListener('resize', place)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      document.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', place)
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
    }
  }, [expanded, props.options.length])

  /** @param value - 用户选择的稳定选项值。 @returns 无返回值；禁用期间不更新草稿。 */
  function choose(value: string) {
    if (props.disabled) return
    props.onChange(value)
    close()
  }

  useLayoutEffect(() => {
    if (!expanded) return
    const option = optionNodes.current.get(props.options[highlight]?.value ?? '')
    option?.focus({ preventScroll: true })
    // 只滚动菜单内部，不让键盘移动选项时把编辑页面一起拉动。
    if (option && list.current) {
      if (option.offsetTop < list.current.scrollTop) list.current.scrollTop = option.offsetTop
      else if (option.offsetTop + option.offsetHeight > list.current.scrollTop + list.current.clientHeight)
        list.current.scrollTop = option.offsetTop + option.offsetHeight - list.current.clientHeight
    }
  }, [expanded, highlight])

  useEffect(() => {
    if (props.disabled) setExpanded(false)
  }, [props.disabled])

  useEffect(() => {
    if (!expanded) return
    /** @param event - 点击或触摸菜单外部的事件。 @returns 无返回值；不阻止目标正常操作。 */
    function outside(event: Event) {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !list.current?.contains(target)) setExpanded(false)
    }
    /** @returns 无返回值；后台/返回关闭菜单，不改变当前选项。 */
    function dismiss() {
      setExpanded(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('touchstart', outside)
    document.addEventListener('focusin', outside)
    window.addEventListener('logbook-dropdown-close', dismiss)
    window.addEventListener('logbook-gesture-reset', dismiss)
    window.addEventListener('pagehide', dismiss)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('touchstart', outside)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('logbook-dropdown-close', dismiss)
      window.removeEventListener('logbook-gesture-reset', dismiss)
      window.removeEventListener('pagehide', dismiss)
    }
  }, [expanded])

  /**
   * 在菜单中移动键盘焦点；Esc 只关闭菜单，不触发编辑丢弃。
   * @param event - 当前选项的键盘事件。
   * @param index - 当前焦点选项索引。
   * @returns 无返回值。
   */
  function optionKey(event: KeyboardEvent, index: number) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'Tab') {
      close()
      return
    }
    let next = index
    if (event.key === 'ArrowDown') next = (index + 1) % props.options.length
    else if (event.key === 'ArrowUp') next = (index + props.options.length - 1) % props.options.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = props.options.length - 1
    else return
    event.preventDefault()
    setHighlight(next)
  }

  return (
    <div className="field dropdown-field">
      <label htmlFor={id}>{props.label}</label>
      <button
        id={id}
        ref={trigger}
        type="button"
        className="dropdown-trigger"
        role="combobox"
        disabled={props.disabled}
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id + '-options' : undefined}
        onClick={() => (expanded ? close() : open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            open()
          }
        }}
      >
        <span>{selected?.label ?? props.placeholder ?? ''}</span>
        <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
      </button>
      {expanded &&
        createPortal(
          <div
            id={id + '-options'}
            ref={list}
            className="dropdown-options"
            style={{ fontSize: props.menuFontSize }}
            data-app-dropdown
            role="listbox"
            aria-label={props.label}
          >
            {props.options.map((option, index) => (
              <button
                key={option.value}
                ref={(node) => {
                  if (node) optionNodes.current.set(option.value, node)
                  else optionNodes.current.delete(option.value)
                }}
                type="button"
                role="option"
                aria-selected={props.value === option.value}
                className={index === highlight ? 'highlighted' : ''}
                disabled={props.disabled}
                tabIndex={-1}
                onPointerMove={(event) => {
                  if (event.pointerType === 'mouse' && highlight !== index) setHighlight(index)
                }}
                onClick={() => choose(option.value)}
                onKeyDown={(event) => optionKey(event, index)}
              >
                <span>{option.label}</span>
                {props.value === option.value && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>,
          trigger.current?.closest('.lb-dialog') ?? document.body
        )}
    </div>
  )
}
