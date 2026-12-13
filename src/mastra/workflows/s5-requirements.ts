import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { autoAnswer } from '@/domain/decisions'
import { prioritizeQuestions } from '@/domain/question-priority'
import {
  checkRequirements,
  featurePriority,
  requirementData,
  type RequirementFinding,
  type TextField,
  type VagueFinding,
} from '@/domain/requirement-checks'
import {
  CheckerOutput,
  KEEP_TITLE,
  MAX_QUALITY,
  QualityOutput,
  RequirementsOutput,
  answerOptions,
  measurableRewrites,
  questionId,
  requirementRequest,
  rewriteField,
  story,
  usableRequirements,
} from '@/domain/requirements'
import { BatchDecisionResult, Card, DecisionMode, DecisionRequest, type BatchDecisionStepInput } from '@/domain/schemas'
import { requirementChecker } from '../agents/requirement-checker'
import { requirementWriter } from '../agents/requirement-writer'
import { batchDecisionStep } from './shared/batch-decision-step'
import { callAgent, provenance } from './shared/call-agent'
import { stageData, type NewIssueInput } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's5'
const SPEC_TYPES = new Set(['requirement', 'quality_requirement'])
const ISSUE_KINDS = ['missing', 'ambiguous', 'conflict', 'vague', 'over_scoped']

const Ctx = z.object({
  projectId: z.string(),
  versionId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  idea: z.string(),
  brief: z.string(),
  /** Features in scope; `kept` are the requirements of each that the user confirmed. */
  features: z.array(z.object({ id: z.string(), title: z.string(), body: z.string(), priority: z.string(), kept: z.array(z.string()) })),
  cards: z.array(Card),
})

const FeatureInput = z.object({ projectId: z.string(), brief: z.string(), feature: Ctx.shape.features.element })
const Written = z.object({ featureId: z.string(), requirements: RequirementsOutput.shape.requirements, failed: z.string().optional() })

const Question = z.object({
  cardId: z.string(),
  kind: z.enum(['vague', 'over_scoped', 'checker']),
  /** For a vague sentence, where it is. */
  field: z.string().optional(),
  featureId: z.string().optional(),
  uncertainty: z.number(),
  issueId: z.string(),
  request: DecisionRequest,
  /** The new text each option stands for; empty keeps what is there. */
  resolutions: z.record(z.string(), z.string()),
})
type Question = z.infer<typeof Question>

const Saved = z.object({ ctx: Ctx, notes: z.array(z.string()) })
const Checked = Saved.extend({ questions: z.array(Question), issues: z.record(z.string(), z.number()) })
const Prioritized = Saved.extend({ asked: z.array(Question), assumed: z.array(Question), issues: z.record(z.string(), z.number()) })

