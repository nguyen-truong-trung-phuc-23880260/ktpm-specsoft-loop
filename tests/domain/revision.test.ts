import { describe, expect, it } from 'vitest'
import type { JudgeResult } from '@/domain/judges'
import {
  MAX_QUESTIONS,
  PatcherOutput,
  changeRequest,
  changeableCards,
  changedTypes,
  judgesToRerun,
  pointRequest,
  revisionPoints,
  toPatch,
  withoutConfirmed,
} from '@/domain/revision'
import { story } from '@/domain/requirement-checks'
import type { Card, CardType, JudgeId } from '@/domain/schemas'

const card = (key: string, type: CardType, extra: Partial<Card> = {}): Card => ({
  id: key.toLowerCase(),
  key,
  type,
  title: key,
  body: `${key} body`,
  status: 'PROPOSED',
  stale: false,
  sourceIds: [],
  ...extra,
})

const STORY = { role: 'receptionist', want: 'to see the day offline', benefit: 'I can work' }
const requirementData = { story: STORY, priority: 'must', acceptanceCriteria: [{ given: 'a', when: 'b', then: 'c' }], edgeCases: [] }
const CARDS = [
  card('F-1', 'feature', { data: { priority: 'must' } }),
  card('FR-1', 'requirement', { body: story(STORY), data: requirementData }),
  card('CMP-1', 'component', { data: { kind: 'server', responsibilities: [] } }),
  card('TASK-1', 'task'),
  card('R-1', 'risk'),
]
const LINKS = [
  { id: 'l1', fromCardId: 'fr-1', toCardId: 'f-1', relation: 'refines' },
  { id: 'l2', fromCardId: 'fr-1', toCardId: 'cmp-1', relation: 'implemented_by' },
  { id: 'l3', fromCardId: 'fr-1', toCardId: 'task-1', relation: 'delivered_by' },
]
const state = { cards: CARDS, links: LINKS }

const report = (judge: JudgeId, ...findings: [string, 'MAJOR' | 'MINOR' | 'SUGGESTION', string[]][]): JudgeResult => ({
  judge,
  findings: findings.map(([issue, severity, targetCardIds]) => ({ issue, reason: '', severity, suggestion: '', targetCardIds })),
  scores: {},
})

const OFFLINE = 'Offline use is promised but every screen needs the server'

describe('which points are asked about', () => {
  const reports = [
    report('design', [OFFLINE, 'MAJOR', ['fr-1']], ['No backup exists for the database', 'MINOR', []], ['Colours are undecided', 'SUGGESTION', []]),
    report('readiness', ['Every screen needs the server although offline use is promised', 'MINOR', ['fr-1']]),
  ]

  it('asks one question per major or agreed point and groups the single minor ones', () => {
    const { asked, minor, later } = revisionPoints(reports, [])
    expect(asked.map((p) => [p.id, p.cluster.judges])).toEqual([['p1', ['design', 'readiness']]])
    expect(minor.map((p) => p.cluster.findings[0].issue)).toEqual(['No backup exists for the database'])
    expect(later).toBe(0)
  })

  it('does not ask again about a point the user decided on, even reworded', () => {
    const settled = [{ issue: 'The server is needed by every screen, yet offline use is promised', reason: '', severity: 'MAJOR' as const, suggestion: '', targetCardIds: ['fr-1'] }]
    expect(revisionPoints(reports, settled).asked).toEqual([])
    expect(revisionPoints(reports, settled).minor).toHaveLength(1)
  })

  it(`asks at most ${MAX_QUESTIONS} a round and says how many wait`, () => {
    const topics = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliett']
    const many = report('design', ...topics.map((t) => [`${t}${t} ${t}thing`, 'MAJOR', []] as [string, 'MAJOR', string[]]))
    const { asked, later } = revisionPoints([many], [])
    expect([asked.length, later]).toEqual([MAX_QUESTIONS, 2])
  })

  it('offers the planned ways, then keeping it, and reads the answer', () => {
    const [point] = revisionPoints(reports, []).asked
    const written = { id: point.id, question: 'How about offline use?', options: [{ title: 'Narrow it', explanation: 'Read-only.', example: '', recommended: false }] }
    const request = pointRequest(point, written, 1, CARDS)
    expect(request.options.map((o) => [o.id, o.title, o.recommended])).toEqual([
      ['A', 'Narrow it', true],
      ['B', 'Leave it as it is', false],
    ])
    expect(request.context).toContain('Cards: FR-1')
    expect(changeRequest(request, { kind: 'select', optionId: 'B' }, [point])).toBeNull()
    expect(changeRequest(request, { kind: 'select', optionId: 'A' }, [point])).toMatchObject({ instruction: 'Narrow it. Read-only.', targetCardIds: ['fr-1'] })
    expect(changeRequest(request, { kind: 'other', text: 'Print it.' }, [point])).toMatchObject({ instruction: 'Print it.' })
    // Without the planner, the judge's own suggestion is offered.
    expect(pointRequest(point, undefined, 1, CARDS).options.map((o) => o.title)).toEqual(['Make the suggested change', 'Leave it as it is'])
  })
})

