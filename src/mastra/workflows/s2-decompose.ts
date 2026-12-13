import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { switches } from '@/config/variant'
import { autoAnswer } from '@/domain/decisions'
import {
  AmbiguityOutput,
  CheckerIssueKind,
  DecomposerOutput,
  MAX_OPTIONS,
  STATUS_FOR_ISSUE,
  ensureCoreTypes,
  normalizeDrafts,
} from '@/domain/decompose'
import { NO_BUDGET, prioritizeQuestions, type QuestionCandidate } from '@/domain/question-priority'
import { RephrasingRecord } from '@/domain/rephrase'
import { missingResourceDrafts } from '@/domain/resources'
import {
  BatchDecisionResult,
  BatchDecisionStepInput,
  Card,
  DecisionMode,
  Resources,
  type DecisionRequest,
} from '@/domain/schemas'
import { ambiguityChecker } from '../agents/ambiguity-checker'
import { decomposer } from '../agents/decomposer'
import { batchDecisionStep } from './shared/batch-decision-step'
import { callAgent, provenance } from './shared/call-agent'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

/** A3 asks everything instead of spending a budget. */
const budget = () => (switches().askEverything ? NO_BUDGET : undefined)

const STAGE = 's2'

const Ctx = z.object({
  projectId: z.string(),
  versionId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  idea: z.string(),
  rephrasing: RephrasingRecord.optional(),
  resources: Resources.nullable(),
})

const WithCards = Ctx.extend({ cards: z.array(Card) })

const Option = z.object({
  id: z.string(),
  title: z.string(),
  explanation: z.string(),
  example: z.string(),
  resolution: z.string(),
  recommended: z.boolean(),
})
const Question = z.object({
  /** Also the decision id. */
  id: z.string(),
  kind: CheckerIssueKind,
  cardId: z.string(),
  affectedCardIds: z.array(z.string()),
  uncertainty: z.number(),
  question: z.string(),
  whyItMatters: z.string(),
  options: z.array(Option),
})
type Question = z.infer<typeof Question>
const Scored = Question.extend({ impact: z.number(), score: z.number(), issueId: z.string() })
type Scored = z.infer<typeof Scored>

const WithCandidates = WithCards.extend({ candidates: z.array(Question) })
const Prioritized = WithCards.extend({ asked: z.array(Scored), assumed: z.array(Scored), merged: z.number() })

export const S2Output = z.object({
  cardCount: z.number(),
  byStatus: z.record(z.string(), z.number()),
  /** Questions the user had to answer, questions the system assumed, and ones merged into another about the same card. */
  asked: z.number(),
  assumed: z.number(),
  merged: z.number(),
  /** Cards that the user's answers confirmed. */
  confirmed: z.number(),
})

function context(c: z.infer<typeof Ctx>): string {
  const parts = [`The user's idea:\n${c.idea}`]
  if (c.rephrasing) {
    const r = c.rephrasing
    parts.push(
      `The agreed plain-language reading (${r.confirmed ? 'confirmed by the user' : 'NOT confirmed by the user'}):\n${r.plainLanguage}`,
      `Glossary:\n${r.glossary.map((g) => `- ${g.term}: ${g.definition}`).join('\n') || '(none)'}`,
      `Assumptions made so far:\n${r.assumptions.map((a) => `- ${a}`).join('\n') || '(none)'}`,
    )
  }
  return parts.join('\n\n')
}

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const project = await stageData().loadContext(inputData.projectId)
    await writer?.custom({ type: 'data-progress', data: { message: 'Reading your idea and its rephrasing' } })
    return {
      projectId: inputData.projectId,
      versionId: inputData.versionId ?? project.workingVersionId,
      mode: inputData.mode,
      userProfile: inputData.userProfile,
      idea: project.ideaText,
      rephrasing: project.rephrasing ?? undefined,
      resources: project.resources,
    }
  },
})

