import { describe, expect, it } from 'vitest'
import { prioritizeQuestions, type QuestionCandidate } from '@/domain/question-priority'
import type { CardType } from '@/domain/schemas'

const types: Record<string, CardType> = {
  claim: 'claim',
  rq: 'research_question',
  contribution: 'contribution',
  gpu: 'constraint',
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
      [q('hallucination', 'claim', 0.9, ['rq', 'contribution']), q('deadline', 'note', 0.3)],
      typeOf,
    )
    expect(asked.map((a) => a.id)).toEqual(['hallucination'])
    expect(assumed.map((a) => a.id)).toEqual(['deadline'])
    expect(asked[0].impact).toBe(9) // claim 3 + research question 3 + contribution 3
    expect(asked[0].score).toBeCloseTo(8.1)
  })

  it('scores impact x uncertainty: a sure answer is assumed even when many cards depend on it', () => {
    const { asked, assumed } = prioritizeQuestions([q('sure', 'claim', 0.1, ['rq', 'contribution'])], typeOf)
    expect(asked).toEqual([])
    expect(assumed).toHaveLength(1)
  })

  it('never asks more than the budget, best first; the rest are assumed', () => {
    const cands = ['a', 'b', 'c', 'd'].map((id, i) => q(id, 'claim', 0.9 - i * 0.1))
    // One card each in reality; give them distinct cards so none is merged.
    const distinct = cands.map((c, i) => ({ ...c, cardId: `card-${i}` }))
    const t = (): CardType => 'claim'
    const { asked, assumed } = prioritizeQuestions(distinct, t, { max: 2, threshold: 1 })
    expect(asked.map((a) => a.id)).toEqual(['a', 'b'])
    expect(assumed.map((a) => a.id)).toEqual(['c', 'd'])
  })

  it('keeps only the best question per card', () => {
    const { asked, assumed, merged } = prioritizeQuestions([q('weak', 'claim', 0.5), q('strong', 'claim', 0.9)], typeOf)
    expect(asked.map((a) => a.id)).toEqual(['strong'])
    expect(assumed).toEqual([])
    expect(merged).toBe(1)
  })

  it('counts a card once even if it is listed as affected twice, and ignores unknown cards', () => {
    const { asked } = prioritizeQuestions([q('x', 'claim', 1, ['claim', 'rq', 'rq', 'ghost'])], typeOf)
    expect(asked[0].impact).toBe(6)
  })
})
