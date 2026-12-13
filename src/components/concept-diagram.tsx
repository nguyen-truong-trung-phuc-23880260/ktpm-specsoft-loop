'use client'

import '@xyflow/react/dist/style.css'
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react'
import { useMemo } from 'react'
import type { Rephrasing } from '@/domain/rephrase'
import { layeredLayout } from '@/lib/graph-layout'
import { useDraggableNodes } from '@/lib/use-draggable-nodes'
import { useMounted } from '@/lib/use-mounted'

/** The concept map of the rephrased idea: components as boxes, the flow between them as arrows. */
export function ConceptDiagram({ rephrasing }: { rephrasing: Pick<Rephrasing, 'components' | 'flow'> }) {
  const { layout, edges } = useMemo(() => {
    const pos = layeredLayout(
      rephrasing.components.map((c) => c.id),
      rephrasing.flow,
    )
    const layout: Node[] = rephrasing.components.map((c) => ({
      id: c.id,
      position: pos[c.id],
      data: { label: c.label },
      title: c.description,
      style: { width: 170, fontSize: 13, textAlign: 'center' as const },
      draggable: true,
      connectable: false,
    }))
    const edges: Edge[] = rephrasing.flow.map((e, i) => ({
      id: `${e.from}-${e.to}-${i}`,
      source: e.from,
      target: e.to,
      label: e.label,
      markerEnd: { type: MarkerType.ArrowClosed },
    }))
    return { layout, edges }
  }, [rephrasing])
  const { nodes, onNodesChange } = useDraggableNodes(layout)

  const mounted = useMounted()

  if (rephrasing.components.length === 0) return null
  return (
    <div className="h-72 w-full rounded-lg border" aria-label="Concept diagram">
      {mounted && (
        <ReactFlow nodes={nodes} edges={edges} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1 }} forceColorMode="light" nodesConnectable={false} proOptions={{ hideAttribution: false }}>
          <Background />
          <Controls showInteractive={false} />
        </ReactFlow>
      )}
    </div>
  )
}
