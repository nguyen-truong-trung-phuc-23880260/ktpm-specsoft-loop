import { describe, expect, it } from 'vitest'
import { criticalPath, estimatePlan, type EstimateTask } from '@/domain/estimate'

/** Four independent tasks of the same size. */
const four = (low: number, likely: number, high: number): EstimateTask[] => [1, 2, 3, 4].map((i) => ({ id: `t${i}`, hours: { low, likely, high }, dependsOn: [] }))
const limits = { teamSize: 2, hoursPerWeekEach: 15, deadlineWeeks: 10 }

describe('estimatePlan', () => {
  // The hand-calculated cases of planning/05-agents-tools-judges.md.
  it('finds that E = 160, S = 20 exceeds 2 people × 15 h over 10 weeks', () => {
    const e = estimatePlan({ tasks: four(10, 40, 70), limits, costs: [] })
    expect(e.effortHours).toBeCloseTo(160)
    expect(e.sdHours).toBeCloseTo(20)
    expect(e.capacityPerWeek).toBeCloseTo(21)
    expect(e.cautiousHours).toBeCloseTo(212.16)
    expect(e.time!.ratio).toBeCloseTo(1.01, 2)
    expect(e).toMatchObject({ verdict: 'exceeds', time: { verdict: 'exceeds' }, money: null })
  })

  it('finds that E = 130, S = 18 is tight', () => {
    const e = estimatePlan({ tasks: four(5.5, 32.5, 59.5), limits, costs: [] })
    expect(e.cautiousHours).toBeCloseTo(174.14, 1)
    expect(e.time!.ratio).toBeCloseTo(0.83, 2)
    expect(e.verdict).toBe('tight')
  })

  it('does not let more people shorten a chain of dependent tasks', () => {
    const chain = four(20, 20, 20).map((t, i) => ({ ...t, dependsOn: i ? [`t${i}`] : [] }))
    expect(criticalPath(chain)).toBeCloseTo(80)
    const e = estimatePlan({ tasks: chain, limits: { ...limits, teamSize: 20 }, costs: [] })
    expect(e.weeks).toBeCloseTo(80 / 10.5)
  })

  it('ends on a cycle', () => {
    const tasks = [
      { id: 'a', hours: { low: 1, likely: 1, high: 1 }, dependsOn: ['b'] },
      { id: 'b', hours: { low: 1, likely: 1, high: 1 }, dependsOn: ['a'] },
    ]
    expect(criticalPath(tasks)).toBeCloseTo(2)
  })

  it('judges running cost, and takes the worse verdict', () => {
    const costs = [
      { unitPriceUsd: 10, unitsPerMonth: 1 },
      { unitPriceUsd: 0.05, unitsPerMonth: 700 },
    ]
    const e = estimatePlan({ tasks: four(1, 1, 1), limits: { ...limits, monthlyBudgetUsd: 50 }, costs })
    expect(e.monthlyCostUsd).toBeCloseTo(45)
    expect(e).toMatchObject({ verdict: 'tight', time: { verdict: 'fits' }, money: { verdict: 'tight' } })
  })

  it('takes a budget of zero as allowing no cost', () => {
    const run = (costs: { unitPriceUsd: number; unitsPerMonth: number }[]) => estimatePlan({ tasks: [], limits: { monthlyBudgetUsd: 0 }, costs }).money?.verdict
    expect(run([])).toBe('fits')
    expect(run([{ unitPriceUsd: 1, unitsPerMonth: 1 }])).toBe('exceeds')
  })

  it('gives no verdict when no limit is known', () => {
    const e = estimatePlan({ tasks: four(1, 2, 3), limits: { teamSize: 2 }, costs: [] })
    expect(e).toMatchObject({ weeks: null, capacityPerWeek: null, time: null, money: null, verdict: 'unknown' })
  })
})
