import { randomUUID } from 'node:crypto'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { modelLabel } from '@/config/models'
import { CardData, type Statement } from '@/domain/card-data'
import { autoAnswer } from '@/domain/decisions'
import { prioritizeQuestions } from '@/domain/question-priority'
import { featurePriority } from '@/domain/requirement-checks'
import { CELL_KEYS, CELL_LABELS, FIELD_NAMES, SupportOutput, isShownAsFact } from '@/domain/research'
import {
  BatchDecisionResult,
  Card,
  DecisionMode,
  DecisionRequest,
  DecisionResult,
  type BatchDecisionStepInput,
  type DecisionStepInput,
  type EvidenceVerdict,
} from '@/domain/schemas'
import {
  MAX_CANDIDATES,
  OpportunityOutput,
  ScopeOutput,
  directionRequest,
  isCandidateSupported,
  priorityOfOption,
  priorityRequest,
  tidyPriorities,
  type CheckView,
} from '@/domain/scope'
import { PageKind } from '@/domain/web-page'
import { pageBlock } from '@/research/pipeline'
import { research } from '@/research/store'
import { opportunityFinder } from '../agents/opportunity-finder'
import { scopePlanner } from '../agents/scope-planner'
import { verifier } from '../agents/verifier'
import { batchDecisionStep } from './shared/batch-decision-step'
import { callAgent, provenance } from './shared/call-agent'
import { decisionStep } from './shared/decision-step'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's4'

const Ctx = z.object({
  projectId: z.string(),
  versionId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  /** The idea and its confirmed reading, as the prompts see them. */
  brief: z.string(),
})

/** A research cell that may be shown as a fact: what a statement can rest on. */
const Cell = z.object({
  id: z.string(),
  subject: z.string(),
  label: z.string(),
  text: z.string(),
  quote: z.string(),
  passage: z.string(),
  url: z.string(),
  sourceId: z.string(),
  pageKind: PageKind,
})

const Found = Ctx.extend({ found: OpportunityOutput, cells: z.array(Cell) })

const Candidate = z.object({ cardId: z.string(), title: z.string(), body: z.string(), testableBy: z.string(), supported: z.boolean() })
const Verified = Ctx.extend({ candidates: z.array(Candidate), ownUse: OpportunityOutput.shape.ownUse, researched: z.boolean() })

const Chosen = Ctx.extend({ direction: z.string(), candidateCount: z.number(), supported: z.number() })

const Planned = z.object({ cardId: z.string(), priority: z.enum(['must', 'should', 'could', 'not_now']), reason: z.string(), uncertainty: z.number() })
const Scoped = Chosen.extend({ planned: z.array(Planned), asked: z.array(DecisionRequest), assumed: z.array(DecisionRequest) })

export const S4Output = z.object({
  /** Differentiator candidates, and how many of them the research backs. */
  candidates: z.number(),
  supported: z.number(),
  direction: z.string(),
  /** Features by priority. */
  priorities: z.record(z.string(), z.number()),
  asked: z.number(),
  assumed: z.number(),
})

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const cardLines = (cards: Card[]) => cards.map((c) => `- ${c.id} (${c.type}, ${c.status}) ${c.title}: ${c.body}`).join('\n') || '(none)'

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const project = await stageData().loadContext(inputData.projectId)
    await writer?.custom({ type: 'data-progress', data: { message: 'Reading your cards and the research' } })
    const brief = [`The user's idea:\n${project.ideaText}`, project.rephrasing ? `The agreed plain-language reading:\n${project.rephrasing.plainLanguage}` : '']
      .filter(Boolean)
      .join('\n\n')
    return {
      projectId: inputData.projectId,
      versionId: inputData.versionId ?? project.workingVersionId,
      mode: inputData.mode,
      userProfile: inputData.userProfile,
      brief,
    }
  },
})

