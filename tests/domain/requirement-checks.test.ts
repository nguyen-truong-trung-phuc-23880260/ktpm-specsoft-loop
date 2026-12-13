import { describe, expect, it } from 'vitest'
import { checkRequirements, vagueFindings, vagueWords } from '@/domain/requirement-checks'
import { measurableRewrites, rewriteField, story } from '@/domain/requirements'
import type { Card, CardType } from '@/domain/schemas'
import { privacy, requirement, rewrite } from '../helpers/scripted-s45'

const card = (id: string, type: CardType, title: string, body = '', data?: unknown): Card => ({
  id, key: id.toUpperCase(), type, title, body, data, status: 'PROPOSED', stale: false, sourceIds: [],
})
const fr = (id: string, over = {}) => {
  const { title, ...data } = requirement(id, over)
  return card(id, 'requirement', title, story(data.story), data)
}
const feature = (id: string, priority: string) => card(id, 'feature', `Feature ${id}`, '', { priority })
const refines = (from: string, to: string) => ({ fromCardId: from, toCardId: to, relation: 'refines' })

describe('vague wording', () => {
  it('flags "the app must be fast" and its kin', () => {
    expect(vagueWords('The app must be fast.')).toEqual(['fast'])
    expect(vagueWords('It is easy to use and user-friendly, etc.')).toEqual(['easy', 'user-friendly', 'etc.'])
    expect(vagueFindings(card('a', 'quality_requirement', 'Speed', 'The app must be fast.'))).toMatchObject([{ field: 'body', words: ['fast'] }])
  })

  it('lets a sentence with a number stand, and words that only contain a vague one', () => {
    expect(vagueWords('The app must be fast: a screen loads within 2 seconds.')).toEqual([])
    expect(vagueWords('A patient confirms quickly, in one tap.')).toEqual([])
    expect(vagueWords('Breakfast appointments are reminded the day before.')).toEqual([])
    // The number has to be next to the word, not somewhere else on the card.
    expect(vagueWords('It keeps 30 days of history. It must be fast.')).toEqual(['fast'])
  })

  it('writes a story without doubled joining words', () => {
    expect(story({ role: 'A Booked patient', want: 'To get the reminder.', benefit: 'So that I can plan.' })).toBe('As a booked patient, I want to get the reminder, so that I can plan.')
    expect(story({ role: 'SMS admin', want: 'I want SMS to be logged', benefit: 'so I do not miss one' })).toBe('As a SMS admin, I want SMS to be logged, so that I do not miss one.')
  })

  it('does not test the benefit of a story, but does a body the user rewrote', () => {
    const wish = fr('r', { story: { role: 'receptionist', want: 'a list of visits', benefit: 'I can work faster' } })
    expect(vagueFindings(wish)).toEqual([])
    expect(vagueFindings({ ...wish, body: 'The list must be fast.' })).toMatchObject([{ field: 'body' }])
  })

  it('judges a quality requirement by its target', () => {
    const quality = (target: string) => card('q', 'quality_requirement', 'Speed', 'Screens open quickly.', { category: 'performance', target, howVerified: 'a timer' })
    expect(vagueFindings(quality('under 2 seconds'))).toEqual([])
    expect(vagueFindings(quality('fast'))).toMatchObject([{ field: 'target', words: ['fast'] }])
  })

  it('offers only rewrites that can be checked, and puts one where the vague sentence was', () => {
    const offered = measurableRewrites([rewrite('It must load fast.'), rewrite('A screen loads within 2 seconds.'), rewrite(' ')])
    expect(offered.map((o) => o.resolution)).toEqual(['A screen loads within 2 seconds.'])

    const vague = fr('r', { acceptanceCriteria: [{ given: 'g', when: 'w', then: 'the list loads fast' }] })
    expect(vagueFindings(vague)).toMatchObject([{ field: 'then:0' }])
    const data = rewriteField(vague, 'then:0', 'the list loads within 2 seconds').data as { acceptanceCriteria: { then: string }[] }
    expect(data.acceptanceCriteria[0].then).toBe('the list loads within 2 seconds')
    expect(rewriteField(vague, 'want', 'a list').body).toBe('As a receptionist, I want a list, so that I do not have to call.')
  })
})

describe('checkRequirements', () => {
  const idea = 'An app that helps small clinics remind patients.'
  const quality = card('n', 'quality_requirement', privacy.title, privacy.body, { category: 'privacy', target: privacy.target, howVerified: privacy.howVerified })

  it('is content with a must-have feature that has a testable requirement', () => {
    expect(checkRequirements({ cards: [feature('f', 'must'), fr('r'), quality], links: [refines('r', 'f')], idea })).toEqual([])
  })

  it('finds a must-have feature without a requirement and a requirement without criteria', () => {
    const bare = card('b', 'requirement', 'Bare', 'Send it.')
    const findings = checkRequirements({ cards: [feature('f', 'must'), feature('g', 'could'), bare, quality], links: [refines('b', 'f')], idea })
    expect(findings).toMatchObject([
      { kind: 'missing', cardId: 'b', description: expect.stringContaining('no acceptance criteria') },
      { kind: 'missing', cardId: 'f', description: expect.stringContaining('has no requirement') },
    ])
  })

  it('finds a must requirement on a feature that is not a must', () => {
    const findings = checkRequirements({ cards: [feature('f', 'should'), fr('r'), quality], links: [refines('r', 'f')], idea })
    expect(findings).toEqual([{ kind: 'over_scoped', cardId: 'r', featureId: 'f', featurePriority: 'should' }])
  })

  it('asks for a privacy requirement only when the app handles personal data', () => {
    const findings = checkRequirements({ cards: [feature('f', 'must'), fr('r')], links: [refines('r', 'f')], idea })
    expect(findings).toMatchObject([{ kind: 'missing', cardId: null }])
    const game = { cards: [fr('r', { story: { role: 'player', want: 'a level', benefit: 'fun' }, acceptanceCriteria: [{ given: 'g', when: 'w', then: '1 level' }], edgeCases: [] })], links: [], idea: 'A puzzle game.' }
    expect(checkRequirements(game)).toEqual([])
  })
})
