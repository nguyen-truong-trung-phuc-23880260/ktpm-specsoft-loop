import { randomUUID } from 'node:crypto'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { switches } from '@/config/variant'
import type { CardCheckInput } from '@/db/repo/evidence'
import type { Statement } from '@/domain/card-data'
import { aggregateJudges, Cluster, JUDGES, JUDGE_NAMES } from '@/domain/judges'
import type { SpecPatch } from '@/domain/patch'
import { estimateOf, feasibilityInputs } from '@/domain/plan'
import { checkRequirements, describeFinding } from '@/domain/requirement-checks'
import {
  MAX_ROUNDS,
  PatcherOutput,
  RevisionPlanOutput,
  changeRequest,
  changeableCards,
  changedTypes,
  judgesToRerun,
  minorRequest,
  pointRequest,
  revisionPoints,
  toPatch,
  withoutConfirmed,
  type ChangeRequest,
  type RevisionPoint,
} from '@/domain/revision'
import {
  BatchDecisionResult,
  DecisionAnswer,
  DecisionMode,
  DecisionRequest,
  Finding,
  type BatchDecisionStepInput,
  type Card,
} from '@/domain/schemas'
import { patcher, revisionPlanner } from '../agents/revision'
import { batchDecisionStep } from './shared/batch-decision-step'
import { callAgent, provenance } from './shared/call-agent'
import { decisionLog } from './shared/decision-log'
import { checkRecord, verifyStatements, type PendingCheck } from './shared/fact-checks'
import { judgeTasks, runJudgeTask, type JudgeRun } from './shared/judging'
import { syncOutOfScope } from './shared/out-of-scope'
import { specStore, type SnapshotRef } from './shared/spec-store'
import { stageData, type LinkView } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's10'

const State = z.object({
  projectId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  /** Rounds done. */
  round: z.number(),
  /** Findings the user has decided on: they are not asked about again. */
  settled: z.array(Finding),
  /** What the user wrote instead of confirming: the next round carries it out. */
  direction: z.string().optional(),
  confirmed: z.boolean(),
  stop: z.boolean(),
  /** Changes applied so far. */
  applied: z.number(),
  finalVersion: z.number().nullable(),
  notes: z.array(z.string()),
})
type State = z.infer<typeof State>

const Point = z.object({ id: z.string(), cluster: Cluster })
const Planned = State.extend({ asked: z.array(Point), minor: z.array(Point), requests: z.array(DecisionRequest), later: z.number() })
const Applied = State.extend({
  later: z.number(),
  /** What this round changed, and the frozen copies on both sides of it. */
  changes: z.array(z.string()),
  before: z.object({ id: z.string(), number: z.number() }).nullable(),
  after: z.object({ id: z.string(), number: z.number() }).nullable(),
})
const Judged = State.extend({ request: DecisionRequest })

export const S10Output = z.object({
  confirmed: z.boolean(),
  rounds: z.number(),
  applied: z.number(),
  /** The number of the final version, when there is one. */
  finalVersion: z.number().nullable(),
  notes: z.array(z.string()),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
type Progress = (message: string) => Promise<unknown>
const progressOf =
  (writer: { custom(chunk: { type: `data-${string}`; data: unknown }): Promise<void> } | undefined): Progress =>
  async (text) =>
    writer?.custom({ type: 'data-progress', data: { message: text } })

async function working(projectId: string) {
  const { workingVersionId } = await stageData().loadContext(projectId)
  return { versionId: workingVersionId, cards: await stageData().listCards(workingVersionId), links: await stageData().listLinks(workingVersionId) }
}

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: State,
  execute: async ({ inputData }) => {
    if (!(await specStore().latestRound(inputData.projectId))) throw new Error('There are no judge reports to work from. Run step 9 first.')
    const { projectId, mode, userProfile } = inputData
    return { projectId, mode, userProfile, round: 0, settled: [], confirmed: false, stop: false, applied: 0, finalVersion: null, notes: [] }
  },
})

const cardLines = (cards: Card[]) => JSON.stringify(cards.map(({ key, type, status, title, body, data }) => ({ key, type, status, title, body, data })), null, 2)