async function factCells(versionId: string): Promise<z.infer<typeof Cell>[]> {
  const rows = await research().listRows(versionId)
  return rows.flatMap((row, i) =>
    CELL_KEYS.flatMap((key) => {
      const cell = row.cells[key]
      const source = row.sources.find((s) => s.id === cell.sourceId)
      if (!source || !isShownAsFact(cell.status)) return []
      return [
        {
          id: `r${i + 1}.${FIELD_NAMES[key]}`,
          subject: row.subjectName,
          label: CELL_LABELS[row.subjectKind][key],
          text: cell.text,
          quote: cell.quote,
          passage: cell.passage ?? cell.quote,
          url: source.url,
          sourceId: source.id,
          pageKind: source.pageKind,
        },
      ]
    }),
  )
}

const findOpportunities = createStep({
  id: 'find-opportunities',
  inputSchema: Ctx,
  outputSchema: Found,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Looking for a reason to build this' } })
    const cards = (await stageData().listCards(inputData.versionId)).filter(
      (c) => c.status !== 'MISSING' && c.type !== 'differentiator' && c.type !== 'out_of_scope',
    )
    const cells = await factCells(inputData.versionId)
    const blocks = cells.map((c) => pageBlock(c.id, c.url, `${c.subject}, ${c.label}: ${c.text}\nQuote: "${c.quote}"\nPage kind: ${c.pageKind.replace('_', ' ')}`))
    const found = await callAgent(opportunityFinder, {
      role: 'generator',
      prompt: `${inputData.brief}\n\nCards (id, type, status, title: text):\n${cardLines(cards)}\n\nResearch cells:\n${blocks.join('\n') || '(none: no research was done or nothing was verified)'}`,
      schema: OpportunityOutput,
      projectId: inputData.projectId,
      stage: STAGE,
    })
    return { ...inputData, found, cells }
  },
})

type Field = 'exists_today' | 'unmet_need'

/** Every statement goes through the evidence checker; the candidates are saved as cards. */
const verifyOpportunities = createStep({
  id: 'verify-opportunities',
  inputSchema: Found,
  outputSchema: Verified,
  execute: async ({ inputData, writer }) => {
    const { found, cells, ...ctx } = inputData
    const data = stageData()
    const cellById = new Map(cells.map((c) => [c.id, c]))
    const candidates = found.candidates.filter((c) => c.title.trim()).slice(0, MAX_CANDIDATES)

    // One check per (statement, cell). A statement naming no known cell gets none and is not a fact.
    const pending: { id: string; ref: string; field: Field; statement: string; cell: z.infer<typeof Cell> }[] = []
    const statements = (ref: string, field: Field, claims: { text: string; cells: string[] }[]): Statement[] =>
      claims
        .filter((c) => c.text.trim())
        .map((claim) => {
          const used = [...new Set(claim.cells)].flatMap((id) => cellById.get(id.trim()) ?? [])
          const checkIds = used.map((cell) => {
            const id = randomUUID()
            pending.push({ id, ref, field, statement: claim.text.trim(), cell })
            return id
          })
          return { text: claim.text.trim(), checkIds }
        })

    const drafted = candidates.map((c, i) => {
      const ref = `d${i + 1}`
      return { ref, candidate: c, existsToday: statements(ref, 'exists_today', c.existsToday), unmetNeed: statements(ref, 'unmet_need', c.unmetNeed) }
    })

    const verdicts = new Map<string, { verdict: EvidenceVerdict; rationale: string }>()
    if (pending.length) {
      await writer?.custom({ type: 'data-progress', data: { message: `Checking ${pending.length} statements against their quotes` } })
      // Short ids for the model: it has to copy them back.
      const byShortId = new Map(pending.map((p, i) => [`k${i + 1}`, p]))
      const checks = [...byShortId].map(([id, p]) => ({ id, subject: p.cell.subject, statement: p.statement, quote: p.cell.quote, passage: p.cell.passage }))
      try {
        const out = await callAgent(verifier, {
          role: 'verifier',
          prompt: `Checks:\n${JSON.stringify(checks, null, 2)}`,
          schema: SupportOutput,
          projectId: ctx.projectId,
          stage: STAGE,
        })
        for (const c of out.checks) {
          const check = byShortId.get(c.id)
          if (check) verdicts.set(check.id, { verdict: c.verdict, rationale: c.rationale })
        }
      } catch (error) {
        console.error('Support check of the opportunities failed:', error) // nothing is then supported
      }
    }

    const views = new Map<string, CheckView>(
      pending.map((p) => [p.id, { quoteFound: true, verdict: verdicts.get(p.id)?.verdict ?? 'NOT_ENOUGH_INFO', pageKind: p.cell.pageKind }]),
    )

    // Candidates of an earlier run are replaced; a direction the user confirmed stays.
    const existing = await data.listCards(ctx.versionId)
    await data.removeCards(ctx.versionId, existing.filter((c) => c.type === 'differentiator' && c.status !== 'CONFIRMED').map((c) => c.id))

    const targets = new Set(existing.filter((c) => c.type === 'problem' || c.type === 'goal').map((c) => c.id))
    const supported = drafted.map((d) => isCandidateSupported(d, views))
    const saved = await data.addCards(
      ctx.versionId,
      STAGE,
      drafted.map((d, i) => ({
        ref: d.ref,
        type: 'differentiator' as const,
        title: d.candidate.title.trim(),
        body: d.candidate.body.trim(),
        status: supported[i] ? ('PROPOSED' as const) : ('UNSUPPORTED' as const),
        data: {
          existsToday: d.existsToday,
          unmetNeed: d.unmetNeed,
          whyItMatters: d.candidate.whyItMatters,
          forWhom: d.candidate.forWhom,
          testableBy: d.candidate.testableBy,
        },
      })),
      drafted.flatMap((d) => [...new Set(d.candidate.addressesCardIds)].filter((id) => targets.has(id)).map((to) => ({ from: d.ref, to, relation: 'addresses' }))),
      provenance('generator', 'opportunity-finder'),
    )
    await data.saveChecks(
      ctx.versionId,
      pending.map((p) => ({
        id: p.id,
        cardId: saved.refToId[p.ref],
        field: p.field,
        statement: p.statement,
        sourceId: p.cell.sourceId,
        quote: p.cell.quote,
        quoteFound: true,
        verdict: views.get(p.id)!.verdict,
        rationale: verdicts.get(p.id)?.rationale ?? 'No support check was available.',
        checkerModel: verdicts.has(p.id) ? modelLabel('verifier') : 'quote-match',
      })),
    )

    return {
      ...ctx,
      candidates: drafted.map((d, i) => ({
        cardId: saved.refToId[d.ref],
        title: d.candidate.title.trim(),
        body: d.candidate.body.trim(),
        testableBy: d.candidate.testableBy,
        supported: supported[i],
      })),
      ownUse: found.ownUse,
      researched: cells.length > 0,
    }
  },
})

