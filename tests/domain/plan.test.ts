import { describe, expect, it } from 'vitest'
import {
  checkPlan,
  estimateOf,
  planRequest,
  priceCosts,
  quoteStatesPrice,
  shrinkPlan,
  smallerPlans,
  standardShrinks,
  tidyPlan,
  type PlanContext,
  type PlanOutput,
} from '@/domain/plan'
import type { Card, CardType } from '@/domain/schemas'

const card = (id: string, type: CardType, data?: unknown, over: Partial<Card> = {}): Card => ({
  id, key: id.toUpperCase(), type, title: id, body: '', data, status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})
const requirement = (priority: string) => ({ story: { role: 'r', want: 'w', benefit: 'b' }, priority, acceptanceCriteria: [{ given: 'g', when: 'w', then: '1' }], edgeCases: [] })
const task = (hours: number) => ({ hours: { low: hours, likely: hours, high: hours }, doneWhen: 'done' })

/** Three features (must, should, could), each with a requirement and a task, the tasks in a chain. */
function context(hours = 60): PlanContext {
  const priorities = ['must', 'should', 'could']
  return {
    cards: priorities.flatMap((p, i) => [card(`f${i}`, 'feature', { priority: p }), card(`r${i}`, 'requirement', requirement(p)), card(`t${i}`, 'task', task(hours))]),
    links: priorities.flatMap((_, i) => [
      { fromCardId: `r${i}`, toCardId: `f${i}`, relation: 'refines' },
      { fromCardId: `r${i}`, toCardId: `t${i}`, relation: 'delivered_by' },
      ...(i ? [{ fromCardId: `t${i}`, toCardId: `t${i - 1}`, relation: 'depends_on' }] : []),
    ]),
    limits: { teamSize: 1, hoursPerWeekEach: 10, deadlineWeeks: 14 },
    costs: [],
  }
}

const change = { title: 'Smaller', explanation: '', postponeFeatureIds: [], removeTaskIds: [], reducedTasks: [] }

describe('tidyPlan', () => {
  const draft = (ref: string, dependsOn: string[]) => ({ ref, title: ref, body: '', hours: { low: 5, likely: 1, high: -2 }, doneWhen: '', delivers: [], dependsOn })

  it('orders the hours and leaves out what would close a cycle', () => {
    const out: PlanOutput = { milestones: [{ title: 'M', outcome: '', tasks: [draft('a', ['c']), draft('b', ['a', 'ghost']), draft('c', ['b'])] }], runningCosts: [] }
    const { milestones, cycles } = tidyPlan(out)
    expect(cycles).toBe(1)
    expect(milestones[0].tasks.map((t) => t.dependsOn)).toEqual([['c'], ['a'], []])
    expect(milestones[0].tasks[0].hours).toEqual({ low: 0, likely: 1, high: 5 })
  })
})

describe('checkPlan', () => {
  it('reports a must requirement without a task, unless its feature is postponed', () => {
    const s = context()
    s.cards = s.cards.filter((c) => c.id !== 't0')
    expect(checkPlan(s)).toMatchObject([{ kind: 'uncovered', cardId: 'r0' }])
    s.cards = s.cards.map((c) => (c.id === 'f0' ? { ...c, data: { priority: 'not_now' } } : c))
    expect(checkPlan(s)).toEqual([])
  })
})

describe('prices', () => {
  it('takes a price from research only when its quote states it in dollars', () => {
    expect(quoteStatesPrice('$0.0079 per message', 0.0079)).toBe(true)
    expect(quoteStatesPrice('Plans from USD 1,200 a year', 1200)).toBe(true)
    expect(quoteStatesPrice('€10 per month', 10)).toBe(false)
    expect(quoteStatesPrice('$10 per month', 1)).toBe(false)
    expect(quoteStatesPrice('Free for small teams', 0)).toBe(true)
  })

  it('marks every other price as assumed', () => {
    const cost = { name: 'SMS', kind: 'sms' as const, unitsPerMonth: 100, priceCell: 'r1.pricing', unitPriceUsd: 0.01 }
    const cells = [{ id: 'r1.pricing', quote: '$0.01 per message', url: 'https://sms.example' }]
    expect(priceCosts([cost], cells)).toMatchObject([{ source: 'research', unitPriceUsd: 0.01, url: 'https://sms.example' }])
    expect(priceCosts([{ ...cost, unitPriceUsd: 0.002 }], cells)).toMatchObject([{ source: 'assumed', unitPriceUsd: 0.05 }])
    expect(priceCosts([{ ...cost, priceCell: '' }], cells)).toMatchObject([{ source: 'assumed' }])
  })
})

describe('smaller plans', () => {
  it('drops the tasks of a postponed feature and keeps the chain together', () => {
    const s = context()
    const result = shrinkPlan(s, { ...change, postponeFeatureIds: ['f1'] })
    expect(result.removed).toEqual(['t1'])
    expect(result.tasks.find((t) => t.id === 't2')!.dependsOn).toEqual(['t0'])
  })

  it('keeps and counts a task the user confirmed, even when its feature is postponed', () => {
    const s = context()
    s.cards = s.cards.map((c) => (c.id === 't1' ? { ...c, status: 'CONFIRMED' as const } : c))
    const result = shrinkPlan(s, { ...change, postponeFeatureIds: ['f1'] })
    expect(result.removed).toEqual([])
    expect(result.tasks.map((t) => t.id)).toContain('t1')
  })

  it('never postpones a must feature or removes its last task', () => {
    const s = context()
    const result = shrinkPlan(s, { ...change, postponeFeatureIds: ['f0'], removeTaskIds: ['t0'] })
    expect(result).toMatchObject({ postponed: [], removed: [] })
  })

  it('re-estimates every option in code and recommends the one that fits with least postponed', () => {
    const s = context()
    const base = estimateOf(s)
    expect(base.verdict).toBe('exceeds')
    const plans = smallerPlans(s, standardShrinks(s.cards))
    expect(plans.map((p) => p.postponed)).toEqual([['F2'], ['F1', 'F2']])
    expect(plans.map((p) => p.estimate)).toEqual(plans.map((p) => shrinkPlan(s, p).estimate))
    expect(plans.map((p) => p.estimate.verdict)).toEqual(['exceeds', 'fits'])

    const request = planRequest(base, s.limits, plans, '', new Set())!
    expect(request.options.map((o) => o.recommended)).toEqual([false, false, true])
    expect(request.options[2].explanation).toContain(`about ${plans[1].estimate.weeks!.toFixed(1)} weeks of 14`)
    // A plan that would postpone what the user prioritised is offered but not recommended.
    const theirs = planRequest(base, s.limits, plans, '', new Set(['f1']))!
    expect(theirs.options.map((o) => o.recommended)).toEqual([false, true, false])
  })

  it('asks nothing when the plan fits', () => {
    const s = context(10)
    expect(planRequest(estimateOf(s), s.limits, smallerPlans(s, standardShrinks(s.cards)), '', new Set())).toBeNull()
  })
})
