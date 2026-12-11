import { describe, expect, it } from 'vitest'
import { diffSpecs, diffTable } from '@/domain/diff'
import type { SpecData } from '@/domain/render-spec'
import type { Card } from '@/domain/schemas'

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, type: 'problem', title: `T${id}`, body: '', status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})
const spec = (cards: Card[]): SpecData => ({ cards, links: [], experiments: [] })

describe('diffTable', () => {
  it('reports added, removed and changed rows by id', () => {
    const before = [card('a'), card('b'), card('c')]
    const after = [card('a'), card('b', { title: 'New', status: 'CONFIRMED' }), card('d')]
    const d = diffTable(before, after, ['title', 'status'])
    expect(d.added.map((r) => r.id)).toEqual(['d'])
    expect(d.removed.map((r) => r.id)).toEqual(['c'])
    expect(d.changed).toHaveLength(1)
    expect(d.changed[0].changes).toEqual([
      { field: 'title', before: 'Tb', after: 'New' },
      { field: 'status', before: 'PROPOSED', after: 'CONFIRMED' },
    ])
  })

  it('ignores unchanged rows and untracked fields', () => {
    const d = diffTable([card('a')], [card('a', { confidence: 0.9 })], ['title'])
    expect(d).toEqual({ added: [], removed: [], changed: [] })
  })
})

describe('diffSpecs', () => {
  it('is empty for identical specs', () => {
    const s = spec([card('a')])
    expect(diffSpecs(s, structuredClone(s)).isEmpty).toBe(true)
  })

  it('shows exactly the changed section with a word-level diff', () => {
    const before = spec([card('a', { body: 'LLMs hallucinate often' })])
    const after = spec([card('a', { body: 'LLMs hallucinate rarely' })])
    const d = diffSpecs(before, after)
    expect(d.isEmpty).toBe(false)
    expect(d.cards.changed.map((c) => c.id)).toEqual(['a'])

    const changed = d.sections.filter((s) => s.changed)
    expect(changed.map((s) => s.section)).toEqual(['Problem statement'])
    const parts = changed[0].parts
    expect(parts.find((p) => p.kind === 'removed')?.text).toContain('often')
    expect(parts.find((p) => p.kind === 'added')?.text).toContain('rarely')
  })

  it('detects link and experiment changes', () => {
    const a = spec([])
    const b: SpecData = {
      cards: [],
      links: [{ id: 'l1', fromCardId: 'x', toCardId: 'y', relation: 'supported_by' }],
      experiments: [{ id: 'e1', order: 1, name: 'Main', purpose: '', design: {} }],
    }
    const d = diffSpecs(a, b)
    expect(d.links.added).toHaveLength(1)
    expect(d.experiments.added).toHaveLength(1)
    expect(d.isEmpty).toBe(false)
  })
})