const NO_STATEMENTS = { existsToday: [], unmetNeed: [], whyItMatters: '', forWhom: '', testableBy: '' }

const applyDirection = createStep({
  id: 'apply-direction',
  inputSchema: DecisionResult,
  outputSchema: Chosen,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { candidates, ownUse, researched, ...ctx } = getStepResult(verifyOpportunities)
    const data = stageData()
    const { answer, decidedBy } = inputData
    const byUser = decidedBy === 'user'
    const request = directionRequest(candidates, ownUse, researched)
    const before = await data.listCards(ctx.versionId)
    const earlier = before.filter((c) => c.type === 'differentiator' && !candidates.some((x) => x.cardId === c.id))

    // Options A, B, C are the candidates, in order; what follows them claims nothing about the market.
    const index = answer.kind === 'other' ? -1 : answer.optionId.charCodeAt(0) - 65
    const candidate = candidates[index]
    let chosen = candidate?.cardId
    let title = candidate?.title ?? ''
    if (!chosen) {
      const option = request.options[index]
      const body = answer.kind === 'select' ? option.explanation : answer.text
      title = answer.kind === 'other' ? clip(answer.text.split('\n')[0], 60) : option.title
      const saved = await data.addCards(
        ctx.versionId,
        STAGE,
        [{ ref: 'direction', type: 'differentiator', title, body, status: 'PROPOSED', data: NO_STATEMENTS }],
        [],
        provenance('generator', 'opportunity-finder'),
      )
      chosen = saved.refToId.direction
    }
    await data.removeCards(ctx.versionId, candidates.map((c) => c.cardId).filter((id) => id !== chosen))

    if (!byUser && earlier.length) {
      // Only the user replaces a direction they confirmed.
      await data.removeCards(ctx.versionId, [chosen])
      title = earlier[0].title
    } else {
      if (byUser) await data.removeCards(ctx.versionId, earlier.map((c) => c.id))
      const edit = answer.kind === 'edit' ? { body: answer.text } : {}
      if (byUser || answer.kind === 'edit') await data.reviseCard(ctx.versionId, chosen, edit, byUser)
      if (candidate && !candidate.supported) {
        await data.saveIssues(ctx.versionId, [
          { cardId: chosen, kind: 'unsupported', description: `${candidate.title}: the research does not show that this need is unmet. Test it before building.`, impact: 3 },
        ])
      }
    }
    await writer?.custom({ type: 'data-progress', data: { message: `Direction: ${title}` } })
    return { ...ctx, direction: title, candidateCount: candidates.length, supported: candidates.filter((c) => c.supported).length }
  },
})