/** The questions of one round, about the points of the newest judge reports. */
const planRound = createStep({
  id: 'plan-round',
  inputSchema: State,
  outputSchema: Planned,
  execute: async ({ inputData: state, writer }) => {
    const progress = progressOf(writer)
    const round = state.round + 1
    const judged = await specStore().latestRound(state.projectId)
    const { cards } = await working(state.projectId)
    const { asked, minor, later } = revisionPoints((judged?.reports ?? []).filter((r) => !r.error), state.settled)
    const notes = [...state.notes]

    let written: z.infer<typeof RevisionPlanOutput>['questions'] = []
    if (asked.length) {
      await progress(`Preparing ${asked.length} questions from the judges' points`)
      const byId = new Map(cards.map((c) => [c.id, c]))
      const points = asked.map(({ id, cluster }) => ({
        id,
        severity: cluster.severity,
        judges: cluster.judges,
        findings: cluster.findings.map(({ judge, issue, reason, suggestion }) => ({ judge, issue, reason, suggestion })),
        cards: cluster.targetCardIds.flatMap((c) => byId.get(c) ?? []).map((c) => ({ key: c.key, type: c.type, title: c.title, body: c.body })),
      }))
      try {
        const out = await callAgent(revisionPlanner, {
          role: 'generator',
          prompt: `Points:\n${JSON.stringify(points, null, 2)}`,
          schema: RevisionPlanOutput,
          projectId: state.projectId,
          stage: STAGE,
        })
        written = out.questions
      } catch (error) {
        notes.push(`The questions of round ${round} use the judges' own suggestions: ${message(error)}`)
      }
    }
    const requests = asked.map((point) => pointRequest(point, written.find((q) => q.id === point.id), round, cards))
    if (minor.length) requests.push(minorRequest(minor, round, cards))
    return { ...state, notes, asked, minor, requests, later }
  },
})

const FIELDS = [
  ['differentiator', 'existsToday', 'exists_today'],
  ['differentiator', 'unmetNeed', 'unmet_need'],
  ['tech_choice', 'reasons', 'reason'],
] as const satisfies readonly (readonly [Card['type'], string, CardCheckInput['field']])[]

/**
 * A statement about the outside world keeps its checks only while its text is the same. A reworded
 * one is checked again against the quotes it cited; with none, it is not shown as a fact.
 */
async function recheckStatements(projectId: string, versionId: string, patch: SpecPatch, cards: Card[]): Promise<SpecPatch> {
  const data = stageData()
  const known = new Map((await data.listChecks(versionId)).map((c) => [c.id, c]))
  const fresh: (CardCheckInput & { pageKind?: string })[] = []
  const ops: SpecPatch['ops'] = []
  for (const op of patch.ops) {
    const card = op.op === 'update_card' ? cards.find((c) => c.id === op.cardId) : undefined
    if (op.op !== 'update_card' || !op.data || !card || !(card.type === 'differentiator' || card.type === 'tech_choice')) {
      ops.push(op)
      continue
    }
    const next = { ...op.data }
    for (const [type, field, checkField] of FIELDS) {
      if (card.type !== type || !Array.isArray(next[field])) continue
      const before = ((card.data as Record<string, unknown> | undefined)?.[field] ?? []) as Statement[]
      const statements: Statement[] = []
      for (const [i, given] of (next[field] as Statement[]).entries()) {
        const same = before.find((s) => s.text === given.text)
        if (same) {
          statements.push(same)
          continue
        }
        const cited = [...new Set([...(given.checkIds ?? []), ...(before[i]?.checkIds ?? [])])].flatMap((id) => {
          const check = known.get(id)
          return check && check.cardId === card.id && check.quoteFound ? [check] : []
        })
        const pending: PendingCheck[] = cited.map((c) => ({
          id: randomUUID(),
          statement: given.text,
          cell: { id: c.id, subject: '', kind: 'product', field: checkField, label: checkField, text: given.text, quote: c.quote, passage: c.quote, url: '', sourceId: c.sourceId, pageKind: c.pageKind as PendingCheck['cell']['pageKind'] },
        }))
        const outcomes = await verifyStatements(projectId, STAGE, pending)
        fresh.push(...outcomes.map((o) => ({ ...checkRecord(o), cardId: card.id, field: checkField })))
        statements.push({ text: given.text, checkIds: outcomes.map((o) => o.id) })
      }
      next[field] = statements
    }
    ops.push({ ...op, data: next })
  }
  if (fresh.length) await data.saveChecks(versionId, fresh)
  return { ops }
}

const linkLines = (links: LinkView[], keys: Map<string, string>) =>
  links.flatMap((l) => (keys.has(l.fromCardId) && keys.has(l.toCardId) ? [`${keys.get(l.fromCardId)} ${l.relation} ${keys.get(l.toCardId)}`] : [])).join('\n')

