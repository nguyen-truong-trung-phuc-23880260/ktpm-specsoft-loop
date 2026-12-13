import { describe, expect, it } from 'vitest'
import { draftDesign, draftState, fixFor, violationQuestion } from '@/domain/design'
import { checkDesign, type DesignState } from '@/domain/design-checks'
import type { Card, CardType } from '@/domain/schemas'
import { design } from '../helpers/scripted-s67'

const card = (id: string, type: CardType, data?: unknown, over: Partial<Card> = {}): Card => ({
  id, key: id.toUpperCase(), type, title: id, body: '', data, status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})

const story = { role: 'receptionist', want: 'reminders', benefit: 'fewer calls' }
const requirement = (priority: string) => ({ story, priority, acceptanceCriteria: [{ given: 'a visit', when: 'it is due', then: '1 message is sent' }], edgeCases: [] })

/** A feature with a must requirement and a quality requirement, and a design that covers both. */
function state(): DesignState {
  const base: DesignState = {
    cards: [
      card('f1', 'feature', { priority: 'must' }),
      card('fr1', 'requirement', requirement('must')),
      card('nfr1', 'quality_requirement', { category: 'privacy', target: '0 records readable signed out', howVerified: 'try' }),
    ],
    links: [{ fromCardId: 'fr1', toCardId: 'f1', relation: 'refines' }],
  }
  const reply = design(base.cards.filter((c) => c.type !== 'feature').map((c) => ({ id: c.id, type: c.type, title: c.title })), [])
  return draftState(base, draftDesign(reply, base.cards))
}

const without = (s: DesignState, ...ids: string[]): DesignState => ({
  cards: s.cards.filter((c) => !ids.includes(c.id)),
  links: s.links.filter((l) => !ids.includes(l.fromCardId) && !ids.includes(l.toCardId)),
})
const change = (s: DesignState, id: string, data: object): DesignState => ({
  ...s,
  cards: s.cards.map((c) => (c.id === id ? { ...c, data: { ...(c.data as object), ...data } } : c)),
})
const codes = (s: DesignState) => checkDesign(s).map((f) => `${f.code}:${f.cardId}`)

describe('checkDesign', () => {
  it('passes a design that covers its requirements', () => {
    expect(checkDesign(state())).toEqual([])
  })

  it('raises uncovered when the design of a must requirement is removed', () => {
    const findings = checkDesign(without(state(), 'cmp-server', 'api-patients'))
    expect(findings).toContainEqual(expect.objectContaining({ code: 'no_design', kind: 'uncovered', cardId: 'fr1' }))
    expect(findings).toContainEqual(expect.objectContaining({ code: 'no_coverage', kind: 'uncovered', cardId: 'nfr1' }))
  })

  it('asks nothing of a requirement whose feature is left for later, and flags design that only serves it', () => {
    const later = change(state(), 'f1', { priority: 'not_now' })
    expect(codes(without(later, 'cmp-server', 'api-patients')).filter((c) => c.startsWith('no_design'))).toEqual([])
    expect(codes(later)).toContain('not_now_only:api-patients')
  })

  it('finds entities without retention, open access to personal data and unused data', () => {
    const s = change(change(state(), 'ent-patient', { retention: 'unknown' }), 'api-patients', { auth: 'none' })
    expect(codes(s)).toEqual(expect.arrayContaining(['no_retention:ent-patient', 'no_auth:api-patients']))
    expect(codes(without(state(), 'cmp-server', 'api-patients'))).toContain('unused_entity:ent-patient')
  })

  it('finds two endpoints with one method and path', () => {
    const s = state()
    const api = s.cards.find((c) => c.id === 'api-patients')!
    const twin = { ...api, id: 'twin', key: 'API-2', data: { ...(api.data as object), method: 'get', path: '/patients/' } }
    expect(codes({ cards: [...s.cards, twin], links: [...s.links, { fromCardId: 'twin', toCardId: 'ent-patient', relation: 'uses' }] })).toContain('duplicate_endpoint:twin')
  })

  it('finds a link to a card that is not there, and an interface that uses nothing', () => {
    const s = state()
    s.links = [...s.links.filter((l) => !(l.fromCardId === 'scr-list' && l.relation === 'uses')), { fromCardId: 'scr-list', toCardId: 'ghost', relation: 'uses' }]
    expect(codes(s)).toEqual(expect.arrayContaining(['dangling:scr-list', 'uses_nothing:scr-list']))
  })
})

describe('violation questions', () => {
  it('offers a fix that code can apply, and takes an edited value', () => {
    const s = change(state(), 'ent-patient', { retention: '' })
    const [finding] = checkDesign(s)
    const q = violationQuestion(finding, s.cards.find((c) => c.id === finding.cardId)!)!
    expect(q.request.options.filter((o) => o.recommended)).toHaveLength(1)
    expect(fixFor(q.actions, { kind: 'edit', optionId: 'A', text: 'Kept one week.' })).toEqual({ type: 'set', field: 'retention', value: 'Kept one week.' })
    expect(fixFor(q.actions, { kind: 'other', text: 'Ask a lawyer.' })).toEqual({ type: 'keep' })
  })

  it('does not offer to remove a card the user confirmed', () => {
    const s = state()
    const scr = { ...s.cards.find((c) => c.id === 'scr-list')!, status: 'CONFIRMED' as const }
    expect(violationQuestion({ code: 'uses_nothing', kind: 'conflict', cardId: scr.id, description: 'x', impact: 2 }, scr)).toBeNull()
  })
})
