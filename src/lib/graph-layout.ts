/**
 * Left-to-right layers for a small directed graph: a node sits one column right of the furthest
 * node that points at it. Cycles are cut by limiting the passes. Returns pixel positions.
 */
export function layeredLayout(
  nodeIds: string[],
  edges: { from: string; to: string }[],
  size: { x: number; y: number } = { x: 240, y: 110 },
): Record<string, { x: number; y: number }> {
  const known = new Set(nodeIds)
  const real = edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to)
  const layer = new Map(nodeIds.map((id) => [id, 0]))
  for (let pass = 0; pass < nodeIds.length; pass++) {
    let changed = false
    for (const e of real) {
      const next = layer.get(e.from)! + 1
      if (next > layer.get(e.to)! && next < nodeIds.length) {
        layer.set(e.to, next)
        changed = true
      }
    }
    if (!changed) break
  }
  const rows = new Map<number, number>()
  const positions: Record<string, { x: number; y: number }> = {}
  for (const id of nodeIds) {
    const l = layer.get(id)!
    const row = rows.get(l) ?? 0
    rows.set(l, row + 1)
    positions[id] = { x: l * size.x, y: row * size.y }
  }
  return positions
}
