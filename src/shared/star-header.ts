// 4 Point Stars by Steve Schoger, https://heropatterns.com/ (CC BY 4.0).
// Recolored, scaled and placed in a custom sky. See THIRD_PARTY_NOTICES.md.
const starPoints = [
  [2, -2],
  [6, 0],
  [2, 2],
  [0, 6],
  [-2, 2],
  [-6, 0],
  [-2, -2],
  [0, -6]
] as const

/** Fixed 1080px artwork. The same geometry must be replayed for every 384px PNG strip. */
export function drawStarHeader(c: CanvasRenderingContext2D, height: number, titleRight: number) {
  c.save()
  c.beginPath()
  c.rect(0, 0, 1080, height)
  c.clip()
  const sky = c.createLinearGradient(0, 0, 1020, 412)
  sky.addColorStop(0, '#241848')
  sky.addColorStop(0.55, '#43308a')
  sky.addColorStop(0.89, '#5843bf')
  sky.addColorStop(1, '#47367d')
  c.fillStyle = sky
  c.fillRect(0, 0, 1080, height)

  // Fade paths and small stars under the lettering instead of reserving a column for an emblem.
  const edge = Math.min(0.98, Math.max(0.53, (titleRight - 84) / 1080))
  const fade = (color: string) => {
    const paint = c.createLinearGradient(0, 0, 1080, 0)
    paint.addColorStop(0, color + '30')
    paint.addColorStop(edge, color + '5e')
    paint.addColorStop(Math.min(1, edge + 0.19), color)
    return paint
  }
  c.translate(0, (height - 240) / 2)
  const radians = Math.PI / 180
  const circle = 2 * Math.PI
  c.save()
  c.translate(872, 119)
  c.rotate(-24 * radians)
  c.scale(388, 94)
  const glow = c.createRadialGradient(0, 0, 0, 0, 0, 1)
  if (glow) {
    glow.addColorStop(0, '#b5afff')
    glow.addColorStop(1, '#8e9cff00')
    c.fillStyle = glow
    c.globalAlpha = titleRight > 760 ? 0.19 : 0.39
    c.beginPath()
    c.arc(0, 0, 1, 0, circle)
    c.fill()
  }
  c.restore()

  c.strokeStyle = fade('#ffe0a0')
  const stroke = (width: number, opacity: number) => {
    c.lineWidth = width
    c.globalAlpha = opacity * 0.85
    c.stroke()
  }
  for (const [radius, width, alpha] of [
    [307, 1.25, 0.64],
    [323, 1, 0.7],
    [260, 0.9, 0.45],
    [414, 0.9, 0.45]
  ] as const) {
    c.setLineDash(radius === 323 ? [3, 9] : [])
    c.beginPath()
    c.arc(959, 349, radius, 0, circle)
    stroke(width, alpha)
  }
  c.beginPath()
  c.ellipse(864, 121, 367, 83, -31 * radians, 0, circle)
  stroke(1.2, 0.51)
  c.beginPath()
  c.ellipse(971, 128, 339, 112, 28 * radians, 0, circle)
  stroke(1.1, 0.32)
  for (let angle = -70; angle <= 22; angle += 2) {
    const major = angle % 10 === 0
    const dx = Math.sin(angle * radians)
    const dy = -Math.cos(angle * radians)
    const end = major ? 295 : 302
    c.beginPath()
    c.moveTo(959 + 307 * dx, 349 + 307 * dy)
    c.lineTo(959 + end * dx, 349 + end * dy)
    stroke(major ? 2 : 1, 0.65)
  }
  c.fillStyle = fade('#fff5de')
  const dot = (x: number, y: number, r: number) => {
    c.beginPath()
    c.arc(x, y, r, 0, circle)
    c.fill()
  }
  let seed = 813
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 230; i++) {
    const x = next() * 1080,
      y = next() * 240,
      radius = 0.6 + 1.6 * next()
    c.globalAlpha = (0.35 + 0.63 * next()) * 0.85
    dot(x, y, radius)
  }
  c.strokeStyle = fade('#ffe9b7')
  c.beginPath()
  c.moveTo(642, 94)
  c.lineTo(729, 54)
  c.lineTo(795, 123)
  c.lineTo(872, 91)
  c.lineTo(951, 155)
  c.lineTo(1037, 62)
  c.lineTo(1104, 79)
  c.moveTo(795, 123)
  c.lineTo(768, 195)
  c.lineTo(880, 215)
  c.lineTo(951, 155)
  stroke(1.9, 0.79)
  c.fillStyle = fade('#fff1c9')
  c.globalAlpha = 0.85
  for (const [x, y, r] of [
    [642, 94, 3.6],
    [729, 54, 4.5],
    [872, 91, 4.2],
    [768, 195, 3.4],
    [880, 215, 4.6],
    [1037, 62, 3.7]
  ] as const)
    dot(x, y, r)
  for (const [x, y, scale] of [
    [795, 123, 2.8],
    [951, 155, 2.1],
    [909, 32, 1.15],
    [1034, 188, 1.35],
    [549, 57, 1.05]
  ] as const) {
    c.beginPath()
    for (const [dx, dy] of starPoints) c.lineTo(x + dx * scale, y + dy * scale)
    c.closePath()
    c.fill()
  }
  c.restore()
}
