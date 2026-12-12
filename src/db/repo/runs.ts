import { db } from '../client'
import { NotFoundError } from './errors'

export type StageRunStatus = 'running' | 'suspended' | 'success' | 'failed'

export function recordStageRun(data: {
  projectId: string
  versionId?: string
  stage: string
  runId: string
  workflowId: string
  mode: 'human' | 'auto' | 'simulated'
}) {
  return db().stageRun.create({ data: { ...data, status: 'running' } })
}

export function finishStageRun(id: string, status: StageRunStatus, error?: string) {
  const done = status === 'success' || status === 'failed'
  return db().stageRun.update({
    where: { id },
    data: { status, error, finishedAt: done ? new Date() : null },
  })
}

export function listStageRuns(projectId: string) {
  return db().stageRun.findMany({ where: { projectId }, orderBy: { startedAt: 'asc' } })
}

export function recordUsage(data: {
  projectId: string
  stage: string
  model: string
  inputTokens: number
  outputTokens: number
  costUsd: number
  latencyMs: number
}) {
  return db().usageEvent.create({ data })
}

/** Totals used by the per-project budget guard (planning/02-architecture.md). */
export async function projectUsage(projectId: string) {
  const sum = await db().usageEvent.aggregate({
    where: { projectId },
    _sum: { inputTokens: true, outputTokens: true, costUsd: true },
  })
  return {
    tokens: (sum._sum.inputTokens ?? 0) + (sum._sum.outputTokens ?? 0),
    costUsd: sum._sum.costUsd ?? 0,
  }
}

/** A stage run of this project, by Mastra run id. Also proves the run belongs to the project. */
export async function getStageRunByRunId(projectId: string, runId: string) {
  const run = await db().stageRun.findFirst({ where: { projectId, runId } })
  if (!run) throw new NotFoundError(`Run ${runId} not found in project ${projectId}`)
  return run
}

/** A run of this stage that is still going or waiting for a decision. */
export function findActiveStageRun(projectId: string, stage: string) {
  return db().stageRun.findFirst({ where: { projectId, stage, status: { in: ['running', 'suspended'] } } })
}

/** True when the project has a finished (successful) run of this stage. */
export async function hasSucceeded(projectId: string, stage: string) {
  return (await db().stageRun.count({ where: { projectId, stage, status: 'success' } })) > 0
}
