import { randomUUID } from 'node:crypto'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { switches } from '@/config/variant'
import { CardData, type Statement } from '@/domain/card-data'
import { autoAnswer } from '@/domain/decisions'
import {
  DesignOutput,
  TechAdviceOutput,
  checkDraft,
  draftDesign,
  fixFor,
  techRequest,
  techTitle,
  tidyAreas,
  violationId,
  violationQuestion,
  type FixAction,
} from '@/domain/design'
import { DESIGN_TYPES, checkDesign, postponedRequirements } from '@/domain/design-checks'
import { NO_BUDGET, prioritizeQuestions } from '@/domain/question-priority'
import { requirementData } from '@/domain/requirement-checks'
import { BatchDecisionResult, Card, DecisionMode, DecisionRequest, type BatchDecisionStepInput } from '@/domain/schemas'
import { solutionDesigner } from '../agents/solution-designer'
import { techAdvisor } from '../agents/tech-advisor'
import { batchDecisionStep } from './shared/batch-decision-step'
import { callAgent, provenance } from './shared/call-agent'
import { cellBlocks, checkRecord, factCells, verifyStatements, type PendingCheck } from './shared/fact-checks'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'
import { refreshStructureIssues } from './shared/structure-issues'

/** A3 asks everything instead of spending a budget. */
const budget = () => (switches().askEverything ? NO_BUDGET : undefined)

const STAGE = 's6'
/** The parts the designer writes; technology choices are the advisor's. */
const BUILT = new Set<string>(DESIGN_TYPES.filter((t) => t !== 'tech_choice'))

const Ctx = z.object({
  projectId: z.string(),
  versionId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  brief: z.string(),
})

const Choice = z.object({
  cardId: z.string(),
  area: z.string(),
  uncertainty: z.number(),
  affectedCardIds: z.array(z.string()),
  request: DecisionRequest,
  options: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      explanation: z.string(),
      whyNot: z.string(),
      reasons: z.array(z.object({ text: z.string(), checkIds: z.array(z.string()) })),
    }),
  ),
})
type Choice = z.infer<typeof Choice>

const Advised = Ctx.extend({ choices: z.array(Choice), asked: z.array(Choice), assumed: z.array(Choice) })
const Designed = z.object({ ctx: Ctx, repaired: z.boolean(), notes: z.array(z.string()) })

const Violation = z.object({
  cardId: z.string(),
  uncertainty: z.number(),
  request: DecisionRequest,
  actions: z.record(z.string(), z.custom<FixAction>()),
})
const Checked = Designed.extend({ asked: z.array(Violation), assumed: z.array(Violation) })

