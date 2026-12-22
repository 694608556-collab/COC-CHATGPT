import { useLayoutEffect, useRef } from 'react'

/** Keep both kinds of file preview modal, even after a native picker takes
 * focus away. A nested confirmation temporarily owns the keyboard. */
export function usePreviewFocus(
  open: boolean,
  triggerSelector: string,
  busy: boolean,
  onCancel: () => void,
  suspended = false
) {
  const panel = useRef<HTMLElement>(null)
  const latest = useRef({ busy, onCancel, suspended })
  latest.current = { busy, onCancel, suspended }
  const returning = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const dialog = panel.current
    if (!open || !dialog) return
    const initial = document.activeElement
    const trigger =
      document.querySelector<HTMLElement>(triggerSelector) ??
      (initial instanceof HTMLElement ? initial : null)
    returning.current = null
    const focus = () => dialog.focus({ preventScroll: true })
    focus()
    const restore: Array<() => void> = []
    for (
      let outer = dialog.parentElement;
      outer?.parentElement && outer !== document.body;
      outer = outer.parentElement
    ) {
      for (const el of Array.from(outer.parentElement.children)) {
        if (!(el instanceof HTMLElement) || el === outer || el.matches('style,script,link,.confirm-backdrop'))
          continue
        const hidden = el.getAttribute('aria-hidden')
        const inert = el.hasAttribute('inert')
        el.setAttribute('inert', '')
        el.setAttribute('aria-hidden', 'true')
        restore.push(() => {
          if (!inert) el.removeAttribute('inert')
          if (hidden === null) el.removeAttribute('aria-hidden')
          else el.setAttribute('aria-hidden', hidden)
        })
      }
    }
    function guard(event: FocusEvent) {
      if (!latest.current.suspended && event.target instanceof Node && !dialog!.contains(event.target))
        focus()
    }
    function keys(event: KeyboardEvent) {
      if (latest.current.suspended || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!latest.current.busy) latest.current.onCancel()
        return
      }
      if (event.key !== 'Tab') return
      event.preventDefault()
      const controls = Array.from(
        dialog!.querySelectorAll<HTMLElement>(
          'input:enabled,button:enabled,select:enabled,textarea:enabled,a[href],[tabindex]'
        )
      ).filter(
        (el) =>
          el.tabIndex >= 0 &&
          !el.matches(':disabled') &&
          el.getClientRects().length > 0 &&
          !el.closest('[hidden],[inert],[aria-hidden="true"]')
      )
      if (!controls.length) return focus()
      const index = controls.findIndex((el) => el === document.activeElement)
      const next = event.shiftKey
        ? index <= 0
          ? controls.length - 1
          : index - 1
        : (index + 1) % controls.length
      controls[next]!.focus()
    }
    document.addEventListener('focusin', guard, true)
    window.addEventListener('keydown', keys, true)
    return () => {
      document.removeEventListener('focusin', guard, true)
      window.removeEventListener('keydown', keys, true)
      restore.reverse().forEach((reset) => reset())
      returning.current = trigger
      requestAnimationFrame(() => {
        if (returning.current !== trigger || document.activeElement !== document.body) return
        const button = trigger?.isConnected ? trigger : document.querySelector<HTMLElement>(triggerSelector)
        button?.focus({ preventScroll: true })
      })
    }
  }, [open, triggerSelector])
  useLayoutEffect(() => {
    if (suspended) return
    if (open && panel.current && !panel.current.contains(document.activeElement))
      panel.current.focus({ preventScroll: true })
    if (!open && !busy && returning.current && document.activeElement === document.body) {
      const trigger = returning.current.isConnected
        ? returning.current
        : document.querySelector<HTMLElement>(triggerSelector)
      trigger?.focus({ preventScroll: true })
      returning.current = null
    }
  }, [open, triggerSelector, busy, suspended])
  return panel
}