/** One decision carried out: the patcher's changes, checked by code, applied as an accepted proposal. */
async function carryOut(
  projectId: string,
  request: ChangeRequest,
  actor: 'user' | 'system',
  notes: string[],
  /** Collects the cards these changes mark stale. */
  stale: Set<string>,
): Promise<string | null> {
  const { versionId, cards, links } = await working(projectId)
  const linkRows = links.map((l, i) => ({ ...l, id: l.id ?? `l${i}` }))
  const state = { cards, links: linkRows }
  const shown = changeableCards(state, request.targetCardIds)
  const changeable = new Set(shown.map((c) => c.id))
  const keys = new Map(cards.map((c) => [c.id, c.key]))
  const prompt = [
    `The point:\n${request.title}`,
    `The owner decided:\n${request.instruction}`,
    request.findings.length ? `What the reviewers found:\n${JSON.stringify(request.findings, null, 2)}` : '',
    `Cards you may change:\n${cardLines(shown)}`,
    `Links of these cards:\n${linkLines(links.filter((l) => changeable.has(l.fromCardId) || changeable.has(l.toCardId)), keys) || '(none)'}`,
    `Other cards, which you may link to but not change:\n${cards.filter((c) => !changeable.has(c.id)).map((c) => `${c.key} (${c.type}) ${c.title}`).join('\n') || '(none)'}`,
  ]
    .filter(Boolean)
    .join('\n\n')

  const ask = async (extra: string) => {
    const out = await callAgent(patcher, { role: 'generator', prompt: prompt + extra, schema: PatcherOutput, projectId, stage: STAGE })
    return { out, ...toPatch(state, out, changeable) }
  }
  let reply = await ask('')
  if (reply.problems.length) {
    reply = await ask(`\n\nYour last reply:\n${JSON.stringify(reply.out)}\n\nIt cannot be applied. Return all the changes again without these problems:\n${reply.problems.map((p) => `- ${p}`).join('\n')}`)
  }
  if (reply.problems.length) {
    notes.push(`"${request.title}" was not changed: ${reply.problems.join(' ')}`)
    return null
  }
  let patch = reply.patch
  if (actor === 'system') {
    const allowed = withoutConfirmed(patch, cards)
    if (allowed.left.length) notes.push(`Left as they are because the user confirmed them: ${allowed.left.join(', ')}.`)
    patch = allowed.patch
  }
  if (!patch.ops.length) {
    notes.push(`"${request.title}": no change was made.`)
    return null
  }
  patch = await recheckStatements(projectId, versionId, patch, cards)
  const summary = reply.out.summary.trim() || request.title
  const change = await specStore().applyRevision({ projectId, summary, reason: request.instruction, patch, actor })
  for (const id of change.stale) stale.add(id)

  // Requirement checks, for the requirements this change wrote. Design and plan checks ran with it.
  const data = stageData()
  const after = await working(projectId)
  const written = new Set([...change.added, ...change.updated])
  const touched = after.cards.filter((c) => written.has(c.id) && (c.type === 'requirement' || c.type === 'quality_requirement'))
  if (touched.length && !switches().skipRuleChecks) {
    const { ideaText } = await data.loadContext(projectId)
    const byId = new Map(after.cards.map((c) => [c.id, c]))
    const ids = new Set(touched.map((c) => c.id))
    await data.dropIssues(versionId, ['vague', 'ambiguous', 'missing', 'over_scoped'], [...ids])
    const found = checkRequirements({ cards: after.cards, links: after.links, idea: ideaText }).filter((f) => f.cardId && ids.has(f.cardId))
    await data.saveIssues(versionId, found.map((f) => ({ cardId: f.cardId, kind: f.kind, description: describeFinding(f, byId), impact: f.kind === 'missing' ? 3 : 2 })))
  }
  return summary
}

/** The estimate again when a task or a constraint changed; code only. */
async function refreshEstimate(projectId: string) {
  const { versionId, cards, links } = await working(projectId)
  const { feasibility } = await specStore().load(versionId)
  if (!feasibility?.stale) return
  const { limits, costs, note } = feasibility.inputs
  await stageData().saveFeasibility(versionId, { inputs: feasibilityInputs(limits, costs, note), estimate: estimateOf({ cards, links, limits, costs }), suggestions: [] })
}

