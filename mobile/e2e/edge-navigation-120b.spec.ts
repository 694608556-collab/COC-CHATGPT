import { expect, test } from '@playwright/test'
import { acceptAppConfirmations } from './helpers'

test.use({ hasTouch: true })

for (const large of [false, true]) {
  test('底部导航左右边缘实点不被手势区拦截，保留手势条和五字标签·' + (large ? '深色特大' : '浅色标准'), async ({ page }, info) => {
    page.on('dialog', dialog => dialog.accept())
    await acceptAppConfirmations(page)
    await page.goto('/')
    await page.getByRole('button', { name: '选择并确认保存位置' }).click()
    const nav = page.getByRole('navigation', { name: '主导航' })
    const first = nav.getByRole('button', { name: '跑团记录', exact: true })
    const last = nav.getByRole('button', { name: '数据与设置', exact: true })
    if (large) {
      await last.tap()
      await page.getByRole('button', { name: '深色模式', exact: true }).click()
      await page.getByRole('button', { name: '特大', exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await first.tap()
    }
    await expect(first).toHaveAttribute('aria-current', 'page')
    const measurements = []
    for (const [width, height] of [[280, 617], [320, 640], [360, 740], [393, 852], [412, 915], [820, 1180], [1180, 820]]) {
      await page.setViewportSize({ width, height })
      const values = await nav.evaluate(async element => {
        await document.fonts.ready
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        const left = document.querySelector('[data-navigation-zone=left]')!.getBoundingClientRect()
        const right = document.querySelector('[data-navigation-zone=right]')!.getBoundingClientRect()
        const buttons = Array.from(element.querySelectorAll('button'), button => {
          const r = button.getBoundingClientRect()
          const fits = button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight
          const points = [r.x + 1, r.x + 2, r.x + r.width / 2, r.right - 2, r.right - 1]
          // Include the near-corner points only if they fall inside the rounded frame.
          const radius = parseFloat(getComputedStyle(button).borderRadius) || 0
          const checks = points.concat([r.x + r.width / 4, r.right - r.width / 4]).flatMap(x =>
            [r.top + 2, r.top + r.height / 4, r.top + r.height / 2, r.bottom - r.height / 4, r.bottom - 2].map(y => {
              const dx = Math.max(radius - Math.min(x - r.left, r.right - x), 0)
              const dy = Math.max(radius - Math.min(y - r.top, r.bottom - y), 0)
              const inside = Math.hypot(dx, dy) <= radius
              const top = document.elementFromPoint(x, y)
              return { x, y, inside, hit: button.contains(top), owner: top?.tagName + '.' + top?.getAttribute('class') }
            })
          )
          const outside = checks.filter(p => !p.inside && !p.hit).length
          const tested = checks.filter(p => p.inside)
          const misses = tested.filter(p => !p.hit)
          return {
            x: r.x, y: r.y + r.height / 2, right: r.right, h: r.height, w: r.width, fits, outside,
            n: tested.length, hits: misses.length === 0, misses
          }
        })
        return { left: left.right, right: right.left, buttons, viewport: innerWidth }
      })
      measurements.push(values)
      expect(values.viewport).toBe(width)
      expect(values.buttons).toHaveLength(4)
      expect(values.buttons[0]!.x).toBeGreaterThan(values.left)
      expect(values.buttons[3]!.right).toBeLessThan(values.right)
      expect(values.buttons.every(b => b.n >= 21 && b.fits && b.hits && b.h >= 44 && b.w >= 44), JSON.stringify(values)).toBe(true)
      if (width === 393 || width === 320 || width === 820) {
        await page.touchscreen.tap(Math.floor(values.buttons[3]!.right) - 1, values.buttons[3]!.y)
        await expect(last).toHaveAttribute('aria-current', 'page')
        await page.touchscreen.tap(Math.ceil(values.buttons[0]!.x) + 1, values.buttons[0]!.y)
        await expect(first).toHaveAttribute('aria-current', 'page')
      }
      if (width === 320 || width === 393) {
        await nav.screenshot({ path: info.outputPath('bottom-edge-' + width + '.png') })
      }
    }
    // Pointer and keyboard must hit the same button. The keyboard cue is an inner border.
    const target = nav.getByRole('button', { name: '角色卡', exact: true })
    await page.keyboard.press('Tab')
    await target.focus()
    const focused = await target.evaluate(el => {
      const style = getComputedStyle(el)
      const before = getComputedStyle(el, '::before')
      const bounds = el.getBoundingClientRect()
      return {
        noShadow: style.boxShadow === 'none' && style.outlineWidth === '0px',
        cue: el.matches(':focus-visible') && before.borderTopWidth === '2px' && before.pointerEvents === 'none',
        hit: el.contains(document.elementFromPoint(bounds.left + 2, bounds.top + bounds.height / 2))
      }
    })
    expect(focused).toEqual({ noShadow: true, cue: true, hit: true })
    await nav.screenshot({ path: info.outputPath('navigation-keyboard.png') })
    await page.keyboard.press('Enter')
    await expect(target).toHaveAttribute('aria-current', 'page')
    await info.attach('edge-navigation.json', {
      body: Buffer.from(JSON.stringify(measurements)), contentType: 'application/json'
    })
  })
}