/** Out-of-scope cards by the feature they leave out. */
async function leftOut(versionId: string): Promise<Map<string, Card>> {
  const cards = new Map((await stageData().listCards(versionId)).filter((c) => c.type === 'out_of_scope').map((c) => [c.id, c]))
  const links = await stageData().listLinks(versionId)
  return new Map(links.flatMap((l) => (l.relation === 'depends_on' && cards.has(l.fromCardId) ? [[l.toCardId, cards.get(l.fromCardId)!] as const] : [])))
}

const planScope = createStep({
  id: 'plan-scope',
  inputSchema: Chosen,
  outputSchema: Scoped,
  execute: async ({ inputData, writer }) => {
    const cards = await stageData().listCards(inputData.versionId)
    const excluded = await leftOut(inputData.versionId)
    const features = cards.filter((c) => c.type === 'feature' && c.status !== 'MISSING')
    // What the user decided stays: their priority, or their confirmation that a feature is left out.
    const decided = features.filter((f) => CardData.feature.safeParse(f.data).data?.byUser || excluded.get(f.id)?.status === 'CONFIRMED')
    const toPlan = features.filter((f) => !decided.includes(f))

    let planned: z.infer<typeof Planned>[] = []
    if (toPlan.length) {
      await writer?.custom({ type: 'data-progress', data: { message: `Planning the scope of ${toPlan.length} features` } })
      const direction = cards.find((c) => c.type === 'differentiator')
      const context = cards.filter((c) => ['problem', 'target_user', 'goal', 'metric', 'constraint'].includes(c.type) && c.status !== 'MISSING')
      const out = await callAgent(scopePlanner, {
        role: 'generator',
        prompt: [
          inputData.brief,
          `Chosen direction: ${direction ? `${direction.title}: ${direction.body}` : inputData.direction}`,
          `Goals and constraints:\n${cardLines(context)}`,
          `Already decided by the user:\n${decided.map((f) => `- ${f.title}: ${featurePriority(f)}`).join('\n') || '(none)'}`,
          `Features to plan:\n${JSON.stringify(toPlan.map(({ id, title, body }) => ({ id, title, body })), null, 2)}`,
        ].join('\n\n'),
        schema: ScopeOutput,
        projectId: inputData.projectId,
        stage: STAGE,
      })
      planned = tidyPriorities(out, toPlan.map((f) => f.id))
    }

    const byId = new Map(toPlan.map((f) => [f.id, f]))
    const { asked, assumed } = prioritizeQuestions(
      planned.map((p) => ({ ...p, id: `s4-scope:${p.cardId}`, affectedCardIds: [] })),
      () => 'feature',
    )
    const request = (q: (typeof asked)[number]) => priorityRequest(q.id, byId.get(q.cardId)!, q)
    return { ...inputData, planned, asked: asked.map(request), assumed: assumed.map(request) }
  },
})