const applyRound = createStep({
  id: 'apply-round',
  inputSchema: BatchDecisionResult,
  outputSchema: Applied,
  execute: async ({ inputData, getStepResult, writer }) => {
    const progress = progressOf(writer)
    const { asked, minor, requests, later, ...state } = getStepResult(planRound)
    const round = state.round + 1
    const notes = [...state.notes]

    const todo: { request: ChangeRequest; actor: 'user' | 'system' }[] = []
    for (const answer of inputData.answers) {
      const request = requests.find((r) => r.decisionId === answer.decisionId)
      if (!request) continue
      const points: RevisionPoint[] = answer.decisionId.endsWith('-minor') ? minor : asked.filter((p) => answer.decisionId.endsWith(`-${p.id}`))
      const change = changeRequest(request, answer.answer, points)
      // Only what a user answered is changed in their name.
      if (change) todo.push({ request: change, actor: answer.decidedBy === 'user' ? 'user' : 'system' })
    }
    if (state.direction) {
      todo.push({ request: { decisionId: `s10-r${round}-direction`, title: 'Your direction', findings: [], instruction: state.direction, targetCardIds: [] }, actor: 'user' })
    }
    const settled = [...state.settled, ...[...asked, ...minor].flatMap((p) => p.cluster.findings.map(({ issue, reason, severity, suggestion, targetCardIds }) => ({ issue, reason, severity, suggestion, targetCardIds })))]
    const next = { ...state, round, settled, direction: undefined, later }
    if (!todo.length) return { ...next, notes, changes: [], before: null, after: null }

    const before = await specStore().createSnapshot(state.projectId, `Before revision round ${round}`)
    const changes: string[] = []
    const stale = new Set<string>()
    for (const [i, { request, actor }] of todo.entries()) {
      await progress(`Making change ${i + 1} of ${todo.length}`)
      try {
        const summary = await carryOut(state.projectId, request, actor, notes, stale)
        if (summary) changes.push(summary)
      } catch (error) {
        console.error(`Revision "${request.title}" failed:`, error)
        notes.push(`"${request.title}" was not changed: ${message(error)}`)
      }
    }
    let after: SnapshotRef | null = null
    if (changes.length) {
      await syncOutOfScope((await working(state.projectId)).versionId, STAGE, provenance('generator', 'patcher'))
      await refreshEstimate(state.projectId)
      // Only what this round marked: older marks have not been looked at.
      await specStore().clearStale((await working(state.projectId)).versionId, [...stale])
      after = await specStore().createSnapshot(state.projectId, `After revision round ${round}`)
    }
    return { ...next, applied: state.applied + changes.length, notes, changes, before, after }
  },
})

/** Asks again only the judges whose area changed, keeps the other reports, and writes the last question. */
const judgeAgain = createStep({
  id: 'judge-again',
  inputSchema: Applied,
  outputSchema: Judged,
  execute: async ({ inputData, writer }) => {
    const progress = progressOf(writer)
    const { later, changes, before, after, ...state } = inputData
    const notes = [...state.notes]
    const previous = (await specStore().latestRound(state.projectId))!
    let asked: string[] = []

    if (before && after) {
      const { rerunAllJudges, judges: allowed = JUDGES } = switches()
      const affected = rerunAllJudges ? JUDGES : judgesToRerun(changedTypes(await specStore().load(before.id), await specStore().load(after.id)))
      const judges = affected.filter((judge) => allowed.includes(judge))
      if (judges.length) {
        await progress(`Judging again: ${judges.map((j) => JUDGE_NAMES[j]).join(', ')}`)
        const tasks = await judgeTasks(state.projectId, after, judges)
        const fresh = await Promise.all(tasks.map((task) => runJudgeTask(task, STAGE, progress)))
        const startedAt = new Date(tasks[0].startedAt)
        const carried = previous.reports
          .filter((r) => !judges.includes(r.judge))
          .map((r): JudgeRun & { carriedFrom?: number } => ({ ...r, raw: null, error: r.error ?? undefined, carriedFrom: r.error ? undefined : (r.carriedFrom ?? previous.round) }))
        const reports = JUDGES.flatMap((judge) => [...fresh, ...carried].filter((r) => r.judge === judge))
        for (const r of fresh.filter((r) => r.error)) notes.push(`The ${JUDGE_NAMES[r.judge]} judge could not judge the change: ${r.error}`)
        if (fresh.some((r) => !r.error)) {
          await specStore().saveJudgeRound(after.id, { startedAt, reports, aggregate: aggregateJudges(reports.filter((r) => !r.error)) })
          asked = judges.map((j) => JUDGE_NAMES[j])
        }
      }
    }

    const latest = (await specStore().latestRound(state.projectId))!
    const open = revisionPoints(latest.reports.filter((r) => !r.error), state.settled)
    const major = [...open.asked, ...open.minor].filter((p) => p.cluster.severity === 'MAJOR').length
    const last = state.round >= MAX_ROUNDS
    const lines = [
      changes.length ? `Changed in this round:\n${changes.map((c) => `- ${c}`).join('\n')}` : 'Nothing was changed in this round.',
      asked.length ? `Judged again by: ${asked.join(', ')}.` : '',
      `Major points still open: ${major}.${later ? ` ${later} points were not asked about yet.` : ''}`,
      ...notes,
      'Confirming saves the specification as the final version. After that it cannot be changed.',
    ]
    const another = { title: 'Another round', explanation: 'Go through the points that are still open.', example: '', recommended: major > 0 }
    const request: DecisionRequest = {
      decisionId: `s10-r${state.round}-confirm`,
      stage: STAGE,
      question: 'Is this the final version of the specification?',
      context: lines.filter(Boolean).join('\n'),
      options: [
        { title: 'Confirm the final version', explanation: 'Saves it as final and lets you export it.', example: '', recommended: last || major === 0 },
        ...(last ? [] : [another]),
        { title: 'Stop for now', explanation: 'Nothing is confirmed. You can run step 10 again.', example: '', recommended: false },
      ].map((o, i) => ({ ...o, id: String.fromCharCode(65 + i) })),
      allowEdit: false,
      allowOther: !last,
    }
    return { ...state, notes, request }
  },
})

