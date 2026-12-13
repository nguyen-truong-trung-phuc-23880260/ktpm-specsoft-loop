'use client'

import '@xyflow/react/dist/style.css'
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react'
import { useMemo } from 'react'
import { layeredLayout } from '@/lib/graph-layout'
import { useDraggableNodes } from '@/lib/use-draggable-nodes'
import { useMounted } from '@/lib/use-mounted'

export type DiagramNode = { id: string; label: string; title?: string }
export type DiagramEdge = { from: string; to: string }

/** Boxes and arrows, laid out left to right. */
export function Diagram({ label, items, arrows }: { label: string; items: DiagramNode[]; arrows: DiagramEdge[] }) {
  const { layout, edges } = useMemo(() => {
    const known = new Set(items.map((i) => i.id))
    const shown = arrows.filter((a) => known.has(a.from) && known.has(a.to) && a.from !== a.to)
    const at = layeredLayout(
      items.map((i) => i.id),
      shown,
    )
    const layout: Node[] = items.map((i) => ({
      id: i.id,
      position: at[i.id],
      data: { label: i.label },
      title: i.title,
      style: { width: 180, fontSize: 13, textAlign: 'center' as const, whiteSpace: 'pre-line' as const },
      draggable: true,
      connectable: false,
    }))
    const edges: Edge[] = shown.map((a) => ({ id: `${a.from}-${a.to}`, source: a.from, target: a.to, markerEnd: { type: MarkerType.ArrowClosed } }))
    return { layout, edges }
  }, [items, arrows])
  const { nodes, onNodesChange } = useDraggableNodes(layout)
  const mounted = useMounted()

  return (
    <div className="h-80 w-full rounded-lg border" aria-label={label}>
      {mounted && (
        <ReactFlow nodes={nodes} edges={edges} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1 }} forceColorMode="light" nodesConnectable={false} proOptions={{ hideAttribution: false }}>
          <Background />
          <Controls showInteractive={false} />
        </ReactFlow>
      )}
    </div>
  )
}
