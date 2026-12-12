import { createWorkflowStateReader } from '@mastra/core/workflows'
import type { z } from 'zod'
import { BadRequestError, ConflictError, NotFoundError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { finishStageRun, findActiveStageRun, getStageRunByRunId, projectUsage, recordStageRun } from '@/db/repo/runs'
import { answerProblem } from '@/domain/decisions'
import { DecisionAnswer, DecisionMode, DecisionRequest, Stage } from '@/domain/schemas'
import type { createMastra } from '@/mastra/create'
import { publish } from './events'

type MastraInstance = ReturnType<typeof createMastra>
type WorkflowKey = Parameters<MastraInstance['getWorkflow']>[0]

type PipelineStage = z.infer<typeof Stage>
export type StageId = PipelineStage | 'dummy'

type StageDefinition = {
  /** Key of the workflow on the Mastra instance. */
  workflow: WorkflowKey
  title: string
  /** Part of the 10-step pipeline (what `runAll` runs). */
  pipeline: boolean
  /** Hidden when NODE_ENV is production. */
  devOnly?: boolean
}

/** The 10 stages in order (planning/04-pipeline.md). */
export const PIPELINE_ORDER: readonly PipelineStage[] = Stage.options

/** Stages that can be started. S1..S10 are added here as their workflows land. */
const REGISTRY: Partial<Record<StageId, StageDefinition>> = {
  dummy: { workflow: 'dummyStage', title: 'Dummy stage (framework check)', pipeline: false, devOnly: true },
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

type RunStream = AsyncIterable<{ type: string; data?: unknown }> & { result: Promise<{ status: string; result?: unknown; error?: unknown }> }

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

/** Refuses to start a stage once the project's token or dollar budget is used up. */
async function assertWithinBudget(project: { id: string; budgetTokens: number | null; budgetUsd: number | null }) {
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
  await assertWithinBudget(project)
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
  return { request: DecisionRequest.parse(step.suspendPayload), path: step.path }
}

/** Validates the answer, resumes the suspended run with it, and returns without waiting for the rest of the stage. */
export async function answerDecision(projectId: string, runId: string, answer: DecisionAnswer, deps: Deps = {}) {
  const stageRun = await getStageRunByRunId(projectId, runId)
  if (resuming.has(runId)) throw new ConflictError('This decision is already being answered.')
  resuming.add(runId)
  try {
    const pending = await getPendingDecision(projectId, runId, deps)
    if (!pending) throw new ConflictError('The run is not waiting for a decision.')
    const problem = answerProblem(pending.request, answer)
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
  const stages = options.stages ?? PIPELINE_ORDER.filter((s) => REGISTRY[s]?.pipeline)
  const outcomes: StageOutcome[] = []
  for (const stage of stages) {
    const { done } = await startStage(projectId, stage, mode, { userProfile: options.userProfile }, deps)
    const outcome = await done
    outcomes.push(outcome)
    if (outcome.status !== 'success') break
  }
  return outcomes
}

type SettleContext = { stageRunId: string; projectId: string; stage: string; runId: string; workflow: WorkflowKey }

/** Forwards progress events, then records how the run ended. Never rejects. */
async function settle(stream: RunStream, ctx: SettleContext, deps: Deps): Promise<StageOutcome> {
  const { stageRunId, projectId, stage, runId } = ctx
  try {
    for await (const chunk of stream) {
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

function describe(error: unknown): string | undefined {
  if (error == null) return undefined
  return error instanceof Error ? error.message : String(error)
}