export const S6Output = z.object({
  techChoices: z.number(),
  components: z.number(),
  entities: z.number(),
  endpoints: z.number(),
  screens: z.number(),
  /** Whether the designer was shown violations and asked to fix them. */
  repaired: z.boolean(),
  /** Violations still open. */
  violations: z.number(),
  notes: z.array(z.string()),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const cardJson = (cards: Card[]) => JSON.stringify(cards.map(({ id, type, title, body, status, data }) => ({ id, type, title, body, status, data })), null, 2)

/** The requirements the design must serve: those of features that are not left for later. */
function requirementsInScope(cards: Card[], links: { fromCardId: string; toCardId: string; relation: string }[]) {
  const postponed = postponedRequirements({ cards, links })
  return cards.filter((c) => (c.type === 'requirement' || c.type === 'quality_requirement') && c.status !== 'MISSING' && !postponed.has(c.id))
}

function techData(area: string, options: Choice['options'], chosen: string, reasons: Statement[]) {
  return { area, chosen, alternatives: options.filter((o) => o.name !== chosen).map(({ name, whyNot }) => ({ name, whyNot })), reasons }
}

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const data = stageData()
    const project = await data.loadContext(inputData.projectId)
    const versionId = inputData.versionId ?? project.workingVersionId
    const cards = await data.listCards(versionId)
    if (!requirementsInScope(cards, await data.listLinks(versionId)).length) {
      throw new Error('There are no requirements to design for. Run step 5 first.')
    }
    await writer?.custom({ type: 'data-progress', data: { message: 'Reading your requirements' } })
    const context = cards.filter((c) => ['problem', 'target_user', 'goal', 'constraint', 'differentiator'].includes(c.type) && c.status !== 'MISSING')
    const brief = [
      `The user's idea:\n${project.ideaText}`,
      project.rephrasing ? `The agreed plain-language reading:\n${project.rephrasing.plainLanguage}` : '',
      `Cards (id, type, title: text):\n${context.map((c) => `- ${c.id} (${c.type}) ${c.title}: ${c.body}`).join('\n') || '(none)'}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    return { projectId: inputData.projectId, versionId, mode: inputData.mode, userProfile: inputData.userProfile, brief }
  },
})

/** Technology options per area, each reason checked against its quote, saved as `tech_choice` cards. */
const adviseTech = createStep({
  id: 'advise-technology',
  inputSchema: Ctx,
  outputSchema: Advised,
  execute: async ({ inputData: ctx, writer }) => {
    const data = stageData()
    await writer?.custom({ type: 'data-progress', data: { message: 'Looking at technology options' } })
    const cards = await data.listCards(ctx.versionId)
    const requirements = requirementsInScope(cards, await data.listLinks(ctx.versionId))
    const decided = cards.filter((c) => c.type === 'tech_choice' && c.status === 'CONFIRMED')
    const areaOf = (c: Card) => CardData.tech_choice.safeParse(c.data).data?.area ?? c.title
    const cells = (await factCells(ctx.versionId)).filter((c) => c.kind === 'technology')
    const out = await callAgent(techAdvisor, {
      role: 'generator',
      prompt: [
        ctx.brief,
        `Requirements:\n${cardJson(requirements)}`,
        `Already decided:\n${decided.map((c) => `- ${c.title}`).join('\n') || '(none)'}`,
        `Research cells about technology:\n${cellBlocks(cells) || '(none: no research was done or nothing was verified)'}`,
      ].join('\n\n'),
      schema: TechAdviceOutput,
      projectId: ctx.projectId,
      stage: STAGE,
    })
    const areas = tidyAreas(out, decided.map(areaOf))

    // One check per (reason, cell). A reason naming no known cell is general knowledge.
    const cellById = new Map(cells.map((c) => [c.id, c]))
    const pending: (PendingCheck & { area: number })[] = []
    const options = areas.map((area, i) =>
      area.options.map((o) => ({
        id: o.id,
        name: o.name,
        explanation: o.explanation.trim(),
        whyNot: o.whyNot.trim(),
        reasons: o.reasons
          .filter((r) => r.text.trim())
          .map((reason): Statement => {
            const used = [...new Set(reason.cells)].flatMap((id) => cellById.get(id.trim()) ?? [])
            const checkIds = used.map((cell) => {
              const id = randomUUID()
              pending.push({ id, area: i, statement: reason.text.trim(), cell })
              return id
            })
            return { text: reason.text.trim(), checkIds }
          }),
      })),
    )
    if (pending.length) await writer?.custom({ type: 'data-progress', data: { message: `Checking ${pending.length} statements against their quotes` } })
    const outcomes = await verifyStatements(ctx.projectId, STAGE, pending)

    await data.removeCards(ctx.versionId, cards.filter((c) => c.type === 'tech_choice' && c.status !== 'CONFIRMED').map((c) => c.id))
    const saved = await data.addCards(
      ctx.versionId,
      STAGE,
      areas.map((area, i) => {
        const option = options[i][area.options.findIndex((o) => o.recommended)]
        return {
          ref: `t${i}`,
          type: 'tech_choice' as const,
          title: techTitle(area.area, option.name),
          body: option.explanation,
          status: 'PROPOSED' as const,
          data: techData(area.area, options[i], option.name, option.reasons),
        }
      }),
      [],
      provenance('generator', 'tech-advisor'),
    )
    await data.saveChecks(
      ctx.versionId,
      outcomes.map((outcome, i) => ({ ...checkRecord(outcome), cardId: saved.refToId[`t${pending[i].area}`], field: 'reason' as const })),
    )

    const known = new Set(requirements.map((r) => r.id))
    const choices: Choice[] = areas.map((area, i) => ({
      cardId: saved.refToId[`t${i}`],
      area: area.area,
      uncertainty: area.uncertainty,
      affectedCardIds: area.affectedCardIds.filter((id) => known.has(id)),
      request: techRequest(`s6:tech:${saved.refToId[`t${i}`]}`, area),
      options: options[i],
    }))
    const types = new Map((await data.listCards(ctx.versionId)).map((c) => [c.id, c.type]))
    // An area with one option is recorded, not asked.
    const { asked, assumed } = prioritizeQuestions(
      choices.filter((c) => c.options.length > 1).map((c) => ({ ...c, id: c.request.decisionId })),
      (id) => types.get(id),
      budget(),
    )
    return { ...ctx, choices, asked, assumed }
  },
})

const applyTech = createStep({
  id: 'apply-technology',
  inputSchema: BatchDecisionResult,
  outputSchema: Ctx,
  execute: async ({ inputData, getStepResult }) => {
    const { choices, projectId, versionId, mode, userProfile, brief } = getStepResult(adviseTech)
    const ctx = { projectId, versionId, mode, userProfile, brief }
    const byDecision = new Map(choices.map((c) => [c.request.decisionId, c]))
    for (const { decisionId, answer, decidedBy } of inputData.answers) {
      const choice = byDecision.get(decisionId)
      if (!choice) continue
      const byUser = decidedBy === 'user'
      const option = answer.kind === 'other' ? undefined : choice.options.find((o) => o.id === answer.optionId)
      const name = option?.name ?? (answer.kind === 'other' ? answer.text.split('\n')[0].slice(0, 80).trim() : '')
      if (!name) continue
      const body = answer.kind === 'select' ? option!.explanation : answer.text
      await stageData().reviseCard(
        ctx.versionId,
        choice.cardId,
        { title: techTitle(choice.area, name), body, data: techData(choice.area, choice.options, name, option?.reasons ?? []) },
        byUser,
      )
    }
    return ctx
  },
})

/** The designer's reply, checked; one repair round with the violations; then saved. */
const designSolution = createStep({
  id: 'design-solution',
  inputSchema: Ctx,
  outputSchema: Designed,
  execute: async ({ inputData: ctx, writer }) => {
    const data = stageData()
    await writer?.custom({ type: 'data-progress', data: { message: 'Designing the parts, data, interfaces and screens' } })
    const cards = await data.listCards(ctx.versionId)
    const links = await data.listLinks(ctx.versionId)
    // What an earlier run designed is replaced; what the user confirmed stays.
    const old = new Set(cards.filter((c) => BUILT.has(c.type) && c.status !== 'CONFIRMED').map((c) => c.id))
    const kept = cards.filter((c) => !old.has(c.id))
    const existing = { cards: kept, links: links.filter((l) => !old.has(l.fromCardId) && !old.has(l.toCardId)) }
    const requirements = requirementsInScope(cards, links)

    const prompt = [
      ctx.brief,
      `Features (title: priority):\n${cards.filter((c) => c.type === 'feature').map((f) => `- ${f.title}: ${CardData.feature.safeParse(f.data).data?.priority ?? 'undecided'}`).join('\n')}`,
      `Requirements:\n${cardJson(requirements)}`,
      `Technology choices:\n${cardJson(cards.filter((c) => c.type === 'tech_choice'))}`,
      `Design cards already there (keep them, don't repeat them):\n${cardJson(kept.filter((c) => BUILT.has(c.type)))}`,
    ].join('\n\n')
    const design = async (extra: string) => {
      const out = await callAgent(solutionDesigner, { role: 'generator', prompt: prompt + extra, schema: DesignOutput, projectId: ctx.projectId, stage: STAGE })
      return { out, ...draftDesign(out, kept) }
    }

    let best = await design('')
    if (!best.drafts.length) throw new Error('The designer returned no design.')
    const checked = (d: Awaited<ReturnType<typeof design>>) => (switches().skipRuleChecks ? [] : checkDraft(existing, d))
    let findings = checked(best)
    const notes: string[] = []
    const repaired = findings.length > 0
    if (repaired) {
      await writer?.custom({ type: 'data-progress', data: { message: `Fixing ${findings.length} problems in the design` } })
      try {
        const next = await design(
          `\n\nYour last design:\n${JSON.stringify(best.out)}\n\nIt has these problems. Return the whole design again with them fixed, keeping the same refs:\n${findings.map((f) => `- ${f.description}`).join('\n')}`,
        )
        const left = checked(next)
        // A repair that makes things worse is not taken.
        if (next.drafts.length && left.length <= findings.length) [best, findings] = [next, left]
      } catch (error) {
        notes.push(`The repair round failed: ${message(error)}`)
      }
    }

    await data.removeCards(ctx.versionId, [...old])
    await data.addCards(
      ctx.versionId,
      STAGE,
      best.drafts.map((d) => ({ ...d, status: 'PROPOSED' as const })),
      best.links,
      provenance('generator', 'solution-designer'),
    )
    return { ctx, repaired, notes }
  },
})

