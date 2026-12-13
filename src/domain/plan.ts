import { z } from 'zod'
import { ASSUMED_PRICES, COST_KINDS, type CostKind } from '@/config/pricing'
import { CardData } from './card-data'
import { ESTIMATE_CONSTANTS, Estimate, estimatePlan, type EstimateTask, type Limits } from './estimate'
import { featurePriority, requirementData } from './requirement-checks'
import type { Card, DecisionRequest, IssueKind } from './schemas'

/** S7, plan and feasibility (planning/04-pipeline.md, S7). Every number here comes from code. */

const Hours = CardData.task.shape.hours

/** Output of the `planner` agent. */
export const PlanOutput = z.object({
  milestones: z.array(
    z.object({
      title: z.string(),
      outcome: z.string(),
      tasks: z.array(
        z.object({
          ref: z.string(),
          title: z.string(),
          body: z.string(),
          hours: Hours,
          doneWhen: z.string(),
          /** Requirement ids this task delivers. */
          delivers: z.array(z.string()),
          /** Refs of tasks that must be done first. */
          dependsOn: z.array(z.string()),
        }),
      ),
    }),
  ),
  runningCosts: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(COST_KINDS),
      /** Counted in the unit of the price. */
      unitsPerMonth: z.number().min(0),
      /** The research cell with the price, and the price read from it; empty and 0 when there is none. */
      priceCell: z.string(),
      unitPriceUsd: z.number().min(0),
    }),
  ),
})
export type PlanOutput = z.infer<typeof PlanOutput>

export const MAX_TASKS = 40

/** low ≤ likely ≤ high, none negative. */
export function tidyHours(h: { low: number; likely: number; high: number }) {
  const [low, likely, high] = [h.low, h.likely, h.high].map((n) => (Number.isFinite(n) && n > 0 ? n : 0)).sort((a, b) => a - b)
  return { low, likely, high }
}

export type PlannedTask = PlanOutput['milestones'][number]['tasks'][number]

/** Milestones with usable tasks, unique refs, and dependencies that form no cycle. */
export function tidyPlan(output: PlanOutput) {
  const refs = new Set<string>()
  const renamed = new Map<string, string>()
  let n = 0
  const milestones = output.milestones
    .map((m) => ({
      title: m.title.trim(),
      outcome: m.outcome.trim(),
      tasks: m.tasks
        .filter((t) => t.title.trim() && n < MAX_TASKS)
        .map((t) => {
          n++
          let ref = t.ref.trim() || `task-${n}`
          while (refs.has(ref)) ref = `${ref}-${n}`
          refs.add(ref)
          if (!renamed.has(t.ref.trim())) renamed.set(t.ref.trim(), ref)
          return { ...t, ref, title: t.title.trim(), body: t.body.trim(), hours: tidyHours(t.hours) }
        }),
    }))
    .filter((m) => m.title && m.tasks.length)

  // A dependency that would close a cycle is left out.
  const needs = new Map<string, string[]>()
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    from === to || (!seen.has(from) && (seen.add(from), (needs.get(from) ?? []).some((d) => reaches(d, to, seen))))
  let cycles = 0
  for (const task of milestones.flatMap((m) => m.tasks)) {
    const accepted: string[] = []
    needs.set(task.ref, accepted)
    for (const name of new Set(task.dependsOn.map((d) => d.trim()))) {
      const need = renamed.get(name) ?? name
      if (!refs.has(need)) continue
      if (reaches(need, task.ref)) cycles++
      else accepted.push(need)
    }
    task.dependsOn = accepted
  }
  return { milestones, cycles }
}

export type PlanState = { cards: Card[]; links: { fromCardId: string; toCardId: string; relation: string }[] }

/** The requirements that must have a task: the must-haves of features that are not left for later. */
export function mustRequirements({ cards, links }: PlanState): Card[] {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const later = new Set(
    links.flatMap((l) => {
      const feature = byId.get(l.toCardId)
      return l.relation === 'refines' && feature?.type === 'feature' && featurePriority(feature) === 'not_now' ? [l.fromCardId] : []
    }),
  )
  return cards.filter((c) => c.type === 'requirement' && c.status !== 'MISSING' && !later.has(c.id) && requirementData(c)?.priority === 'must')
}

export type PlanFinding = { kind: Extract<IssueKind, 'uncovered'>; cardId: string; description: string; impact: number }

export function checkPlan(state: PlanState): PlanFinding[] {
  const tasks = new Set(state.cards.filter((c) => c.type === 'task').map((c) => c.id))
  const delivered = new Set(state.links.flatMap((l) => (l.relation === 'delivered_by' && tasks.has(l.toCardId) ? [l.fromCardId] : [])))
  return mustRequirements(state)
    .filter((r) => !delivered.has(r.id))
    .map((r) => ({ kind: 'uncovered', cardId: r.id, description: `No task delivers the must-have requirement ${r.key} "${r.title}".`, impact: 3 }))
}

