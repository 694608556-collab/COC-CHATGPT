import { useState, type MouseEvent, type PointerEvent } from 'react'

type Point = { x: number; y: number; time: number }
type Contact = Point & { pointer: number; released: boolean }
type Tap = Point & { id: string }

/** WebKit can send two separate detail=1 clicks for two taps. Use completed touch
 * clicks only, so native scrolling, row gestures and long-press still take priority. */
export function tapPair() {
  let contact: Contact | undefined
  let last: Tap | undefined
  const clear = () => {
    contact = undefined
    last = undefined
  }
  const track = {
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== 'touch' || !event.isPrimary) return clear()
      contact = {
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        released: false
      }
    },
    onPointerMoveCapture(event: PointerEvent<HTMLElement>) {
      if (
        contact &&
        event.pointerId === contact.pointer &&
        !contact.released &&
        Math.hypot(contact.x - event.clientX, contact.y - event.clientY) > 9
      )
        clear()
    },
    onPointerCancelCapture: clear,
    onPointerUpCapture(event: PointerEvent<HTMLElement>) {
      if (
        !contact ||
        event.pointerId !== contact.pointer ||
        event.timeStamp - contact.time > 450 ||
        Math.hypot(contact.x - event.clientX, contact.y - event.clientY) > 9
      )
        return clear()
      contact.released = true
    }
  }
  function matched(id: string, event: MouseEvent<HTMLElement>) {
    if (!contact?.released || event.detail !== 1 || event.defaultPrevented) {
      clear()
      return false
    }
    const next = { id, x: contact.x, y: contact.y, time: event.timeStamp }
    const second =
      last &&
      last.id === id &&
      next.time >= last.time &&
      next.time - last.time <= 320 &&
      Math.hypot(next.x - last.x, next.y - last.y) <= 24
    contact = undefined
    last = second ? undefined : next
    return !!second
  }
  return { track, matched }
}

export function useTapPair() {
  return useState(tapPair)[0]
}
