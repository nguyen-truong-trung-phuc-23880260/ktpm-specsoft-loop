import { db } from '../client'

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