export const S5Output = z.object({
  requirements: z.number(),
  qualityRequirements: z.number(),
  /** Must-have features that still have no requirement. */
  mustWithout: z.number(),
  /** Findings of the checks, by kind. */
  issues: z.record(z.string(), z.number()),
  asked: z.number(),
  assumed: z.number(),
  notes: z.array(z.string()),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const cardJson = (cards: Card[]) => JSON.stringify(cards.map(({ id, type, title, body, status, data }) => ({ id, type, title, body, status, data })), null, 2)

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const data = stageData()
    const project = await data.loadContext(inputData.projectId)
    const versionId = inputData.versionId ?? project.workingVersionId
    const cards = await data.listCards(versionId)
    const links = await data.listLinks(versionId)
    const byId = new Map(cards.map((c) => [c.id, c]))
    const features = cards
      .filter((c) => c.type === 'feature' && c.status !== 'MISSING' && featurePriority(c) !== 'not_now')
      .map((f) => ({
        id: f.id,
        title: f.title,
        body: f.body,
        priority: featurePriority(f),
        // Requirements the user confirmed stay, so the writer must not repeat them.
        kept: links.flatMap((l) => {
          const from = byId.get(l.fromCardId)
          return l.toCardId === f.id && l.relation === 'refines' && from?.type === 'requirement' && from.status === 'CONFIRMED' ? [`${from.title}: ${from.body}`] : []
        }),
      }))
    if (!features.length) throw new Error('No feature is in scope, so there is nothing to write requirements for. Run step 4 first.')
    await writer?.custom({ type: 'data-progress', data: { message: `Writing requirements for ${features.length} features` } })

    const context = cards.filter((c) => ['problem', 'target_user', 'goal', 'metric', 'constraint', 'differentiator'].includes(c.type) && c.status !== 'MISSING')
    const brief = [
      `The user's idea:\n${project.ideaText}`,
      project.rephrasing ? `The agreed plain-language reading:\n${project.rephrasing.plainLanguage}` : '',
      `Cards (id, type, title: text):\n${context.map((c) => `- ${c.id} (${c.type}) ${c.title}: ${c.body}`).join('\n') || '(none)'}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    return { projectId: inputData.projectId, versionId, mode: inputData.mode, userProfile: inputData.userProfile, idea: project.ideaText, brief, features, cards }
  },
})

const writeFeature = createStep({
  id: 'write-requirements',
  inputSchema: FeatureInput,
  outputSchema: Written,
  execute: async ({ inputData, writer }) => {
    const { feature, brief, projectId } = inputData
    await writer?.custom({ type: 'data-progress', data: { message: `Requirements for "${feature.title}"` } })
    const prompt = [
      brief,
      'Write the requirements for one feature.',
      `Feature: ${feature.title}\nPriority: ${feature.priority}\n${feature.body}`,
      feature.kept.length ? `Already there (don't repeat them):\n${feature.kept.map((k) => `- ${k}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    try {
      // A second try when the first gives nothing usable: every must-have feature needs a requirement.
      for (const again of ['', '\n\nGive at least one requirement with a complete acceptance criterion.']) {
        const out = await callAgent(requirementWriter, { role: 'generator', prompt: prompt + again, schema: RequirementsOutput, projectId, stage: STAGE })
        const requirements = usableRequirements(out)
        if (requirements.length || feature.kept.length) return { featureId: feature.id, requirements }
      }
      return { featureId: feature.id, requirements: [], failed: 'no requirement with an acceptance criterion was written' }
    } catch (error) {
      return { featureId: feature.id, requirements: [], failed: message(error) }
    }
  },
})

const save = createStep({
  id: 'save-requirements',
  inputSchema: z.object({ written: z.array(Written) }),
  outputSchema: Saved,
  execute: async ({ inputData, getStepResult, writer }) => {
    const ctx = getStepResult(loadContext)
    const { written } = inputData
    const failures = written.filter((w) => w.failed)
    // A run that wrote nothing must not wipe what an earlier run made.
    if (failures.length === written.length) throw new Error(`No requirement could be written. ${failures[0].failed}`)

    await writer?.custom({ type: 'data-progress', data: { message: 'Writing the quality requirements' } })
    const notes = failures.map((f) => `${ctx.features.find((x) => x.id === f.featureId)?.title}: ${f.failed}`)
    let quality: QualityOutput['qualityRequirements'] = []
    try {
      const out = await callAgent(requirementWriter, {
        role: 'generator',
        prompt: `${ctx.brief}\n\nWrite the quality requirements for the whole app.\n\nFeatures in scope (id, title: text):\n${ctx.features.map((f) => `- ${f.id} ${f.title}: ${f.body}`).join('\n')}`,
        schema: QualityOutput,
        projectId: ctx.projectId,
        stage: STAGE,
      })
      quality = out.qualityRequirements.filter((q) => q.title.trim()).slice(0, MAX_QUALITY)
    } catch (error) {
      notes.push(`Quality requirements: ${message(error)}`)
    }

    const data = stageData()
    const old = ctx.cards.filter((c) => SPEC_TYPES.has(c.type) && c.status !== 'CONFIRMED')
    // Without new quality requirements the old ones stay.
    await data.removeCards(ctx.versionId, old.filter((c) => c.type === 'requirement' || quality.length).map((c) => c.id))

    const drafts: Parameters<typeof data.addCards>[2] = []
    const links: { from: string; to: string; relation: string }[] = []
    for (const feature of ctx.features) {
      const requirements = written.find((w) => w.featureId === feature.id)?.requirements ?? []
      for (const r of requirements) {
        const ref = `fr${drafts.length}`
        const { title, story: s, priority, acceptanceCriteria, edgeCases } = r
        drafts.push({ ref, type: 'requirement', title: title.trim(), body: story(s), status: 'PROPOSED', data: { story: s, priority, acceptanceCriteria, edgeCases } })
        links.push({ from: ref, to: feature.id, relation: 'refines' })
      }
      if (!requirements.length && !feature.kept.length && feature.priority === 'must') {
        const ref = `fr${drafts.length}`
        drafts.push({ ref, type: 'requirement', title: `No requirement yet: ${feature.title}`, body: '', status: 'MISSING' })
        links.push({ from: ref, to: feature.id, relation: 'refines' })
      }
    }
    const refinable = new Set(ctx.cards.filter((c) => c.type === 'feature' || c.type === 'goal').map((c) => c.id))
    for (const q of quality) {
      const ref = `nfr${drafts.length}`
      const { title, body, category, target, howVerified, refinesCardId } = q
      drafts.push({ ref, type: 'quality_requirement', title: title.trim(), body: body.trim(), status: 'PROPOSED', data: { category, target, howVerified } })
      if (refinable.has(refinesCardId)) links.push({ from: ref, to: refinesCardId, relation: 'refines' })
    }
    await data.addCards(ctx.versionId, STAGE, drafts, links, provenance('generator', 'requirement-writer'))
    await writer?.custom({ type: 'data-progress', data: { message: `Wrote ${drafts.length} requirements` } })
    return { ctx: { ...ctx, cards: await data.listCards(ctx.versionId) }, notes }
  },
})