describe('the patcher reply as a patch', () => {
  const reply = (output: Partial<PatcherOutput>) => PatcherOutput.parse({ summary: '', add: [], update: [], remove: [], link: [], unlink: [], ...output })
  const all = new Set(CARDS.map((c) => c.id))

  it('shows the named cards and their neighbours', () => {
    expect(changeableCards(state, ['cmp-1']).map((c) => c.key)).toEqual(['CMP-1', 'FR-1'])
    expect(changeableCards(state, []).map((c) => c.key)).toEqual(['F-1', 'FR-1'])
  })

  it('turns keys and link ends into ids, and keeps the body of a requirement with its story', () => {
    const { patch, problems } = toPatch(
      state,
      reply({
        update: [{ card: 'fr-1', data: { story: { ...STORY, want: 'to read the day' } } }],
        unlink: [{ from: 'FR-1', relation: 'delivered_by', to: 'TASK-1' }],
        link: [{ from: 'FR-1', relation: 'refines', to: 'F-1' }],
      }),
      all,
    )
    expect(problems).toEqual([])
    expect(patch.ops).toMatchObject([
      { op: 'update_card', cardId: 'fr-1', body: story({ ...STORY, want: 'to read the day' }) },
      { op: 'remove_link', linkId: 'l3' },
    ])
  })

  it('refuses to change a card that was not shown, an unknown card, or more than 20 things', () => {
    expect(toPatch(state, reply({ remove: ['R-1'] }), new Set(['fr-1'])).problems).toEqual(['R-1 was not among the cards to change; leave it as it is.'])
    expect(toPatch(state, reply({ remove: ['FR-9'] }), all).problems).toEqual(['There is no card "FR-9".'])
    const many = Array.from({ length: 21 }, (_, i) => ({ ref: `n${i}`, type: 'risk' as const, title: `Risk ${i}`, body: '' }))
    expect(toPatch(state, reply({ add: many }), all).problems).toEqual(['That is 21 changes; make at most 20.'])
  })

  it('leaves confirmed cards out of what the system does on its own', () => {
    const cards = CARDS.map((c) => (c.key === 'FR-1' ? { ...c, status: 'CONFIRMED' as const } : c))
    const { patch } = toPatch({ cards, links: LINKS }, reply({ update: [{ card: 'FR-1', title: 'New' }], remove: ['R-1'] }), all)
    expect(withoutConfirmed(patch, cards)).toEqual({ patch: { ops: [{ op: 'remove_card', cardId: 'r-1' }] }, left: ['FR-1'] })
  })
})

describe('which judges are asked again', () => {
  const rerun = (cards: Card[], links = LINKS) => judgesToRerun(changedTypes(state, { cards, links }))

  it('is nobody when nothing changed, a mark or a status aside', () => {
    expect(rerun(CARDS.map((c) => ({ ...c, stale: true, status: 'CONFIRMED' as const })))).toEqual([])
  })

  it('follows the area of what changed, and always includes build readiness', () => {
    const edit = (key: string) => CARDS.map((c) => (c.key === key ? { ...c, title: 'changed' } : c))
    expect(rerun(edit('TASK-1'))).toEqual(['readiness'])
    expect(rerun(edit('R-1'))).toEqual(['readiness'])
    expect(rerun(edit('CMP-1'))).toEqual(['design', 'readiness'])
    expect(rerun(edit('F-1'))).toEqual(['scope', 'requirements', 'readiness'])
    expect(rerun(edit('FR-1'))).toEqual(['requirements', 'design', 'readiness'])
    expect(rerun(CARDS, LINKS.filter((l) => l.relation !== 'delivered_by'))).toEqual(['readiness'])
    expect(rerun(CARDS, LINKS.filter((l) => l.relation !== 'implemented_by'))).toEqual(['requirements', 'design', 'readiness'])
  })
})
