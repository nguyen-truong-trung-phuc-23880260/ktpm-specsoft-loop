import { createWorkflowStateReader } from '@mastra/core/workflows'
import type { z } from 'zod'
import { db } from '@/db/client'
import { applyPatchTx } from '@/db/repo/changes'
import { BadRequestError, ConflictError, NotFoundError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import {
  finishStageRun,
  findActiveStageRun,
  getStageRunByRunId,
  hasSucceeded,
  projectUsage,
  recordStageRun,
} from '@/db/repo/runs'
import { answerProblem, batchAnswerProblem } from '@/domain/decisions'
import type { SpecPatch } from '@/domain/patch'
import {
  BatchDecisionRequest,
  DecisionRequest,
  isBatchRequest,
  Stage,
  type AnyDecisionAnswer,
  type DecisionMode,
  type PendingRequest,
} from '@/domain/schemas'
import type { createMastra } from '@/mastra/create'
import { publish } from './events'

type MastraInstance = ReturnType<typeof createMastra>
/** The stage workflows; the instance also holds the evaluation pipelines, which take other input. */
type WorkflowKey =
  | 'dummyStage'
  | 's1Rephrase'
  | 's2Decompose'
  | 's3Research'
  | 's4Scope'
  | 's5Requirements'
  | 's6Design'
  | 's7Plan'
  | 's8Assemble'
  | 's9Judges'
  | 's10Revise'

type PipelineStage = z.infer<typeof Stage>
export type StageId = PipelineStage | 'dummy'

type StageDefinition = {
  /** Key of the workflow on the Mastra instance. */
  workflow: WorkflowKey
  title: string
  /** Part of the 10-step pipeline (what `runAll` runs). */
  pipeline: boolean
  /** Stages that must have finished successfully before this one can start. */
  requires?: readonly StageId[]
  /** Hidden when NODE_ENV is production. */
  devOnly?: boolean
}

/** The 10 stages in order (planning/04-pipeline.md). */
export const PIPELINE_ORDER: readonly PipelineStage[] = Stage.options

/** Stages that can be started. S1..S10 are added here as their workflows land. */
const REGISTRY: Partial<Record<StageId, StageDefinition>> = {
  s1: { workflow: 's1Rephrase', title: 'Rephrase', pipeline: true },
  s2: { workflow: 's2Decompose', title: 'Decompose into cards', pipeline: true, requires: ['s1'] },
  s3: { workflow: 's3Research', title: 'Market and technology research', pipeline: true, requires: ['s2'] },
  s4: { workflow: 's4Scope', title: 'Opportunity and scope', pipeline: true, requires: ['s2'] },
  s5: { workflow: 's5Requirements', title: 'Requirements', pipeline: true, requires: ['s4'] },
  s6: { workflow: 's6Design', title: 'Technical design', pipeline: true, requires: ['s5'] },
  s7: { workflow: 's7Plan', title: 'Plan and feasibility', pipeline: true, requires: ['s6'] },
  s8: { workflow: 's8Assemble', title: 'Assemble the specification', pipeline: true, requires: ['s7'] },
  s9: { workflow: 's9Judges', title: 'Independent judges', pipeline: true, requires: ['s8'] },
  s10: { workflow: 's10Revise', title: 'Revise and confirm', pipeline: true, requires: ['s9'] },
  dummy: { workflow: 'dummyStage', title: 'Dummy stage (framework check)', pipeline: false, devOnly: true },
}

/** The pipeline stages that exist so far, in order: what `runAll` runs by default. */
export function implementedPipelineStages(): StageId[] {
  return PIPELINE_ORDER.filter((s) => REGISTRY[s]?.pipeline)
}

export function isStageId(value: string): value is StageId {
  return value === 'dummy' || (PIPELINE_ORDER as readonly string[]).includes(value)
}

export type Deps = { mastra?: MastraInstance }

/** Loaded on first use so importing this module never needs DATABASE_URL (the app instance connects to Postgres). */
async function mastraFor(deps: Deps): Promise<MastraInstance> {
  return deps.mastra ?? (await import('@/mastra')).mastra
}

export type StageOutcome = {
  runId: string
  status: 'success' | 'suspended' | 'failed'
  output?: unknown
  error?: string
}

type RunStream = { fullStream: AsyncIterable<{ type: string; data?: unknown }>; result: Promise<{ status: string; result?: unknown; error?: unknown }> }

/** Runs that are being resumed right now, so a double click cannot resume one step twice. */
const resuming = new Set<string>()

function definition(stage: string): StageDefinition {
  if (!isStageId(stage)) throw new NotFoundError(`Unknown stage "${stage}"`)
  const def = REGISTRY[stage]
  if (!def || (def.devOnly && process.env.NODE_ENV === 'production')) {
    throw new ConflictError(`Stage ${stage} is not implemented yet.`)
  }
  return def
}

/** Refuses to start a stage or a chat reply once the project's token or dollar budget is used up. */
export async function assertWithinBudget(project: { id: string; budgetTokens: number | null; budgetUsd: number | null }) {
  if (project.budgetTokens == null && project.budgetUsd == null) return
  const used = await projectUsage(project.id)
  if (project.budgetTokens != null && used.tokens >= project.budgetTokens) {
    throw new ConflictError(`Token budget used up (${used.tokens} of ${project.budgetTokens}).`)
  }
  if (project.budgetUsd != null && used.costUsd >= project.budgetUsd) {
    throw new ConflictError(`Cost budget used up ($${used.costUsd.toFixed(2)} of $${project.budgetUsd}).`)
  }
}

/**
 * Starts a stage workflow. Returns as soon as the run exists; `done` settles when the run
 * finishes or suspends on a decision, and never rejects. Routes ignore `done`; tests await it.
 */
export async function startStage(
  projectId: string,
  stage: string,
  mode: DecisionMode,
  options: { userProfile?: string } = {},
  deps: Deps = {},
) {
  const def = definition(stage)
  const project = await getProject(projectId)
  if (project.status === 'confirmed') throw new ConflictError('The specification is final and read-only.')
  await assertWithinBudget(project)
  for (const need of def.requires ?? []) {
    if (!(await hasSucceeded(projectId, need))) {
      throw new ConflictError(`Stage ${stage} needs stage ${need} to finish first.`)
    }
  }
  if (await findActiveStageRun(projectId, stage)) {
    throw new ConflictError(`Stage ${stage} is already running or waiting for a decision.`)
  }

  const workflow = (await mastraFor(deps)).getWorkflow(def.workflow)
  const run = await workflow.createRun({ resourceId: project.userId })
  const stageRun = await recordStageRun({
    projectId,
    versionId: project.currentVersionId ?? undefined,
    stage,
    runId: run.runId,
    workflowId: def.workflow,
    mode,
  })
  publish({ type: 'stage-started', projectId, stage, runId: run.runId })

  const stream = run.stream({
    inputData: { projectId, versionId: project.currentVersionId ?? undefined, mode, userProfile: options.userProfile },
  }) as unknown as RunStream
  const done = settle(stream, { stageRunId: stageRun.id, projectId, stage, runId: run.runId, workflow: def.workflow }, deps)
  return { runId: run.runId, stageRunId: stageRun.id, done }
}

/** The decision a suspended run is waiting for, read from Mastra storage (works after a restart). */
export async function getPendingDecision(projectId: string, runId: string, deps: Deps = {}) {
  const stageRun = await getStageRunByRunId(projectId, runId)
  const workflow = (await mastraFor(deps)).getWorkflow(stageRun.workflowId as WorkflowKey)
  const state = await workflow.getWorkflowRunById(runId)
  if (state?.status !== 'suspended') return null
  const step = createWorkflowStateReader(state).getSuspendedStep()
  if (!step) return null
  // Parsing drops Mastra's internal `__workflow_meta` key from the payload.
  const payload = step.suspendPayload as object
  const request: PendingRequest = 'items' in payload ? BatchDecisionRequest.parse(payload) : DecisionRequest.parse(payload)
  return { request, path: step.path, kind: isBatchRequest(request) ? ('batch' as const) : ('single' as const) }
}

/** Checks an answer against what the run is waiting for. */
function answerMismatch(request: PendingRequest, answer: AnyDecisionAnswer): string | null {
  if (isBatchRequest(request)) {
    return 'answers' in answer ? batchAnswerProblem(request, answer) : 'This decision has several questions: answer them all.'
  }
  return 'kind' in answer ? answerProblem(request, answer) : 'This decision has a single question.'
}

/** Validates the answer, resumes the suspended run with it, and returns without waiting for the rest of the stage. */
export async function answerDecision(projectId: string, runId: string, answer: AnyDecisionAnswer, deps: Deps = {}) {
  const stageRun = await getStageRunByRunId(projectId, runId)
  if (resuming.has(runId)) throw new ConflictError('This decision is already being answered.')
  resuming.add(runId)
  try {
    const pending = await getPendingDecision(projectId, runId, deps)
    if (!pending) throw new ConflictError('The run is not waiting for a decision.')
    const problem = answerMismatch(pending.request, answer)
    if (problem) throw new BadRequestError(problem)

    const workflow = (await mastraFor(deps)).getWorkflow(stageRun.workflowId as WorkflowKey)
    const run = await workflow.createRun({ runId })
    await finishStageRun(stageRun.id, 'running')
    publish({ type: 'decision-answered', projectId, stage: stageRun.stage, runId })

    const stream = run.resumeStream({ step: pending.path, resumeData: answer }) as unknown as RunStream
    const done = settle(stream, { stageRunId: stageRun.id, projectId, stage: stageRun.stage, runId, workflow: stageRun.workflowId as WorkflowKey }, deps)
    return { done: done.finally(() => resuming.delete(runId)) }
  } catch (error) {
    resuming.delete(runId)
    throw error
  }
}

/**
 * Runs every implemented pipeline stage in order without a human (for evaluation and baselines).
 * Stops at the first stage that does not succeed.
 */
export async function runAll(
  projectId: string,
  mode: Exclude<DecisionMode, 'human'>,
  options: { userProfile?: string; stages?: readonly StageId[] } = {},
  deps: Deps = {},
): Promise<StageOutcome[]> {
  if ((mode as DecisionMode) === 'human') throw new BadRequestError('runAll needs the auto or simulated mode.')
  const stages = options.stages ?? implementedPipelineStages()
  const outcomes: StageOutcome[] = []
  for (const stage of stages) {
    const { done } = await startStage(projectId, stage, mode, { userProfile: options.userProfile }, deps)
    const outcome = await done
    outcomes.push(outcome)
    if (outcome.status !== 'success') break
  }
  return outcomes
}

/**
 * A change the user makes to the spec outside a stage run (an inline edit; an accepted proposal
 * goes through the same `applyPatchTx`): saves it, marks dependents stale and says so.
 */
export async function applyUserChange(projectId: string, patch: SpecPatch) {
  const result = await db().$transaction((tx) => applyPatchTx(tx, projectId, patch))
  publish({ type: 'data-changed', projectId, stage: 'edit' })
  return result
}

type SettleContext = { stageRunId: string; projectId: string; stage: string; runId: string; workflow: WorkflowKey }

/** Forwards progress events, then records how the run ended. Never rejects. */
async function settle(stream: RunStream, ctx: SettleContext, deps: Deps): Promise<StageOutcome> {
  const { stageRunId, projectId, stage, runId } = ctx
  try {
    for await (const chunk of stream.fullStream) {
      if (chunk.type === 'data-progress') {
        const message = (chunk.data as { message?: unknown } | undefined)?.message
        if (typeof message === 'string') publish({ type: 'progress', projectId, stage, runId, message })
      }
    }
    const result = await stream.result

    if (result.status === 'suspended') {
      await finishStageRun(stageRunId, 'suspended')
      const pending = await getPendingDecision(projectId, runId, deps)
      publish({ type: 'decision-pending', projectId, stage, runId, decisionId: pending?.request.decisionId ?? '' })
      return { runId, status: 'suspended' }
    }
    if (result.status === 'success') {
      await finishStageRun(stageRunId, 'success')
      publish({ type: 'stage-finished', projectId, stage, runId })
      publish({ type: 'data-changed', projectId, stage })
      return { runId, status: 'success', output: result.result }
    }
    throw new Error(describe(result.error) ?? `Run ended with status ${result.status}`)
  } catch (error) {
    const message = describe(error) ?? 'Unknown error'
    console.error(`Stage ${stage} (run ${runId}) failed:`, error)
    await finishStageRun(stageRunId, 'failed', message).catch(() => {})
    publish({ type: 'stage-failed', projectId, stage, runId, error: message })
    return { runId, status: 'failed', error: message }
  }
}

/** A readable reason for a failed run. Mastra reports errors as Error instances or as plain objects. */
export function describe(error: unknown): string | undefined {
  if (error == null) return undefined
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (typeof error === 'object') {
    const { message, cause } = error as { message?: unknown; cause?: unknown }
    if (typeof message === 'string' && message) return message
    if (cause != null) return describe(cause)
    try {
      return JSON.stringify(error)
    } catch {
      return 'Unknown error'
    }
  }
  return String(error)
}