function describeFinding(f: RequirementFinding, cards: Map<string, Card>): string {
  if (f.kind === 'missing') return f.description
  const card = cards.get(f.cardId)!
  if (f.kind === 'vague') return `${card.key} "${card.title}": "${f.words[0]}" can't be checked in "${f.text}"`
  return `${card.key} "${card.title}" is a must, but its feature ${cards.get(f.featureId)?.key} is ${f.featurePriority.replace('_', ' ')}.`
}

const STATUS_FOR = { vague: 'AMBIGUOUS', ambiguous: 'AMBIGUOUS', conflict: 'CONFLICT', over_scoped: 'CONFLICT' } as const

/** The checks in code, then the checker's contradictions and its rewrites of the vague sentences. */
const check = createStep({
  id: 'check-requirements',
  inputSchema: Saved,
  outputSchema: Checked,
  execute: async ({ inputData, writer }) => {
    const { ctx, notes } = inputData
    const data = stageData()
    const links = await data.listLinks(ctx.versionId)
    const { cards } = ctx
    const byId = new Map(cards.map((c) => [c.id, c]))
    const specs = cards.filter((c) => SPEC_TYPES.has(c.type) && c.status !== 'MISSING')
    await writer?.custom({ type: 'data-progress', data: { message: 'Checking the requirements' } })

    const findings = checkRequirements({ cards, links, idea: ctx.idea })
    const vague = findings.filter((f): f is VagueFinding => f.kind === 'vague').map((finding, i) => ({ id: `v${i + 1}`, finding }))

    let out: CheckerOutput = { issues: [], rewrites: [] }
    if (specs.length) {
      const shown = cards.filter((c) => (SPEC_TYPES.has(c.type) || c.type === 'feature' || c.type === 'constraint') && c.status !== 'MISSING')
      const shownFindings = vague.map(({ id, finding: { cardId, text, words } }) => ({ id, cardId, text, words }))
      out = await callAgent(requirementChecker, {
        role: 'generator',
        prompt: `${ctx.brief}\n\nCards:\n${cardJson(shown)}\n\nVague findings:\n${JSON.stringify(shownFindings, null, 2)}`,
        schema: CheckerOutput,
        projectId: ctx.projectId,
        stage: STAGE,
      })
    }

    await data.dropIssues(ctx.versionId, ISSUE_KINDS, [null, ...cards.filter((c) => SPEC_TYPES.has(c.type) || c.type === 'feature').map((c) => c.id)])

    /** Every finding becomes an issue; some also get a question. */
    const entries: { issue: NewIssueInput; question?: Omit<Question, 'issueId'> }[] = []

    for (const finding of findings) {
      const issue: NewIssueInput = { cardId: finding.cardId, kind: finding.kind, description: describeFinding(finding, byId), impact: finding.kind === 'missing' ? 3 : 2 }
      const entry: (typeof entries)[number] = { issue }
      entries.push(entry)

      if (finding.kind === 'vague') {
        const card = byId.get(finding.cardId)!
        const id = vague.find((v) => v.finding === finding)!.id
        const offered = measurableRewrites(out.rewrites.find((r) => r.findingId === id)?.options ?? [])
        if (!offered.length) continue
        if (offered.length === 1) {
          offered.push({ title: KEEP_TITLE, explanation: 'Leaves the sentence as it is, with no way to check it.', example: '', resolution: finding.text, recommended: false })
        }
        const options = answerOptions(offered).map((o) => (o.title === KEEP_TITLE ? { ...o, resolution: '' } : o))
        entry.question = {
          cardId: card.id,
          kind: 'vague',
          field: finding.field,
          uncertainty: 0.9,
          request: requirementRequest(card.id, `"${card.title}": what should "${finding.words[0]}" mean?`, `${card.key}: "${finding.text}" can't be checked as written.`, options),
          resolutions: Object.fromEntries(options.map((o) => [o.id, o.resolution])),
        }
      } else if (finding.kind === 'over_scoped') {
        const card = byId.get(finding.cardId)!
        const feature = byId.get(finding.featureId)!
        const lower = finding.featurePriority === 'should' ? 'should' : 'could'
        entry.question = {
          cardId: card.id,
          kind: 'over_scoped',
          featureId: feature.id,
          uncertainty: 0.8,
          request: requirementRequest(card.id, `Is "${card.title}" really a must?`, `It is a must, but its feature "${feature.title}" is ${finding.featurePriority.replace('_', ' ')}.`, [
            { id: 'A', title: `Lower the requirement to ${lower}`, explanation: 'Keeps the scope you agreed.', example: '', recommended: true },
            { id: 'B', title: 'Make the feature a must', explanation: 'Grows the first version.', example: '', recommended: false },
          ]),
          resolutions: { A: lower, B: 'must' },
        }
      }
    }

    for (const found of out.issues) {
      const card = byId.get(found.cardId)
      const options = answerOptions(found.options)
      if (!card || !SPEC_TYPES.has(card.type) || options.length < 2 || !found.question.trim()) continue
      entries.push({
        issue: { cardId: card.id, kind: found.kind, description: `${card.key} "${card.title}": ${found.question.trim()}`, impact: 2 },
        question: {
          cardId: card.id,
          kind: 'checker',
          uncertainty: Math.min(1, Math.max(0, found.uncertainty)),
          request: requirementRequest(card.id, found.question.trim(), `${found.whyItMatters.trim()}\n\nAbout ${card.key}: ${card.body}`, options),
          resolutions: Object.fromEntries(options.map((o) => [o.id, o.resolution])),
        },
      })
    }

    const issueIds = await data.saveIssues(ctx.versionId, entries.map((e) => e.issue))

    // Show the problem on the card. A CONFIRMED card keeps its status; the issue is the warning.
    const counts: Record<string, number> = {}
    for (const { issue } of entries) {
      counts[issue.kind] = (counts[issue.kind] ?? 0) + 1
      const card = byId.get(issue.cardId ?? '')
      if (card && SPEC_TYPES.has(card.type) && issue.kind in STATUS_FOR) await data.flagCard(ctx.versionId, card.id, STATUS_FOR[issue.kind as keyof typeof STATUS_FOR])
    }

    return { ctx, notes, issues: counts, questions: entries.flatMap((e, i) => (e.question ? [{ ...e.question, issueId: issueIds[i] }] : [])) }
  },
})

