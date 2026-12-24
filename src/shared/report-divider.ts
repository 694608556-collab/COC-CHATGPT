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
  ctx.restore()
}