const decompose = createStep({
  id: 'decompose',
  inputSchema: Ctx,
  outputSchema: WithCards,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Breaking the idea into cards' } })
    // What the user already confirmed (their resources among it) stays; the rest is replaced by this run.
    const existing = (await stageData().listCards(inputData.versionId)).filter((c) => c.status === 'CONFIRMED')
    const out = await callAgent(decomposer, {
      role: 'generator',
      prompt: existing.length
        ? `${context(inputData)}\n\nCards already there (don't repeat them):\n${existing.map((c) => `- (${c.type}) ${c.title}: ${c.body}`).join('\n')}`
        : context(inputData),
      schema: DecomposerOutput,
      projectId: inputData.projectId,
      stage: STAGE,
    })
    // Every core type must exist; a type nothing covers becomes a MISSING placeholder, and so does
    // every resource the user left empty.
    const withResources = [...out.cards, ...missingResourceDrafts(inputData.resources, out.cards, existing)]
    const { cards: drafts, links } = normalizeDrafts({
      cards: ensureCoreTypes(withResources, existing.map((c) => c.type)),
      links: out.links,
    })
    const saved = await stageData().replaceStageCards(inputData.versionId, STAGE, drafts, links, provenance('generator', 'decomposer'))
    await writer?.custom({ type: 'data-progress', data: { message: `Created ${saved.cards.length} cards` } })
    // The checks that follow look at every card of the version, not only the new ones.
    return { ...inputData, cards: await stageData().listCards(inputData.versionId) }
  },
})

/** Keeps only questions the user can actually be asked: a real card, 2 to 4 usable options. */
function toQuestions(out: AmbiguityOutput, cards: z.infer<typeof Card>[]): Question[] {
  const ids = new Set(cards.map((c) => c.id))
  // A question about a CONFIRMED card is dropped: the user has already decided.
  const open = new Set(cards.filter((c) => c.status !== 'CONFIRMED').map((c) => c.id))
  const questions: Question[] = []
  for (const issue of out.issues) {
    if (!open.has(issue.cardId) || !issue.question.trim()) continue
    const usable = issue.options.filter((o) => o.title.trim()).slice(0, MAX_OPTIONS)
    if (usable.length < 2) continue
    const recommended = usable.findIndex((o) => o.recommended)
    questions.push({
      id: `s2-q-${questions.length + 1}`,
      kind: issue.kind,
      cardId: issue.cardId,
      affectedCardIds: issue.affectedCardIds.filter((id) => ids.has(id)),
      uncertainty: Math.min(1, Math.max(0, issue.uncertainty)),
      question: issue.question.trim(),
      whyItMatters: issue.whyItMatters.trim(),
      options: usable.map((o, i) => ({
        id: String.fromCharCode(65 + i), // A, B, C, D
        title: o.title,
        explanation: o.explanation,
        example: o.example,
        resolution: o.resolution,
        recommended: i === recommended, // at most one
      })),
    })
  }
  return questions
}

const checkAmbiguity = createStep({
  id: 'check-ambiguity',
  inputSchema: WithCards,
  outputSchema: WithCandidates,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Looking for ambiguous or missing parts' } })
    const out = await callAgent(ambiguityChecker, {
      role: 'generator',
      prompt: `${context(inputData)}\n\nCards:\n${JSON.stringify(
        inputData.cards.map(({ id, type, title, body, status }) => ({ id, type, title, body, status })),
        null,
        2,
      )}`,
      schema: AmbiguityOutput,
      projectId: inputData.projectId,
      stage: STAGE,
    })
    const candidates = toQuestions(out, inputData.cards)

    // Show the problem on the board right away. A card the decomposer already marked MISSING stays MISSING.
    const byId = new Map(inputData.cards.map((c) => [c.id, c]))
    for (const q of candidates) {
      if (byId.get(q.cardId)?.status === 'PROPOSED') await stageData().flagCard(inputData.versionId, q.cardId, STATUS_FOR_ISSUE[q.kind])
    }
    return { ...inputData, candidates }
  },
})

function impactLevel(impact: number): number {
  return impact >= 6 ? 3 : impact >= 3 ? 2 : 1
}