const prioritize = createStep({
  id: 'prioritize-questions',
  inputSchema: Checked,
  outputSchema: Prioritized,
  execute: async ({ inputData }) => {
    const { ctx, notes, issues, questions } = inputData
    const types = new Map(ctx.cards.map((c) => [c.id, c.type]))
    // One question per card: the strongest. The card's other findings stay open as issues.
    const { asked, assumed } = prioritizeQuestions(
      questions.map((q) => ({ ...q, id: questionId(q.cardId), affectedCardIds: [] })),
      (id) => types.get(id),
    )
    return { ctx, notes, issues, asked, assumed }
  },
})

const applyAnswers = createStep({
  id: 'apply-answers',
  inputSchema: BatchDecisionResult,
  outputSchema: S5Output,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { ctx, notes, issues, asked, assumed } = getStepResult(prioritize)
    const data = stageData()
    const questions = new Map([...asked, ...assumed].map((q) => [q.request.decisionId, q]))
    await writer?.custom({ type: 'data-progress', data: { message: 'Applying your answers' } })

    for (const { decisionId, answer, decidedBy } of inputData.answers) {
      const q = questions.get(decisionId)
      if (!q) continue
      const byUser = decidedBy === 'user'
      const card = (await data.listCards(ctx.versionId)).find((c) => c.id === q.cardId)
      if (!card) continue
      const chosen = answer.kind === 'select' ? (q.resolutions[answer.optionId] ?? '') : answer.text

      let change: ReturnType<typeof rewriteField> = {}
      if (q.kind === 'over_scoped') {
        const requirement = requirementData(card)
        if (answer.kind !== 'select') change = { body: `${card.body}\nNote: ${answer.text}` }
        else if (chosen === 'must') await data.setPriority(ctx.versionId, q.featureId!, 'must', `${card.key} needs it.`, byUser)
        else if (requirement) change = { data: { ...requirement, priority: chosen } }
      } else if (chosen) {
        change = q.kind === 'vague' ? rewriteField(card, q.field as TextField, chosen) : { body: chosen }
      } else if (!byUser) {
        continue // "keep it as written", assumed: the issue stays open
      }
      if (await data.reviseCard(ctx.versionId, card.id, change, byUser)) await data.resolveIssues(ctx.versionId, [q.issueId])
    }

    const cards = await data.listCards(ctx.versionId)
    const links = await data.listLinks(ctx.versionId)
    const written = new Set(cards.filter((c) => c.type === 'requirement' && c.status !== 'MISSING').map((c) => c.id))
    const covered = new Set(links.filter((l) => l.relation === 'refines' && written.has(l.fromCardId)).map((l) => l.toCardId))
    return {
      requirements: written.size,
      qualityRequirements: cards.filter((c) => c.type === 'quality_requirement').length,
      mustWithout: ctx.features.filter((f) => f.priority === 'must' && !covered.has(f.id)).length,
      issues,
      asked: asked.length,
      assumed: assumed.length,
      notes,
    }
  },
})

