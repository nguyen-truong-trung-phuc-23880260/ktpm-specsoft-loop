import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { ASSUMED_PRICES } from '@/config/pricing'
import { CardData } from '@/domain/card-data'
import { DESIGN_TYPES, hasDesign, postponedRequirements } from '@/domain/design-checks'
import {
  CostItem,
  PLAN_DECISION,
  PlanAdviceOutput,
  PlanOutput,
  SmallerPlan,
  estimateOf,
  estimateTasks,
  feasibilityInputs,
  mustRequirements,
  planRequest,
  priceCosts,
  shrinkPlan,
  smallerPlans,
  standardShrinks,
  tidyPlan,
  type PlanContext,
  type Shrink,
} from '@/domain/plan'
import { BatchDecisionResult, Card, DecisionMode, DecisionRequest, Resources, type BatchDecisionStepInput } from '@/domain/schemas'
import { planAdvisor } from '../agents/plan-advisor'
import { planner } from '../agents/planner'
import { batchDecisionStep } from './shared/batch-decision-step'
import { callAgent, provenance } from './shared/call-agent'
import { cellBlocks, factCells } from './shared/fact-checks'
import { syncOutOfScope } from './shared/out-of-scope'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'
import { refreshStructureIssues } from './shared/structure-issues'

const STAGE = 's7'
const PLAN_TYPES = new Set(['milestone', 'task'])

const Ctx = z.object({
  projectId: z.string(),
  versionId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  brief: z.string(),
  limits: Resources,
})

const Saved = z.object({ ctx: Ctx, costs: z.array(CostItem), notes: z.array(z.string()) })
const Advised = Saved.extend({ suggestions: z.array(SmallerPlan), request: DecisionRequest.nullable() })