const prioritize = createStep({
  id: 'prioritize-questions',
  inputSchema: WithCandidates,
  outputSchema: Prioritized,
  execute: async ({ inputData, writer }) => {
    const types = new Map(inputData.cards.map((c) => [c.id, c.type]))
    const candidates: (Question & QuestionCandidate)[] = inputData.candidates
    const { asked, assumed, merged } = prioritizeQuestions(candidates, (id) => types.get(id), budget())

    const all = [...asked, ...assumed]
    const cardTitle = new Map(inputData.cards.map((c) => [c.id, c.title]))
    const issueIds = await stageData().saveIssues(
      inputData.versionId,
      all.map((q) => ({ cardId: q.cardId, kind: q.kind, description: `${cardTitle.get(q.cardId) ?? 'Card'}: ${q.question}`, impact: impactLevel(q.impact) })),
    )
    const withIssue = (q: (typeof all)[number], i: number): Scored => ({ ...q, issueId: issueIds[i] })
    await writer?.custom({
      type: 'data-progress',
      data: { message: `Asking ${asked.length} of ${all.length} questions; assuming the rest` },
    })
    return {
      ...inputData,
      asked: asked.map((q, i) => withIssue(q, i)),
      assumed: assumed.map((q, i) => withIssue(q, asked.length + i)),
      merged,
    }
  },
})

function toRequest(q: Scored, cardTitle: string): DecisionRequest {
  return {
    decisionId: q.id,
    stage: STAGE,
    question: q.question,
    context: `${q.whyItMatters}\n\nAbout the card "${cardTitle}".`,
    options: q.options.map((o) => ({
      id: o.id,
      title: o.title,
      explanation: o.explanation,
      example: o.example,
      recommended: o.recommended,
      prefill: o.resolution || undefined,
    })),
    allowEdit: true,
    allowOther: true,
  }
}

const applyAnswers = createStep({
  id: 'apply-answers',
  inputSchema: BatchDecisionResult,
  outputSchema: S2Output,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { versionId, asked, assumed, merged, cards } = getStepResult(prioritize)
    const questions = new Map([...asked, ...assumed].map((q) => [q.id, q]))
    const cardById = new Map(cards.map((c) => [c.id, c]))
    await writer?.custom({ type: 'data-progress', data: { message: 'Applying your answers' } })

    // Assumed answers go first, so an answer the user gave always wins.
    const ordered = [...inputData.answers].sort((a, b) => Number(asked.some((q) => q.id === a.decisionId)) - Number(asked.some((q) => q.id === b.decisionId)))
    let confirmed = 0
    for (const result of ordered) {
      const q = questions.get(result.decisionId)
      if (!q) continue
      const { answer } = result
      const resolution = answer.kind === 'select' ? q.options.find((o) => o.id === answer.optionId)?.resolution : answer.text
      const body = resolution?.trim() || cardById.get(q.cardId)?.body || ''
      const byUser = result.decidedBy === 'user'
      await stageData().applyClarification(versionId, q.cardId, body, byUser)
      if (byUser) confirmed++
      await stageData().resolveIssues(versionId, [q.issueId])
    }

    const final = await stageData().listCards(versionId)
    const byStatus: Record<string, number> = {}
    for (const c of final) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1
    return { cardCount: final.length, byStatus, asked: asked.length, assumed: assumed.length, merged, confirmed }
  },
})

/**
 * S2 Decompose: idea -> cards of every core type -> ambiguity check -> a prioritised batch of
 * questions (the rest assumed) -> answers applied. Only a user's answer sets a card CONFIRMED.
 */
export const s2Decompose = createWorkflow({ id: 's2-decompose', inputSchema: StageInput, outputSchema: S2Output })
  .then(loadContext)
  .then(decompose)
  .then(checkAmbiguity)
  .then(prioritize)
  .map(async ({ inputData }): Promise<BatchDecisionStepInput> => {
    const { projectId, versionId, mode, userProfile, asked, assumed, cards } = inputData
    const title = new Map(cards.map((c) => [c.id, c.title]))
    const req = (q: Scored) => toRequest(q, title.get(q.cardId) ?? '')
    return {
      projectId,
      versionId,
      mode,
      userProfile,
      request: {
        decisionId: 's2-clarify',
        stage: STAGE,
        title: 'A few things I could not settle for you',
        context: 'These answers decide what several cards mean. Answer what matters; the assumed ones can stay as they are.',
        items: asked.map(req),
        assumed: assumed.map((q) => ({ request: req(q), answer: autoAnswer(req(q)) })),
      },
    }
  })
  .then(batchDecisionStep('clarify'))
  .then(applyAnswers)
  .commit()
