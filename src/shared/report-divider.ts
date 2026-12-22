/** The same four straight rays are rendered in CSS pixels or in full-size PNG coordinates. */
export function drawReportDivider(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scale: number
) {
  if (width <= 0 || height <= 0 || scale <= 0) return
  const purple = '#a28bd4'
  const size = 5 / 6
  ctx.save()
  ctx.translate(width / 2, height / 2)
  ctx.scale(scale * size, scale * size)
  ctx.globalAlpha *= 0.65
  ctx.fillStyle = purple
  ctx.beginPath()
  ctx.moveTo(0, -23)
  ctx.bezierCurveTo(3, -6, 5, -3, 18, 0)
  ctx.bezierCurveTo(5, 3, 3, 6, 0, 23)
  ctx.bezierCurveTo(-3, 6, -5, 3, -18, 0)
  ctx.bezierCurveTo(-5, -3, -3, -6, 0, -23)
  ctx.closePath()
  ctx.fill()

  for (let i = 0; i < 4; i++) {
    const vertical = i % 2 === 1
    const start = vertical ? 32 : 29
    const end = ((vertical ? height : width) / (2 * scale) - 4) / size
    const radius = 2.52
    if (end > start + radius) {
      const gradient = ctx.createLinearGradient(start, 0, end, 0)
      gradient.addColorStop(0, purple)
      gradient.addColorStop(0.36, purple + 'dc')
      gradient.addColorStop(0.78, purple + '70')
      gradient.addColorStop(1, purple + '10')
      const base = start + radius
      ctx.beginPath()
      ctx.moveTo(base, -radius)
      ctx.lineTo(end, -0.32)
      ctx.lineTo(end, 0.32)
      ctx.lineTo(base, radius)
      ctx.ellipse(base, 0, radius, radius, 0, Math.PI / 2, 1.5 * Math.PI)
      ctx.closePath()
      ctx.fillStyle = gradient
      ctx.fill()
    }
    ctx.rotate(Math.PI / 2)
  }
  ctx.restore()
}
