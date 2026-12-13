'use client'

import '@xyflow/react/dist/style.css'
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react'
import { useMemo } from 'react'
import type { Card } from '@/domain/schemas'
import { CARD_TYPE_ORDER, STATUS_STYLE } from '@/lib/card-style'
import { useDraggableNodes } from '@/lib/use-draggable-nodes'
import { useMounted } from '@/lib/use-mounted'

const COLUMNS = 4
const typeLabel = new Map(CARD_TYPE_ORDER.map((t) => [t.type, t.label.replace(/s$/, '')]))

export type CardLinkView = { id: string; fromCardId: string; toCardId: string; relation: string }

/** Graph view of the board: cards coloured by status, arrows for the links between cards. */
export function CardGraph({ cards, links }: { cards: Card[]; links: CardLinkView[] }) {
  const { layout, edges } = useMemo(() => {
    // Cards in board order, wrapped into rows of four so the graph stays readable at full size.
    const order = new Map(CARD_TYPE_ORDER.map((t, i) => [t.type, i]))
    const sorted = [...cards].sort((x, y) => (order.get(x.type) ?? 99) - (order.get(y.type) ?? 99))
    const layout: Node[] = sorted.map((c, i) => {
      const status = STATUS_STYLE[c.status]
      return {
        id: c.id,
        position: { x: (i % COLUMNS) * 260, y: Math.floor(i / COLUMNS) * 110 },
        data: { label: `${c.key} ${typeLabel.get(c.type)}: ${c.title}` },
        connectable: false,
        style: {
          width: 210,
          fontSize: 12,
          border: `2px ${status.dashed ? 'dashed' : 'solid'} ${status.color}`,
          opacity: c.stale ? 0.6 : 1,
        },
      }
    })
    const edges: Edge[] = links.map((l) => ({
      id: l.id,
      source: l.fromCardId,
      target: l.toCardId,
      label: l.relation.replace('_', ' '),
      markerEnd: { type: MarkerType.ArrowClosed },
    }))
    return { layout, edges }
  }, [cards, links])
  const { nodes, onNodesChange } = useDraggableNodes(layout)

  const mounted = useMounted()

  return (
    <div className="h-[32rem] w-full rounded-lg border" aria-label="Card graph">
      {mounted && (
        <ReactFlow nodes={nodes} edges={edges} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: 0.15, maxZoom: 1 }} forceColorMode="light" nodesConnectable={false}>
          <Background />
          <Controls showInteractive={false} />
        </ReactFlow>
      )}
    </div>
  )
}