/**
 * S5 Requirements: one writer call per feature in scope and one for quality requirements -> checks
 * in code (vague, missing, over-scoped) -> requirement checker (contradictions, rewrites) -> one
 * batch of prioritised questions -> answers applied.
 */
export const s5Requirements = createWorkflow({ id: 's5-requirements', inputSchema: StageInput, outputSchema: S5Output })
  .then(loadContext)
  .map(async ({ inputData }) => inputData.features.map((feature) => ({ projectId: inputData.projectId, brief: inputData.brief, feature })))
  .foreach(writeFeature, { concurrency: 3 })
  .map(async ({ inputData }) => ({ written: inputData }))
  .then(save)
  .then(check)
  .then(prioritize)
  .map(async ({ inputData }): Promise<BatchDecisionStepInput> => {
    const { ctx, asked, assumed } = inputData
    return {
      projectId: ctx.projectId,
      versionId: ctx.versionId,
      mode: ctx.mode,
      userProfile: ctx.userProfile,
      request: {
        decisionId: 's5-clarify',
        stage: STAGE,
        title: 'Requirements that need your call',
        context: 'These could not be checked or agreed as written.',
        items: asked.map((q) => q.request),
        assumed: assumed.map((q) => ({ request: q.request, answer: autoAnswer(q.request) })),
      },
    }
  })
  .then(batchDecisionStep('clarify-requirements'))
  .then(applyAnswers)
  .commit()