/** The tasks of the saved plan as the estimator reads them. */
export function estimateTasks({ cards, links }: PlanState): EstimateTask[] {
  return cards.flatMap((c) => {
    const data = c.type === 'task' ? CardData.task.safeParse(c.data).data : undefined
    if (!data) return []
    return [{ id: c.id, hours: data.hours, dependsOn: links.flatMap((l) => (l.relation === 'depends_on' && l.fromCardId === c.id ? [l.toCardId] : [])) }]
  })
}

export const CostItem = z.object({
  name: z.string(),
  kind: z.enum(COST_KINDS),
  unit: z.string(),
  unitPriceUsd: z.number(),
  unitsPerMonth: z.number(),
  source: z.enum(['research', 'assumed']),
  url: z.string().optional(),
  quote: z.string().optional(),
})
export type CostItem = z.infer<typeof CostItem>

export type PriceCell = { id: string; quote: string; url: string }

/** Whether a dollar quote states this number. A free price needs the word. */
export function quoteStatesPrice(quote: string, price: number): boolean {
  if (price === 0) return /\bfree\b/i.test(quote)
  if (!/\$|\bUSD\b/i.test(quote)) return false
  return (quote.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).some((n) => Number(n.replace(/,/g, '')) === price)
}

/** A price read from research is used only when its quote states it; otherwise it is an assumption. */
export function priceCosts(costs: PlanOutput['runningCosts'], cells: PriceCell[]): CostItem[] {
  const byId = new Map(cells.map((c) => [c.id, c]))
  return costs
    .filter((c) => c.name.trim() && c.unitsPerMonth >= 0)
    .map((c) => {
      const kind: CostKind = c.kind
      const base = { name: c.name.trim(), kind, unitsPerMonth: c.unitsPerMonth }
      const cell = byId.get(c.priceCell.trim())
      return cell && quoteStatesPrice(cell.quote, c.unitPriceUsd)
        ? { ...base, unit: 'unit of the quoted price', unitPriceUsd: c.unitPriceUsd, source: 'research' as const, url: cell.url, quote: cell.quote }
        : { ...base, ...ASSUMED_PRICES[kind], source: 'assumed' as const }
    })
}

/** A way to make the plan smaller, in terms the estimator understands. */
export const Shrink = z.object({
  title: z.string(),
  explanation: z.string(),
  postponeFeatureIds: z.array(z.string()),
  removeTaskIds: z.array(z.string()),
  /** Tasks that get shorter, for example because an existing service replaces own code. */
  reducedTasks: z.array(z.object({ taskId: z.string(), hours: Hours })),
})
export type Shrink = z.infer<typeof Shrink>

/** Output of the `plan-advisor` agent. */
export const PlanAdviceOutput = z.object({ explanation: z.string(), options: z.array(Shrink) })
export type PlanAdviceOutput = z.infer<typeof PlanAdviceOutput>

export const SmallerPlan = z.object({
  title: z.string(),
  explanation: z.string(),
  postponeFeatureIds: z.array(z.string()),
  /** Keys of the postponed features, for display. */
  postponed: z.array(z.string()),
  removeTaskIds: z.array(z.string()),
  reducedTasks: z.array(z.object({ taskId: z.string(), hours: Hours })),
  estimate: Estimate,
})
export type SmallerPlan = z.infer<typeof SmallerPlan>

export type PlanContext = PlanState & { limits: Limits; costs: CostItem[] }

export const estimateOf = (ctx: PlanContext) => estimatePlan({ tasks: estimateTasks(ctx), limits: ctx.limits, costs: ctx.costs })

/**
 * Applies a change to the plan in memory. Only should and could features can be postponed, and no
 * must-have requirement loses its last task.
 */