/**
 * Only a user can confirm the final version, so an unattended run is not asked: it stops after one
 * round (planning/04-pipeline.md).
 */
const confirm = createStep({
  id: 'confirm-final',
  inputSchema: Judged,
  suspendSchema: DecisionRequest,
  resumeSchema: DecisionAnswer,
  outputSchema: State,
  execute: async ({ inputData, resumeData, suspend, runId, writer }) => {
    const { request, ...state } = inputData
    if (state.mode !== 'human') return { ...state, stop: true }

    const { workingVersionId } = await stageData().loadContext(state.projectId)
    const ctx = { projectId: state.projectId, versionId: workingVersionId, stage: STAGE, runId, request }
    if (!resumeData) {
      await decisionLog().open(ctx)
      return await suspend(request)
    }
    await decisionLog().answer({ ...ctx, answer: resumeData, decidedBy: 'user' })

    if (resumeData.kind === 'other') return { ...state, direction: resumeData.text }
    const chosen = request.options.find((o) => o.id === resumeData.optionId)!.title
    if (chosen === 'Confirm the final version') {
      const final = await specStore().createSnapshot(state.projectId, 'Final specification', 'final')
      await progressOf(writer)(`Version ${final.number} is the final specification`)
      return { ...state, confirmed: true, finalVersion: final.number }
    }
    return { ...state, stop: chosen === 'Stop for now' }
  },
})

const revisionRound = createWorkflow({ id: 'revision-round', inputSchema: State, outputSchema: State })
  .then(planRound)
  .map(async ({ inputData }): Promise<BatchDecisionStepInput> => {
    const { projectId, mode, userProfile, requests, later, round } = inputData
    const { workingVersionId } = await stageData().loadContext(projectId)
    return {
      projectId,
      versionId: workingVersionId,
      mode,
      userProfile,
      request: {
        decisionId: `s10-r${round + 1}-questions`,
        stage: STAGE,
        title: 'What should change?',
        context: `Round ${round + 1}: points the judges raised.${later ? ` ${later} more are left for another round.` : ''}`,
        items: requests,
        assumed: [],
      },
    }
  })
  .then(batchDecisionStep('revision-questions'))
  .then(applyRound)
  .then(judgeAgain)
  .then(confirm)
  .commit()

const finish = createStep({
  id: 'finish-revision',
  inputSchema: State,
  outputSchema: S10Output,
  execute: async ({ inputData: s }) => ({ confirmed: s.confirmed, rounds: s.round, applied: s.applied, finalVersion: s.finalVersion, notes: s.notes }),
})

/**
 * S10 Revision loop: the judges' points become questions, the answers become changes, only what
 * changed is checked and judged again, until the user confirms the final version (at most 3 rounds).
 */
export const s10Revise = createWorkflow({ id: 's10-revise', inputSchema: StageInput, outputSchema: S10Output })
  .then(loadContext)
  .dountil(revisionRound, async ({ inputData }) => inputData.confirmed || inputData.stop || inputData.round >= MAX_ROUNDS)
  .then(finish)
  .commit()