/** What the repair round left becomes issues, and questions where there is something to choose. */
const check = createStep({
  id: 'check-design',
  inputSchema: Designed,
  outputSchema: Checked,
  execute: async ({ inputData }) => {
    const { ctx } = inputData
    const { cards, links } = await refreshStructureIssues(ctx.versionId)
    const byId = new Map(cards.map((c) => [c.id, c]))
    const findings = switches().skipRuleChecks ? [] : checkDesign({ cards, links })
    for (const f of findings) {
      if (f.kind === 'conflict' && DESIGN_TYPES.includes(byId.get(f.cardId)!.type)) await stageData().flagCard(ctx.versionId, f.cardId, 'CONFLICT')
    }

    const questions = findings.flatMap((f) => {
      const q = violationQuestion(f, byId.get(f.cardId)!)
      return q ? [{ ...q, id: violationId(f), cardId: f.cardId, affectedCardIds: [], uncertainty: f.impact === 3 ? 0.9 : 0.6 }] : []
    })
    const { asked, assumed } = prioritizeQuestions(questions, (id) => byId.get(id)?.type, budget())
    return { ...inputData, asked, assumed }
  },
})

const applyFixes = createStep({
  id: 'apply-fixes',
  inputSchema: BatchDecisionResult,
  outputSchema: S6Output,
  execute: async ({ inputData, getStepResult }) => {
    const { ctx, repaired, notes, asked, assumed } = getStepResult(check)
    const data = stageData()
    const questions = new Map([...asked, ...assumed].map((q) => [q.request.decisionId, q]))
    for (const { decisionId, answer, decidedBy } of inputData.answers) {
      const q = questions.get(decisionId)
      if (!q) continue
      const byUser = decidedBy === 'user'
      const card = (await data.listCards(ctx.versionId)).find((c) => c.id === q.cardId)
      if (!card) continue
      const action = fixFor(q.actions, answer)
      if (action.type === 'remove') {
        if (card.status !== 'CONFIRMED') await data.removeCards(ctx.versionId, [card.id])
      } else if (action.type === 'lower') {
        const requirement = requirementData(card)
        if (requirement) await data.reviseCard(ctx.versionId, card.id, { data: { ...requirement, priority: 'should' } }, byUser)
      } else if (action.type === 'set') {
        await data.reviseCard(ctx.versionId, card.id, { data: { ...(card.data as object), [action.field]: action.value } }, byUser)
      } else if (answer.kind !== 'select' && byUser) {
        // The user's own words stay on the card; the problem stays open.
        await data.reviseCard(ctx.versionId, card.id, { body: `${card.body}\nNote: ${answer.text}`.trim() }, byUser)
      }
    }

    const { cards, findings } = await refreshStructureIssues(ctx.versionId)
    const count = (type: Card['type']) => cards.filter((c) => c.type === type).length
    return {
      techChoices: count('tech_choice'),
      components: count('component'),
      entities: count('entity'),
      endpoints: count('endpoint'),
      screens: count('screen'),
      repaired,
      violations: findings.length,
      notes,
    }
  },
})