const applyScope = createStep({
  id: 'apply-scope',
  inputSchema: BatchDecisionResult,
  outputSchema: S4Output,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { versionId, planned, asked, assumed, direction, candidateCount, supported } = getStepResult(planScope)
    const data = stageData()
    const byDecision = new Map(planned.map((p) => [`s4-scope:${p.cardId}`, p]))
    const before = new Map((await data.listCards(versionId)).map((c) => [c.id, c]))
    await writer?.custom({ type: 'data-progress', data: { message: 'Setting the scope' } })

    for (const { decisionId, answer, decidedBy } of inputData.answers) {
      const p = byDecision.get(decisionId)
      if (!p) continue
      const byUser = decidedBy === 'user'
      const priority = answer.kind === 'other' ? p.priority : (priorityOfOption(answer.optionId) ?? p.priority)
      await data.setPriority(versionId, p.cardId, priority, answer.kind === 'edit' ? answer.text : p.reason, byUser)
      // The user's own words stay on the card.
      if (answer.kind === 'other') {
        await data.reviseCard(versionId, p.cardId, { body: `${before.get(p.cardId)?.body ?? ''}\nScope note: ${answer.text}`.trim() }, byUser)
      }
    }

    // One out-of-scope card for each feature left for later, none for the others.
    const features = (await data.listCards(versionId)).filter((c) => c.type === 'feature')
    const excluded = await leftOut(versionId)
    const notNow = new Set(features.filter((f) => featurePriority(f) === 'not_now').map((f) => f.id))
    const outdated = [...excluded].filter(([featureId]) => !notNow.has(featureId)).map(([, card]) => card.id)
    const linked = new Set([...excluded.values()].map((c) => c.id))
    const orphans = (await data.listCards(versionId)).filter((c) => c.type === 'out_of_scope' && c.status !== 'CONFIRMED' && !linked.has(c.id))
    await data.removeCards(versionId, [...outdated, ...orphans.map((c) => c.id)])

    const missing = features.filter((f) => notNow.has(f.id) && !excluded.has(f.id))
    if (missing.length) {
      const saved = await data.addCards(
        versionId,
        STAGE,
        missing.map((f, i) => ({
          ref: `x${i}`,
          type: 'out_of_scope' as const,
          title: `Not now: ${f.title}`,
          body: CardData.feature.safeParse(f.data).data?.reason ?? '',
          status: 'PROPOSED' as const,
        })),
        missing.map((f, i) => ({ from: `x${i}`, to: f.id, relation: 'depends_on' })),
        provenance('generator', 'scope-planner'),
      )
      for (const [i, f] of missing.entries()) {
        if (CardData.feature.safeParse(f.data).data?.byUser) await data.reviseCard(versionId, saved.refToId[`x${i}`], {}, true)
      }
    }

    const priorities: Record<string, number> = {}
    for (const f of features) priorities[featurePriority(f)] = (priorities[featurePriority(f)] ?? 0) + 1
    return { candidates: candidateCount, supported, direction, priorities, asked: asked.length, assumed: assumed.length }
  },
})

/**
 * S4 Opportunity and scope: opportunity finder -> evidence check of every statement -> the user
 * picks a direction -> scope planner -> priorities (the uncertain ones asked, the rest assumed)
 * -> out-of-scope cards.
 */
export const s4Scope = createWorkflow({ id: 's4-scope', inputSchema: StageInput, outputSchema: S4Output })
  .then(loadContext)
  .then(findOpportunities)
  .then(verifyOpportunities)
  .map(async ({ inputData }): Promise<DecisionStepInput> => {
    const { projectId, versionId, mode, userProfile, candidates, ownUse, researched } = inputData
    return { projectId, versionId, mode, userProfile, request: directionRequest(candidates, ownUse, researched) }
  })
  .then(decisionStep('choose-direction'))
  .then(applyDirection)
  .then(planScope)
  .map(async ({ inputData }): Promise<BatchDecisionStepInput> => {
    const { projectId, versionId, mode, userProfile, asked, assumed } = inputData
    return {
      projectId,
      versionId,
      mode,
      userProfile,
      request: {
        decisionId: 's4-confirm-scope',
        stage: STAGE,
        title: 'What goes into the first version?',
        context: 'These features could reasonably go either way. The others are listed as assumed; change any that is wrong.',
        items: asked,
        assumed: assumed.map((request) => ({ request, answer: autoAnswer(request) })),
      },
    }
  })
  .then(batchDecisionStep('confirm-scope'))
  .then(applyScope)
  .commit()
