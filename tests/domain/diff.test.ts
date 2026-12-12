import { describe, expect, it } from 'vitest'
import { diffSpecs, diffTable } from '@/domain/diff'
import type { SpecData } from '@/domain/render-spec'
import type { Card } from '@/domain/schemas'

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, key: `P-${id}`, type: 'problem', title: `T${id}`, body: '', status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})
const spec = (cards: Card[]): SpecData => ({ cards, links: [] })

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
    const before = spec([card('a', { body: 'Patients often forget' })])
    const after = spec([card('a', { body: 'Patients rarely forget' })])
    const d = diffSpecs(before, after)
    expect(d.isEmpty).toBe(false)
    expect(d.cards.changed.map((c) => c.id)).toEqual(['a'])

    const changed = d.sections.filter((s) => s.changed)
    expect(changed.map((s) => s.section)).toEqual(['Problem, goals and success metrics'])
    const parts = changed[0].parts
    expect(parts.find((p) => p.kind === 'removed')?.text).toContain('often')
    expect(parts.find((p) => p.kind === 'added')?.text).toContain('rarely')
  })

  it('detects link changes and changed card data', () => {
    const a = spec([card('a', { data: { priority: 'must' } })])
    const b: SpecData = {
      cards: [card('a', { data: { priority: 'could' } })],
      links: [{ id: 'l1', fromCardId: 'x', toCardId: 'y', relation: 'depends_on' }],
    }
    const d = diffSpecs(a, b)
    expect(d.links.added).toHaveLength(1)
    expect(d.cards.changed[0].changes.map((c) => c.field)).toEqual(['data'])
    expect(d.isEmpty).toBe(false)
  })
})
