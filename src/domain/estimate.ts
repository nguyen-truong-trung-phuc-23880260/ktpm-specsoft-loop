import { z } from 'zod'

/** The plan estimator (planning/05-agents-tools-judges.md): deterministic, no model. */

export const ESTIMATE_CONSTANTS = {
  /** Standard deviations added to the expected effort: about 80% likely. */
  confidenceZ: 0.84,
  /** 20% for work nobody listed. */
  unlistedWork: 1.2,
  /** 30% of the hours go to meetings, reviews and study. */
  focus: 0.7,
  /** From this share of a limit on, a plan is tight. */
  tightFrom: 0.8,
} as const

export const Verdict = z.enum(['fits', 'tight', 'exceeds'])
export type Verdict = z.infer<typeof Verdict>

const Limit = z.object({ ratio: z.number().nullable(), verdict: Verdict })

export const Estimate = z.object({
  /** Expected effort E and its standard deviation S, in hours. */
  effortHours: z.number(),
  sdHours: z.number(),
  /** E + z·S, plus the unlisted work. */
  cautiousHours: z.number(),
  criticalPathHours: z.number(),
  /** Null when the team or its hours are unknown. */
  capacityPerWeek: z.number().nullable(),
  weeks: z.number().nullable(),
  monthlyCostUsd: z.number(),
  /** Null when no limit was given. */
  time: Limit.nullable(),
  money: Limit.nullable(),
  /** The worse of the two; `unknown` when there is no limit at all. */
  verdict: z.enum([...Verdict.options, 'unknown']),
})
export type Estimate = z.infer<typeof Estimate>

export type EstimateTask = { id: string; hours: { low: number; likely: number; high: number }; dependsOn: string[] }

export type Limits = { teamSize?: number; hoursPerWeekEach?: number; deadlineWeeks?: number; monthlyBudgetUsd?: number }

export type EstimateInput = { tasks: EstimateTask[]; limits: Limits; costs: { unitPriceUsd: number; unitsPerMonth: number }[] }

export const expectedHours = (h: EstimateTask['hours']) => (h.low + 4 * h.likely + h.high) / 6
export const hoursSd = (h: EstimateTask['hours']) => (h.high - h.low) / 6

/** The longest chain of dependent tasks in expected hours. A link that closes a cycle is not followed. */
export function criticalPath(tasks: EstimateTask[]): number {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const done = new Map<string, number>()
  const open = new Set<string>()
  const length = (task: EstimateTask): number => {
    const known = done.get(task.id)
    if (known !== undefined) return known
    open.add(task.id)
    let before = 0
    for (const id of task.dependsOn) {
      const need = byId.get(id)
      if (need && !open.has(id)) before = Math.max(before, length(need))
    }
    open.delete(task.id)
    const total = before + expectedHours(task.hours)
    done.set(task.id, total)
    return total
  }
  return tasks.reduce((max, t) => Math.max(max, length(t)), 0)
}

function judge(used: number, limit: number): z.infer<typeof Limit> {
  // A limit of zero is met only by using nothing.
  if (limit <= 0) return used > 0 ? { ratio: null, verdict: 'exceeds' } : { ratio: 0, verdict: 'fits' }
  const ratio = used / limit
  return { ratio, verdict: ratio > 1 ? 'exceeds' : ratio >= ESTIMATE_CONSTANTS.tightFrom ? 'tight' : 'fits' }
}

const RANK: Record<Verdict, number> = { fits: 0, tight: 1, exceeds: 2 }

export function estimatePlan({ tasks, limits, costs }: EstimateInput): Estimate {
  const { confidenceZ, unlistedWork, focus } = ESTIMATE_CONSTANTS
  const effortHours = tasks.reduce((sum, t) => sum + expectedHours(t.hours), 0)
  const sdHours = Math.sqrt(tasks.reduce((sum, t) => sum + hoursSd(t.hours) ** 2, 0))
  const cautiousHours = (effortHours + confidenceZ * sdHours) * unlistedWork
  const criticalPathHours = criticalPath(tasks)
  const { teamSize, hoursPerWeekEach, deadlineWeeks, monthlyBudgetUsd } = limits
  const capacityPerWeek = teamSize && hoursPerWeekEach ? teamSize * hoursPerWeekEach * focus : null
  // Adding people does not shorten the longest chain.
  const weeks = capacityPerWeek && hoursPerWeekEach ? Math.max(cautiousHours / capacityPerWeek, criticalPathHours / (hoursPerWeekEach * focus)) : null
  const monthlyCostUsd = costs.reduce((sum, c) => sum + c.unitPriceUsd * c.unitsPerMonth, 0)

  const time = weeks !== null && deadlineWeeks ? judge(weeks, deadlineWeeks) : null
  const money = monthlyBudgetUsd !== undefined ? judge(monthlyCostUsd, monthlyBudgetUsd) : null
  const given = [time, money].flatMap((l) => (l ? [l.verdict] : []))
  const verdict = given.length ? given.reduce((worst, v) => (RANK[v] > RANK[worst] ? v : worst)) : 'unknown'

  return { effortHours, sdHours, cautiousHours, criticalPathHours, capacityPerWeek, weeks, monthlyCostUsd, time, money, verdict }
}
