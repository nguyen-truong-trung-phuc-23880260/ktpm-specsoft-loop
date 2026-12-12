import { describe, expect, it } from 'vitest'
import { prioritizeQuestions, type QuestionCandidate } from '@/domain/question-priority'
import type { CardType } from '@/domain/schemas'

const types: Record<string, CardType> = {
  feature: 'feature',
  goal: 'goal',
  user: 'target_user',
  platform: 'constraint',
  note: 'open_question',
}
const typeOf = (id: string) => types[id]
const q = (id: string, cardId: string, uncertainty: number, affectedCardIds: string[] = []): QuestionCandidate => ({
  id,
  cardId,
  affectedCardIds,
  uncertainty,
})

describe('prioritizeQuestions', () => {
  it('asks the question many core cards depend on and assumes a low-impact, low-uncertainty one', () => {
    const { asked, assumed } = prioritizeQuestions(
      [q('missed', 'feature', 0.9, ['goal', 'user']), q('deadline', 'note', 0.3)],
      typeOf,
    )
    expect(asked.map((a) => a.id)).toEqual(['missed'])
    expect(assumed.map((a) => a.id)).toEqual(['deadline'])
    expect(asked[0].impact).toBe(9) // feature 3 + goal 3 + target user 3
    expect(asked[0].score).toBeCloseTo(8.1)
  })

  it('scores impact x uncertainty: a sure answer is assumed even when many cards depend on it', () => {
    const { asked, assumed } = prioritizeQuestions([q('sure', 'feature', 0.1, ['goal', 'user'])], typeOf)
    expect(asked).toEqual([])
    expect(assumed).toHaveLength(1)
  })

  it('never asks more than the budget, best first; the rest are assumed', () => {
    const cands = ['a', 'b', 'c', 'd'].map((id, i) => q(id, 'feature', 0.9 - i * 0.1))
    // One card each in reality; give them distinct cards so none is merged.
    const distinct = cands.map((c, i) => ({ ...c, cardId: `card-${i}` }))
    const t = (): CardType => 'feature'
    const { asked, assumed } = prioritizeQuestions(distinct, t, { max: 2, threshold: 1 })
    expect(asked.map((a) => a.id)).toEqual(['a', 'b'])
    expect(assumed.map((a) => a.id)).toEqual(['c', 'd'])
  })

  it('keeps only the best question per card', () => {
    const { asked, assumed, merged } = prioritizeQuestions([q('weak', 'feature', 0.5), q('strong', 'feature', 0.9)], typeOf)
    expect(asked.map((a) => a.id)).toEqual(['strong'])
    expect(assumed).toEqual([])
    expect(merged).toBe(1)
  })

  it('counts a card once even if it is listed as affected twice, and ignores unknown cards', () => {
    const { asked } = prioritizeQuestions([q('x', 'feature', 1, ['feature', 'goal', 'goal', 'ghost'])], typeOf)
    expect(asked[0].impact).toBe(6)
  })
})
