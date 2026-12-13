/** The report's two charts as SVG files. One series each, so identity is in the labels, not in color. */

const SURFACE = '#ffffff'
const INK = '#191919'
const MUTED = '#666666'
const GRID = '#e5e5e5'
const SERIES = '#257de0'
const FONT = 'font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="12"'

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const text = (x: number, y: number, content: string, attributes = `fill="${INK}"`) => `<text x="${x}" y="${y}" ${attributes}>${escape(content)}</text>`
const svg = (width: number, height: number, title: string, body: string[]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${FONT} role="img" aria-label="${escape(title)}">\n<rect width="${width}" height="${height}" fill="${SURFACE}"/>\n${text(16, 24, title, `fill="${INK}" font-size="14" font-weight="600"`)}\n${body.join('\n')}\n</svg>\n`

export type Bar = { label: string; value: number; low: number; high: number }

/** A top value that reads well on an axis. */
function ceiling(value: number): number {
  if (value <= 0) return 1
  const step = 10 ** Math.floor(Math.log10(value))
  return [1, 2, 2.5, 5, 10].map((m) => m * step).find((top) => top >= value)!
}

const tick = (value: number) => (value >= 1000 ? `${Math.round(value / 100) / 10}k` : String(Math.round(value * 100) / 100))

/** Axis labels of shares are percentages, like the values beside the bars. */
const axisLabel = (format: (value: number) => string) => (format(1).endsWith('%') ? format : tick)

/** Horizontal bars, one per variant, with the 95% interval of each mean. */
export function barChart(title: string, bars: Bar[], format: (value: number) => string): string {
  const [left, right, top, row] = [190, 70, 44, 26]
  const width = 640
  const plot = width - left - right
  const max = ceiling(Math.max(...bars.map((b) => b.high), 0))
  const x = (value: number) => left + (Math.max(0, value) / max) * plot
  const bottom = top + bars.length * row
  const label = axisLabel(format)
  const grid = [0, 0.25, 0.5, 0.75, 1].flatMap((f) => [
    `<line x1="${x(f * max)}" x2="${x(f * max)}" y1="${top}" y2="${bottom}" stroke="${GRID}"/>`,
    text(x(f * max), bottom + 16, label(f * max), `fill="${MUTED}" text-anchor="middle"`),
  ])
  const marks = bars.flatMap((bar, i) => {
    const y = top + i * row + 6
    const end = x(bar.value)
    const radius = Math.min(4, end - left)
    return [
      text(left - 8, y + 11, bar.label, `fill="${INK}" text-anchor="end"`),
      `<path d="M${left} ${y}H${end - radius}q${radius} 0 ${radius} ${radius}V${y + 14 - radius}q0 ${radius} ${-radius} ${radius}H${left}Z" fill="${SERIES}"><title>${escape(`${bar.label}: ${format(bar.value)} (95% ${format(bar.low)} to ${format(bar.high)})`)}</title></path>`,
      `<path d="M${x(bar.low)} ${y + 7}H${x(bar.high)}M${x(bar.low)} ${y + 3}v8M${x(bar.high)} ${y + 3}v8" stroke="${INK}" fill="none"/>`,
      text(Math.max(end, x(bar.high)) + 6, y + 11, format(bar.value), `fill="${MUTED}"`),
    ]
  })
  return svg(width, bottom + 28, title, [...grid, ...marks])
}

export type Point = { label: string; x: number; y: number }

/** Quality against cost: one point per variant; points too close to tell apart share one label. */
export function scatterChart(title: string, points: Point[], axes: { x: string; y: string; yFormat?: (value: number) => string }): string {
  const [width, height, left, right, top, bottom] = [640, 420, 60, 130, 56, 48]
  const maxX = ceiling(Math.max(...points.map((p) => p.x), 0))
  const highest = Math.max(...points.map((p) => p.y), 0)
  const maxY = highest <= 1 ? 1 : ceiling(highest)
  const x = (v: number) => left + (v / maxX) * (width - left - right)
  const y = (v: number) => height - bottom - (v / maxY) * (height - top - bottom)
  const yLabel = axisLabel(axes.yFormat ?? tick)
  const grid = [0, 0.25, 0.5, 0.75, 1].flatMap((f) => [
    `<line x1="${left}" x2="${width - right}" y1="${y(f * maxY)}" y2="${y(f * maxY)}" stroke="${GRID}"/>`,
    text(left - 8, y(f * maxY) + 4, yLabel(f * maxY), `fill="${MUTED}" text-anchor="end"`),
    text(x(f * maxX), height - bottom + 16, tick(f * maxX), `fill="${MUTED}" text-anchor="middle"`),
  ])

  const clusters: Point[][] = []
  for (const p of points) {
    const near = clusters.find((c) => c.some((q) => Math.abs(x(q.x) - x(p.x)) < 50 && Math.abs(y(q.y) - y(p.y)) < 18))
    if (near) near.push(p)
    else clusters.push([p])
  }
  const marks = points.map(
    (p) => `<circle cx="${x(p.x)}" cy="${y(p.y)}" r="5" fill="${SERIES}" stroke="${SURFACE}" stroke-width="2"><title>${escape(`${p.label}: ${axes.x} ${tick(p.x)}, ${axes.y} ${yLabel(p.y)}`)}</title></circle>`,
  )
  const labels = clusters.flatMap((cluster) => {
    const at = { x: Math.max(...cluster.map((p) => x(p.x))) + 9, y: cluster.reduce((sum, p) => sum + y(p.y), 0) / cluster.length + 4 }
    // At most three names a line.
    const names = cluster.map((p) => p.label)
    const lines = Array.from({ length: Math.ceil(names.length / 3) }, (_, i) => names.slice(i * 3, i * 3 + 3).join(', '))
    return lines.map((line, i) => text(at.x, at.y + (i - (lines.length - 1) / 2) * 14, line))
  })
  return svg(width, height, title, [
    ...grid,
    ...marks,
    ...labels,
    text(16, 44, axes.y, `fill="${MUTED}"`),
    text(left + (width - left - right) / 2, height - 10, axes.x, `fill="${MUTED}" text-anchor="middle"`),
  ])
}