export const S7Output = z.object({
  milestones: z.number(),
  tasks: z.number(),
  verdict: z.string(),
  weeks: z.number().nullable(),
  monthlyCostUsd: z.number(),
  /** Smaller plans that were offered, and whether one was taken. */
  offered: z.number(),
  shrunk: z.boolean(),
  notes: z.array(z.string()),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const cardJson = (cards: Card[]) => JSON.stringify(cards.map(({ id, type, title, body, status, data }) => ({ id, type, title, body, status, data })), null, 2)

/** The cards, links, limits and prices an estimate is made from. */
async function planContext(versionId: string, limits: Resources, costs: CostItem[]): Promise<PlanContext> {
  const data = stageData()
  return { cards: await data.listCards(versionId), links: await data.listLinks(versionId), limits, costs }
}

const userFeatures = (cards: Card[]) => new Set(cards.filter((c) => c.type === 'feature' && CardData.feature.safeParse(c.data).data?.byUser).map((c) => c.id))

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const data = stageData()
    const project = await data.loadContext(inputData.projectId)
    const versionId = inputData.versionId ?? project.workingVersionId
    const cards = await data.listCards(versionId)
    if (!hasDesign(cards)) throw new Error('There is no design to plan. Run step 6 first.')
    await writer?.custom({ type: 'data-progress', data: { message: 'Planning the work' } })
    const context = cards.filter((c) => ['problem', 'goal', 'constraint'].includes(c.type) && c.status !== 'MISSING')
    const brief = [
      `The user's idea:\n${project.ideaText}`,
      project.rephrasing ? `The agreed plain-language reading:\n${project.rephrasing.plainLanguage}` : '',
      `Cards (id, type, title: text):\n${context.map((c) => `- ${c.id} (${c.type}) ${c.title}: ${c.body}`).join('\n') || '(none)'}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    return { projectId: inputData.projectId, versionId, mode: inputData.mode, userProfile: inputData.userProfile, brief, limits: project.resources ?? {} }
  },
})

/** The planner's milestones and tasks, with one repair round, saved as cards. */
const writePlan = createStep({
  id: 'write-plan',
  inputSchema: Ctx,
  outputSchema: Saved,
  execute: async ({ inputData: ctx, writer }) => {
    const data = stageData()
    const cards = await data.listCards(ctx.versionId)
    const links = await data.listLinks(ctx.versionId)
    const old = new Set(cards.filter((c) => PLAN_TYPES.has(c.type) && c.status !== 'CONFIRMED').map((c) => c.id))
    const kept = cards.filter((c) => PLAN_TYPES.has(c.type) && !old.has(c.id))
    const postponed = postponedRequirements({ cards, links })
    const requirements = cards.filter((c) => (c.type === 'requirement' || c.type === 'quality_requirement') && c.status !== 'MISSING' && !postponed.has(c.id))
    const cells = (await factCells(ctx.versionId)).filter((c) => c.field === 'pricing')

    const keptIds = new Set(kept.map((c) => c.id))
    const delivered = new Set(links.flatMap((l) => (l.relation === 'delivered_by' && keptIds.has(l.toCardId) ? [l.fromCardId] : [])))
    const must = mustRequirements({ cards, links }).filter((r) => !delivered.has(r.id))

    const prompt = [
      ctx.brief,
      `Requirements:\n${cardJson(requirements)}`,
      `Design:\n${cardJson(cards.filter((c) => DESIGN_TYPES.includes(c.type)))}`,
      `Tasks already planned (don't repeat them):\n${kept.map((c) => `- ${c.title}`).join('\n') || '(none)'}`,
      `Kinds of running cost and their units:\n${Object.entries(ASSUMED_PRICES).map(([kind, p]) => `- ${kind}: ${p.unit}`).join('\n')}`,
      `Research cells with prices:\n${cellBlocks(cells) || '(none)'}`,
    ].join('\n\n')
    const plan = async (extra: string) => {
      const out = await callAgent(planner, { role: 'generator', prompt: prompt + extra, schema: PlanOutput, projectId: ctx.projectId, stage: STAGE })
      return { out, ...tidyPlan(out) }
    }
    const missing = (p: Awaited<ReturnType<typeof plan>>) => {
      const covered = new Set(p.milestones.flatMap((m) => m.tasks.flatMap((t) => t.delivers.map((d) => d.trim()))))
      return must.filter((r) => !covered.has(r.id) && !covered.has(r.key))
    }

    let best = await plan('')
    if (!best.milestones.length && !kept.length) throw new Error('The planner returned no task.')
    const notes: string[] = []
    const problems = [
      ...missing(best).map((r) => `No task delivers the must-have requirement ${r.id} "${r.title}".`),
      ...(best.cycles ? ['Some tasks depend on each other in a circle.'] : []),
    ]
    if (problems.length) {
      await writer?.custom({ type: 'data-progress', data: { message: `Fixing ${problems.length} problems in the plan` } })
      try {
        const next = await plan(`\n\nYour last plan:\n${JSON.stringify(best.out)}\n\nReturn the whole plan again with these problems fixed:\n${problems.map((p) => `- ${p}`).join('\n')}`)
        if (next.milestones.length && missing(next).length <= missing(best).length) best = next
      } catch (error) {
        notes.push(`The repair round failed: ${message(error)}`)
      }
    }
    if (best.cycles) notes.push(`${best.cycles} dependencies that formed a circle were left out.`)

    await data.removeCards(ctx.versionId, [...old])
    const byKey = new Map(requirements.map((r) => [r.key, r.id]))
    const drafts: Parameters<typeof data.addCards>[2] = []
    const newLinks: { from: string; to: string; relation: string }[] = []
    const first = kept.filter((c) => c.type === 'milestone').length
    for (const [i, m] of best.milestones.entries()) {
      drafts.push({ ref: `m${i}`, type: 'milestone', title: m.title, body: m.outcome, status: 'PROPOSED', data: { order: first + i + 1, outcome: m.outcome } })
      for (const t of m.tasks) {
        const ref = `task:${t.ref}`
        drafts.push({ ref, type: 'task', title: t.title, body: t.body, status: 'PROPOSED', data: { hours: t.hours, doneWhen: t.doneWhen.trim() } })
        newLinks.push({ from: ref, to: `m${i}`, relation: 'part_of' })
        for (const id of new Set(t.delivers.map((d) => byKey.get(d.trim()) ?? d.trim()))) {
          if (requirements.some((r) => r.id === id)) newLinks.push({ from: id, to: ref, relation: 'delivered_by' })
        }
        for (const need of t.dependsOn) newLinks.push({ from: ref, to: `task:${need}`, relation: 'depends_on' })
      }
    }
    await data.addCards(ctx.versionId, STAGE, drafts, newLinks, provenance('generator', 'planner'))
    await writer?.custom({ type: 'data-progress', data: { message: `Planned ${drafts.length - best.milestones.length} tasks` } })
    return { ctx, costs: priceCosts(best.out.runningCosts, cells), notes }
  },
})

/** The estimate; when it does not fit, smaller plans, each re-estimated by the same code. */
const estimate = createStep({
  id: 'estimate-plan',
  inputSchema: Saved,
  outputSchema: Advised,
  execute: async ({ inputData, writer }) => {
    const { ctx, costs, notes } = inputData
    await refreshStructureIssues(ctx.versionId)
    const state = await planContext(ctx.versionId, ctx.limits, costs)
    const base = estimateOf(state)

    let suggestions: SmallerPlan[] = []
    let advice = ''
    if (base.verdict === 'tight' || base.verdict === 'exceeds') {
      await writer?.custom({ type: 'data-progress', data: { message: `The plan ${base.verdict === 'exceeds' ? 'exceeds your limits' : 'is tight'}: looking for smaller ones` } })
      let proposed: Shrink[] = []
      try {
        const shown = state.cards.filter((c) => ['feature', 'task', 'tech_choice', 'constraint'].includes(c.type))
        const out = await callAgent(planAdvisor, {
          role: 'generator',
          prompt: [ctx.brief, `Limits and estimate:\n${JSON.stringify({ limits: ctx.limits, estimate: base }, null, 2)}`, `Cards:\n${cardJson(shown)}`].join('\n\n'),
          schema: PlanAdviceOutput,
          projectId: ctx.projectId,
          stage: STAGE,
        })
        advice = out.explanation
        proposed = out.options
      } catch (error) {
        notes.push(`No advice on shrinking the plan: ${message(error)}`)
      }
      // The advisor's first idea, then the ones code can always offer, then its others.
      suggestions = smallerPlans(state, [...proposed.slice(0, 1), ...standardShrinks(state.cards), ...proposed.slice(1)])
    }
    await stageData().saveFeasibility(ctx.versionId, { inputs: feasibilityInputs(ctx.limits, costs), estimate: base, suggestions })
    return { ctx, costs, notes, suggestions, request: planRequest(base, ctx.limits, suggestions, advice, userFeatures(state.cards)) }
  },
})

