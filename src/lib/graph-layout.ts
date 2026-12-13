/**
 * Left-to-right layers for a small directed graph: a node sits one column right of the furthest
 * node that points at it. Cycles are cut by limiting the passes. Returns pixel positions.
 * Rows are `size.y` apart, or follow one another by `heightOf` when boxes differ in height.
 */
export function layeredLayout(
  nodeIds: string[],
  edges: { from: string; to: string }[],
  size: { x: number; y: number } = { x: 240, y: 110 },
  heightOf?: (id: string) => number,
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
  const bottoms = new Map<number, number>()
  const positions: Record<string, { x: number; y: number }> = {}
  for (const id of nodeIds) {
    const l = layer.get(id)!
    const y = bottoms.get(l) ?? 0
    bottoms.set(l, y + (heightOf ? heightOf(id) + ROW_GAP : size.y))
    positions[id] = { x: l * size.x, y }
  }
  return positions
}

/** Boxes with no arrows between them, in rows of `columns`, each row as tall as its tallest box. */
export function gridLayout(nodeIds: string[], heightOf: (id: string) => number, columns = 4, width = 220): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {}
  let y = 0
  for (let i = 0; i < nodeIds.length; i += columns) {
    const row = nodeIds.slice(i, i + columns)
    row.forEach((id, column) => (positions[id] = { x: column * width, y }))
    y += Math.max(...row.map(heightOf)) + ROW_GAP
  }
  return positions
}

const ROW_GAP = 30

type Placed = { id: string; position: { x: number; y: number } }

/**
 * The new layout applied to the nodes on screen. A node the user has dragged (it is not where
 * the previous layout put it) stays where they left it; every other node follows the new layout.
 */
export function keepDragged<T extends Placed>(next: T[], onScreen: T[], previous: T[]): T[] {
  const shown = new Map(onScreen.map((n) => [n.id, n]))
  const laid = new Map(previous.map((n) => [n.id, n.position]))
  return next.map((node) => {
    const current = shown.get(node.id)
    const before = laid.get(node.id)
    if (!current || !before) return node
    const dragged = current.position.x !== before.x || current.position.y !== before.y
    return { ...current, ...node, position: dragged ? current.position : node.position }
  })
}
