import { describe, expect, it } from 'vitest'
import { keepDragged } from '@/lib/graph-layout'

const node = (id: string, x: number, label = id) => ({ id, position: { x, y: 0 }, data: { label } })

describe('keepDragged', () => {
  const previous = [node('a', 0), node('b', 100)]

  it('keeps a dragged node in place and takes its new content', () => {
    const onScreen = [node('a', 40), node('b', 100)]
    const result = keepDragged([node('a', 0, 'renamed'), node('b', 100)], onScreen, previous)
    expect(result[0]).toEqual(node('a', 40, 'renamed'))
  })

  it('keeps it there through a second update', () => {
    const next = [node('a', 0), node('b', 100)]
    const first = keepDragged(next, [node('a', 40), node('b', 100)], previous)
    expect(keepDragged([node('a', 0), node('b', 100)], first, next)[0].position.x).toBe(40)
  })

  it('moves the other nodes with the new layout and places new ones', () => {
    const next = [node('new', 0), node('a', 100), node('b', 200)]
    const result = keepDragged(next, previous, previous)
    expect(result.map((n) => n.position.x)).toEqual([0, 100, 200])
  })
})
