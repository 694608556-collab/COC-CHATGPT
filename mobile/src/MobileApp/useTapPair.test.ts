import { expect, it } from 'vitest'
import type { PointerEvent, MouseEvent } from 'react'
import { tapPair } from './useTapPair'

const point = (at: number, x = 80, kind = 'touch') =>
  ({
    pointerType: kind,
    isPrimary: true,
    pointerId: 1,
    timeStamp: at,
    clientX: x,
    clientY: 16
  }) as PointerEvent<HTMLElement>
const click = (at: number, detail = 1) => ({ timeStamp: at, detail }) as MouseEvent<HTMLElement>
function setup() {
  const { track, matched } = tapPair()
  function touch(id: string, time: number, x = 80, length = 40, kind = 'touch', detail = 1) {
    track.onPointerDownCapture(point(time, x, kind))
    track.onPointerUpCapture(point(time + length, x, kind))
    return matched(id, click(time + length, detail))
  }
  return { touch, track, matched }
}
it('iOS 可信触摸产生两个单击时同一目标才打开一次', () => {
  const { touch } = setup()
  expect(touch('a', 1)).toBe(false)
  expect(touch('a', 168, 90)).toBe(true)
  expect(touch('a', 225)).toBe(false)
  expect(touch('b', 320)).toBe(false)
  expect(touch('b', 400, 131)).toBe(false)
  expect(touch('b', 850, 130)).toBe(false)
  expect(touch('b', 945, 130, 30, 'touch', 2)).toBe(false)
})
it('滑动、长按、多指、取消、鼠标与键盘不触发短触兜底', () => {
  const { touch, track, matched } = setup()
  expect(touch('a', 1)).toBe(false)
  track.onPointerDownCapture(point(60))
  track.onPointerMoveCapture(point(66, 120))
  track.onPointerUpCapture(point(78))
  expect(matched('a', click(86))).toBe(false)
  expect(touch('a', 120)).toBe(false)
  track.onPointerDownCapture(point(170))
  track.onPointerCancelCapture()
  expect(matched('a', click(185))).toBe(false)
  expect(touch('a', 190)).toBe(false)
  track.onPointerDownCapture(point(240))
  track.onPointerDownCapture({ ...point(245), isPrimary: false })
  track.onPointerUpCapture(point(250))
  expect(matched('a', click(258))).toBe(false)
  expect(touch('a', 310, 80, 610)).toBe(false)
  expect(touch('a', 975)).toBe(false)
  expect(touch('a', 1040, 80, 30, 'mouse')).toBe(false)
  expect(matched('a', click(1190, 0))).toBe(false)
})
