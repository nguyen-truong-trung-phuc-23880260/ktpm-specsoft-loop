import { db } from '../client'
import type { DecisionAnswer, DecisionRequest } from '@/domain/schemas'

export type DecidedBy = 'user' | 'auto' | 'simulated-user'

/** Finds the row for one request of one run (a looping stage asks many questions in a run). */
function findRow(runId: string, decisionId: string) {
  return db().decision.findFirst({
    where: { runId, request: { path: ['decisionId'], equals: decisionId } },
    orderBy: { createdAt: 'desc' },
  })
}

/** Records a request before the run suspends on it. Idempotent: a re-executed step reuses the row. */
export async function openDecision(data: {
  projectId: string
  versionId?: string
  stage: string
  runId: string
  request: DecisionRequest
}) {
  const existing = await findRow(data.runId, data.request.decisionId)
  if (existing) return existing
  return db().decision.create({
    data: {
      projectId: data.projectId,
      versionId: data.versionId,
      stage: data.stage,
      runId: data.runId,
      request: data.request,
    },
  })
}

/** Stores the answer on the open row, creating the row when the decision was never suspended (auto/simulated). */
export async function recordAnswer(data: {
  projectId: string
  versionId?: string
  stage: string
  runId: string
  request: DecisionRequest
  answer: DecisionAnswer
  decidedBy: DecidedBy
}) {
  const row = await openDecision(data)
  return db().decision.update({
    where: { id: row.id },
    data: { answer: data.answer, decidedBy: data.decidedBy, answeredAt: new Date() },
  })
}

/** Decision history of a project, oldest first (spec section 14). */
export function listDecisions(projectId: string) {
  return db().decision.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } })
}
