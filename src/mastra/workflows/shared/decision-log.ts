import { openDecision, recordAnswer, type DecidedBy } from '@/db/repo/decisions'
import type { DecisionAnswer, DecisionRequest } from '@/domain/schemas'

export type DecisionContext = {
  projectId: string
  versionId?: string
  stage: string
  runId: string
  request: DecisionRequest
}

/** Where decision requests and answers are recorded (the `decisions` table by default). */
export type DecisionLog = {
  open(ctx: DecisionContext): Promise<void>
  answer(ctx: DecisionContext & { answer: DecisionAnswer; decidedBy: DecidedBy }): Promise<void>
}

const databaseLog: DecisionLog = {
  async open(ctx) {
    await openDecision(ctx)
  },
  async answer(ctx) {
    await recordAnswer(ctx)
  },
}

let current: DecisionLog = databaseLog

/** Tests without a database swap in an in-memory log. */
export function setDecisionLog(log: DecisionLog): void {
  current = log
}

export function resetDecisionLog(): void {
  current = databaseLog
}

export function decisionLog(): DecisionLog {
  return current
}
