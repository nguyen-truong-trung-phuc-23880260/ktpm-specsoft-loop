import { useNodesState, type Node } from '@xyflow/react'
import { useState } from 'react'
import { keepDragged } from '@/lib/graph-layout'

/**
 * Node state for a React Flow graph whose layout is computed from props. React Flow only moves a
 * node when its change is applied to the `nodes` it was given.
 */
export function useDraggableNodes(layout: Node[]) {
  const [nodes, setNodes, onNodesChange] = useNodesState(layout)
  const [previous, setPrevious] = useState(layout)
  if (previous !== layout) {
    setPrevious(layout)
    setNodes((onScreen) => keepDragged(layout, onScreen, previous))
  }
  return { nodes, onNodesChange }
}