export function shrinkPlan(ctx: PlanContext, change: Shrink) {
  const byId = new Map(ctx.cards.map((c) => [c.id, c]))
  const postponed = [...new Set(change.postponeFeatureIds)].flatMap((id) => {
    const card = byId.get(id)
    return card?.type === 'feature' && ['should', 'could'].includes(featurePriority(card)) ? [card] : []
  })
  const later = new Set(postponed.map((f) => f.id))
  const postponedRequirements = new Set(ctx.links.flatMap((l) => (l.relation === 'refines' && later.has(l.toCardId) ? [l.fromCardId] : [])))
  const must = new Set(mustRequirements(ctx).map((c) => c.id).filter((id) => !postponedRequirements.has(id)))

  const delivers = new Map<string, string[]>()
  for (const l of ctx.links) if (l.relation === 'delivered_by') delivers.set(l.toCardId, [...(delivers.get(l.toCardId) ?? []), l.fromCardId])
  const tasks = ctx.cards.filter((c) => c.type === 'task')

  // Tasks that only served what is postponed go with it. A task the user confirmed stays, and is counted.
  const removed = new Set(tasks.filter((t) => t.status !== 'CONFIRMED' && delivers.get(t.id)?.every((r) => postponedRequirements.has(r))).map((t) => t.id))
  const coveredWithout = (id: string) => [...must].every((r) => tasks.some((t) => t.id !== id && !removed.has(t.id) && delivers.get(t.id)?.includes(r)) || !delivers.get(id)?.includes(r))
  for (const id of change.removeTaskIds) {
    if (byId.get(id)?.type === 'task' && byId.get(id)!.status !== 'CONFIRMED' && coveredWithout(id)) removed.add(id)
  }

  const reduced = new Map<string, { low: number; likely: number; high: number }>()
  for (const r of change.reducedTasks) {
    const card = byId.get(r.taskId)
    const data = card?.type === 'task' && card.status !== 'CONFIRMED' && !removed.has(card.id) ? CardData.task.safeParse(card.data).data : undefined
    const hours = tidyHours(r.hours)
    if (data && hours.likely < data.hours.likely) reduced.set(r.taskId, hours)
  }

  // A task that waited for a removed one now waits for what that one waited for.
  const needs = (id: string) => ctx.links.flatMap((l) => (l.relation === 'depends_on' && l.fromCardId === id ? [l.toCardId] : []))
  const bridged = (id: string, seen = new Set<string>()): string[] =>
    needs(id).flatMap((n) => (!removed.has(n) ? [n] : seen.has(n) ? [] : (seen.add(n), bridged(n, seen))))
  const estimateInput = estimateTasks(ctx)
    .filter((t) => !removed.has(t.id))
    .map((t) => ({ ...t, hours: reduced.get(t.id) ?? t.hours, dependsOn: [...new Set(bridged(t.id))] }))

  return {
    postponed,
    removed: [...removed],
    reduced: [...reduced].map(([taskId, hours]) => ({ taskId, hours })),
    tasks: estimateInput,
    estimate: estimatePlan({ tasks: estimateInput, limits: ctx.limits, costs: ctx.costs }),
  }
}

/** The changes code can always offer, so an oversized plan has smaller ones even without the advisor. */
export function standardShrinks(cards: Card[]): Shrink[] {
  const ids = (priorities: string[]) => cards.filter((c) => c.type === 'feature' && priorities.includes(featurePriority(c))).map((c) => c.id)
  const shrink = (title: string, explanation: string, postponeFeatureIds: string[]) => ({ title, explanation, postponeFeatureIds, removeTaskIds: [], reducedTasks: [] })
  const could = ids(['could'])
  const both = ids(['should', 'could'])
  return [
    ...(could.length ? [shrink('Postpone the could-have features', 'Builds the must-have and should-have features first.', could)] : []),
    ...(both.length > could.length ? [shrink('Keep only the must-have features', 'Postpones every should-have and could-have feature.', both)] : []),
  ]
}

export const MAX_SMALLER = 3

const size = (e: Estimate) => [e.weeks ?? e.cautiousHours, e.monthlyCostUsd]

/** Every change re-estimated by the same code; those that change nothing, or repeat one, are dropped. */
export function smallerPlans(ctx: PlanContext, proposals: Shrink[]): SmallerPlan[] {
  const base = size(estimateOf(ctx))
  const seen = new Set<string>()
  return proposals
    .flatMap((p) => {
      const result = shrinkPlan(ctx, p)
      const after = size(result.estimate)
      const signature = JSON.stringify([result.postponed.map((f) => f.id).sort(), result.removed.sort(), result.reduced])
      if (!p.title.trim() || !after.some((v, i) => v < base[i] - 1e-9) || seen.has(signature)) return []
      seen.add(signature)
      return [
        {
          title: p.title.trim(),
          explanation: p.explanation.trim(),
          postponeFeatureIds: result.postponed.map((f) => f.id),
          postponed: result.postponed.map((f) => f.key),
          removeTaskIds: result.removed,
          reducedTasks: result.reduced,
          estimate: result.estimate,
        },
      ]
    })
    .slice(0, MAX_SMALLER)
}

const money = (n: number) => `$${n.toFixed(n < 100 && !Number.isInteger(n) ? 2 : 0)}`