function batch(
  ctx: z.infer<typeof Ctx>,
  id: string,
  title: string,
  context: string,
  asked: { request: DecisionRequest }[],
  assumed: { request: DecisionRequest }[],
): BatchDecisionStepInput {
  return {
    projectId: ctx.projectId,
    versionId: ctx.versionId,
    mode: ctx.mode,
    userProfile: ctx.userProfile,
    request: {
      decisionId: id,
      stage: STAGE,
      title,
      context,
      items: asked.map((q) => q.request),
      assumed: assumed.map((q) => ({ request: q.request, answer: autoAnswer(q.request) })),
    },
  }
}

/**
 * S6 Technical design: tech advisor (reasons checked) -> the user picks the important technologies
 * -> solution designer -> checks in code with one repair round -> what is left becomes issues and
 * one batch of questions.
 */
export const s6Design = createWorkflow({ id: 's6-design', inputSchema: StageInput, outputSchema: S6Output })
  .then(loadContext)
  .then(adviseTech)
  .map(async ({ inputData }) => batch(inputData, 's6-tech', 'Which technology should it use?', 'The design is written for what you choose here.', inputData.asked, inputData.assumed))
  .then(batchDecisionStep('choose-technology'))
  .then(applyTech)
  .then(designSolution)
  .then(check)
  .map(async ({ inputData }) => batch(inputData.ctx, 's6-design', 'Problems left in the design', 'The design checks found these and could not fix them.', inputData.asked, inputData.assumed))
  .then(batchDecisionStep('resolve-design'))
  .then(applyFixes)
  .commit()
