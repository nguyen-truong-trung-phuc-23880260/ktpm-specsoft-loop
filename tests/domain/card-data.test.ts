import { describe, expect, it } from 'vitest'
import { CardData, KEY_PREFIX, parseCardData } from '@/domain/card-data'
import { CardType } from '@/domain/schemas'

const statement = { text: 'Product A sends reminders.', checkIds: ['e1'] }

const GOOD: Record<keyof typeof CardData, object> = {
  feature: { priority: 'must' },
  constraint: { category: 'budget' },
  differentiator: { existsToday: [statement], unmetNeed: [], whyItMatters: 'w', forWhom: 'f', testableBy: 't' },
  requirement: {
    story: { role: 'receptionist', want: 'reminders sent', benefit: 'fewer calls' },
    priority: 'must',
    acceptanceCriteria: [{ given: 'an appointment tomorrow', when: 'it is 24 hours before', then: 'one SMS is sent' }],
    edgeCases: [],
  },
  quality_requirement: { category: 'reliability', target: '99% within 5 minutes', howVerified: 'send log' },
  tech_choice: { area: 'database', chosen: 'Postgres', alternatives: [{ name: 'SQLite', whyNot: 'one writer' }], reasons: [statement] },
  component: { kind: 'worker', responsibilities: ['send reminders'] },
  entity: { fields: [{ name: 'phone', type: 'string', required: true, notes: '' }], personalData: true, retention: '30 days' },
  endpoint: { kind: 'http', method: 'POST', path: '/appointments', auth: 'session', request: '', response: '', errors: [] },
  screen: { purpose: 'today', elements: ['list'], states: ['empty'] },
  milestone: { order: 1, outcome: 'one reminder end to end' },
  task: { hours: { low: 2, likely: 4, high: 8 }, doneWhen: 'the test passes' },
}

describe('parseCardData', () => {
  it('accepts good data and rejects wrong data for every type that has data', () => {
    for (const type of Object.keys(CardData) as (keyof typeof CardData)[]) {
      expect(parseCardData(type, GOOD[type]), type).toEqual(GOOD[type])
      expect(() => parseCardData(type, {}), type).toThrow()
      expect(() => parseCardData(type, 'text'), type).toThrow()
    }
  })

  it('rejects data on a type that has none', () => {
    expect(parseCardData('problem', undefined)).toBeUndefined()
    expect(() => parseCardData('problem', { priority: 'must' })).toThrow()
  })

  it('has its own key prefix for every card type', () => {
    expect(new Set(CardType.options.map((t) => KEY_PREFIX[t])).size).toBe(CardType.options.length)
  })
})