/** One line of numbers for an estimate, with the limits they are compared with. */
export function estimateSummary(e: Estimate, limits: Limits): string {
  const time =
    e.weeks === null
      ? `about ${Math.round(e.cautiousHours)} hours of work`
      : `about ${e.weeks.toFixed(1)} weeks${limits.deadlineWeeks ? ` of ${limits.deadlineWeeks}` : ''}`
  const cost = `${money(e.monthlyCostUsd)} a month${limits.monthlyBudgetUsd !== undefined ? ` of ${money(limits.monthlyBudgetUsd)}` : ''}`
  return `${time}, ${cost}: ${e.verdict === 'unknown' ? 'no limit to compare with' : e.verdict}`
}

export const PLAN_DECISION = 's7-plan'

const RANK = { fits: 0, unknown: 1, tight: 1, exceeds: 2 } as const

/**
 * The smaller plan to recommend: the best verdict, then the fewest postponed features. Option A
 * (keep) is recommended when nothing improves on it. A plan that would postpone a feature the user
 * prioritised is never recommended.
 */
export function recommendedPlan(base: Estimate, plans: SmallerPlan[], userFeatures: Set<string>): number {
  let best = -1
  const score = (p: SmallerPlan) => [RANK[p.estimate.verdict], p.postponed.length, p.estimate.weeks ?? p.estimate.cautiousHours]
  for (const [i, p] of plans.entries()) {
    if (p.postponeFeatureIds.some((id) => userFeatures.has(id)) || RANK[p.estimate.verdict] >= RANK[base.verdict]) continue
    if (best < 0 || score(p).join() !== score(plans[best]).join() && compare(score(p), score(plans[best])) < 0) best = i
  }
  if (best >= 0) return best
  // Nothing reaches a better verdict: the smallest one still helps most.
  const allowed = plans.flatMap((p, i) => (p.postponeFeatureIds.some((id) => userFeatures.has(id)) ? [] : [i]))
  return allowed.sort((a, b) => size(plans[a].estimate)[0] - size(plans[b].estimate)[0])[0] ?? -1
}

const compare = (a: number[], b: number[]) => a.map((v, i) => v - b[i]).find((d) => d !== 0) ?? 0

/** Null when the plan fits or there is nothing smaller to choose. */
export function planRequest(base: Estimate, limits: Limits, plans: SmallerPlan[], advice: string, userFeatures: Set<string>): DecisionRequest | null {
  if ((base.verdict !== 'tight' && base.verdict !== 'exceeds') || !plans.length) return null
  const recommended = recommendedPlan(base, plans, userFeatures)
  return {
    decisionId: PLAN_DECISION,
    stage: 's7',
    question: base.verdict === 'exceeds' ? 'The plan is larger than your limits. Which plan do you want?' : 'The plan is tight. Which plan do you want?',
    context: advice.trim() || 'Every number below is computed from the task hours and the prices in the plan.',
    options: [
      { title: 'Keep the plan', explanation: estimateSummary(base, limits), example: 'Nothing is postponed.', recommended: recommended < 0 },
      ...plans.map((p, i) => ({
        title: p.title,
        explanation: `${p.explanation} ${estimateSummary(p.estimate, limits)}`.trim(),
        example: p.postponed.length ? `Postpones ${p.postponed.join(', ')}.` : 'Keeps every feature.',
        recommended: i === recommended,
      })),
    ].map((o, i) => ({ ...o, id: String.fromCharCode(65 + i) })),
    allowEdit: true,
    allowOther: true,
  }
}

/** Everything a feasibility report keeps (planning/03-data-model.md). */
export const FeasibilityInputs = z.object({
  limits: z.object({
    teamSize: z.number().optional(),
    hoursPerWeekEach: z.number().optional(),
    deadlineWeeks: z.number().optional(),
    monthlyBudgetUsd: z.number().optional(),
  }),
  costs: z.array(CostItem),
  constants: z.record(z.string(), z.number()),
  /** What the user wrote when choosing. */
  note: z.string().optional(),
})
export type FeasibilityInputs = z.infer<typeof FeasibilityInputs>

export const feasibilityInputs = (limits: Limits, costs: CostItem[], note?: string): FeasibilityInputs => ({
  limits: {
    teamSize: limits.teamSize,
    hoursPerWeekEach: limits.hoursPerWeekEach,
    deadlineWeeks: limits.deadlineWeeks,
    monthlyBudgetUsd: limits.monthlyBudgetUsd,
  },
  costs,
  constants: { ...ESTIMATE_CONSTANTS },
  note,
})

export type FeasibilityReport = { inputs: FeasibilityInputs; estimate: Estimate; suggestions: SmallerPlan[]; stale: boolean }