/** Applies the chosen plan to the cards, then estimates what is there now. */
const applyChoice = createStep({
  id: 'apply-plan',
  inputSchema: BatchDecisionResult,
  outputSchema: S7Output,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { ctx, costs, notes, suggestions } = getStepResult(estimate)
    const data = stageData()
    const answered = inputData.answers.find((a) => a.decisionId === PLAN_DECISION)
    const answer = answered?.answer
    const note = answer && answer.kind !== 'select' ? answer.text : undefined
    // Option A keeps the plan; B, C, D are the smaller plans in order.
    const chosen = answer && answer.kind !== 'other' ? suggestions[answer.optionId.charCodeAt(0) - 66] : undefined

    if (chosen) {
      const byUser = answered!.decidedBy === 'user'
      await writer?.custom({ type: 'data-progress', data: { message: `Changing the plan: ${chosen.title}` } })
      const state = await planContext(ctx.versionId, ctx.limits, costs)
      // Only the user postpones a feature whose priority they set themselves.
      const theirs = userFeatures(state.cards)
      const result = shrinkPlan(state, { ...chosen, postponeFeatureIds: chosen.postponeFeatureIds.filter((id) => byUser || !theirs.has(id)) })

      for (const { taskId, hours } of result.reduced) {
        const task = state.cards.find((c) => c.id === taskId)!
        await data.reviseCard(ctx.versionId, taskId, { data: { ...(task.data as object), hours } }, byUser)
      }
      // What waited for a removed task now waits for what that one waited for.
      const before = new Set(estimateTasks(state).flatMap((t) => t.dependsOn.map((d) => `${t.id} ${d}`)))
      const bridges = result.tasks.flatMap((t) => t.dependsOn.filter((d) => !before.has(`${t.id} ${d}`)).map((d) => ({ from: t.id, to: d, relation: 'depends_on' })))
      await data.removeCards(ctx.versionId, result.removed.filter((id) => state.cards.find((c) => c.id === id)!.status !== 'CONFIRMED'))
      if (bridges.length) await data.addCards(ctx.versionId, STAGE, [], bridges, provenance('generator', 'planner'))

      for (const feature of result.postponed) await data.setPriority(ctx.versionId, feature.id, 'not_now', 'Left for later so that the plan fits your limits.', byUser)
      if (result.postponed.length) await syncOutOfScope(ctx.versionId, STAGE, provenance('generator', 'plan-advisor'))

      const cards = await data.listCards(ctx.versionId)
      const links = await data.listLinks(ctx.versionId)
      const used = new Set(links.flatMap((l) => (l.relation === 'part_of' ? [l.toCardId] : [])))
      await data.removeCards(ctx.versionId, cards.filter((c) => c.type === 'milestone' && c.status !== 'CONFIRMED' && !used.has(c.id)).map((c) => c.id))
    }

    await refreshStructureIssues(ctx.versionId)
    const state = await planContext(ctx.versionId, ctx.limits, costs)
    const final = estimateOf(state)
    await data.saveFeasibility(ctx.versionId, { inputs: feasibilityInputs(ctx.limits, costs, note), estimate: final, suggestions })
    return {
      milestones: state.cards.filter((c) => c.type === 'milestone').length,
      tasks: state.cards.filter((c) => c.type === 'task').length,
      verdict: final.verdict,
      weeks: final.weeks,
      monthlyCostUsd: final.monthlyCostUsd,
      offered: suggestions.length,
      shrunk: !!chosen,
      notes,
    }
  },
})

/**
 * S7 Plan and feasibility: planner (one repair round) -> estimate in code -> if it does not fit,
 * plan advisor, every option re-estimated by code -> the user picks a plan.
 */
export const s7Plan = createWorkflow({ id: 's7-plan', inputSchema: StageInput, outputSchema: S7Output })
  .then(loadContext)
  .then(writePlan)
  .then(estimate)
  .map(async ({ inputData }): Promise<BatchDecisionStepInput> => {
    const { ctx, request } = inputData
    return {
      projectId: ctx.projectId,
      versionId: ctx.versionId,
      mode: ctx.mode,
      userProfile: ctx.userProfile,
      request: {
        decisionId: 's7-confirm-plan',
        stage: STAGE,
        title: 'Does the plan fit?',
        context: 'The numbers come from the task hours and the prices in the plan.',
        items: request ? [request] : [],
        assumed: [],
      },
    }
  })
  .then(batchDecisionStep('choose-plan'))
  .then(applyChoice)
  .commit()
