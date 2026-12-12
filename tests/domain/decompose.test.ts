import { describe, expect, it } from 'vitest'
import { CORE_CARD_TYPES, ensureCoreTypes, normalizeDrafts, type CardDraft } from '@/domain/decompose'

const draft = (ref: string, type: CardDraft['type'], title = ref): CardDraft => ({ ref, type, title, body: 'x', status: 'PROPOSED' })

describe('ensureCoreTypes', () => {
  it('adds a MISSING placeholder for every core type the decomposer left out', () => {
    const cards = ensureCoreTypes([draft('p', 'problem'), draft('g', 'goal')])
    const types = new Set(cards.map((c) => c.type))
    for (const t of CORE_CARD_TYPES) expect(types.has(t)).toBe(true)
    const placeholders = cards.filter((c) => c.status === 'MISSING')
    expect(placeholders).toHaveLength(CORE_CARD_TYPES.length - 2)
    expect(placeholders.every((c) => c.body === '' && c.title.length > 0)).toBe(true)
  })

  it('counts the types of cards that are already there', () => {
    const cards = ensureCoreTypes([draft('p', 'problem')], ['constraint', 'goal'])
    expect(cards.map((c) => c.type).sort()).toEqual(['feature', 'metric', 'open_question', 'problem', 'target_user'])
  })

  it('adds nothing when every core type is present, and drops cards without a title', () => {
    const full = CORE_CARD_TYPES.map((t) => draft(t, t))
    expect(ensureCoreTypes([...full, draft('blank', 'risk', '  ')])).toHaveLength(CORE_CARD_TYPES.length)
  })
})

describe('normalizeDrafts', () => {
  it('makes refs unique and keeps only links between known cards', () => {
    const out = normalizeDrafts({
      cards: [draft('a', 'problem'), draft('a', 'goal'), { ...draft('', 'risk'), ref: '' }],
      links: [
        { from: 'a', to: 'ghost', relation: 'depends_on' },
        { from: 'a', to: 'a', relation: 'depends_on' },
      ],
    })
    expect(new Set(out.cards.map((c) => c.ref)).size).toBe(3)
    expect(out.links).toEqual([])
  })

  it('keeps a valid link', () => {
    const out = normalizeDrafts({
      cards: [draft('g', 'goal'), draft('m', 'metric')],
      links: [{ from: 'g', to: 'm', relation: 'measured_by' }],
    })
    expect(out.links).toEqual([{ from: 'g', to: 'm', relation: 'measured_by' }])
  })
})
