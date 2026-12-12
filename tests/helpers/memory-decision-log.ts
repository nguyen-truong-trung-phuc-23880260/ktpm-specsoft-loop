import type { DecisionAnswer, DecisionRequest } from '@/domain/schemas'
import type { DecisionLog } from '@/mastra/workflows/shared/decision-log'

export type LoggedDecision = { runId: string; request: DecisionRequest; answer?: DecisionAnswer; decidedBy?: string }

/** In-memory stand-in for the `decisions` table, so workflow tests need no database. */
export function memoryDecisionLog() {
  const rows: LoggedDecision[] = []
  const find = (runId: string, decisionId: string) => rows.find((r) => r.runId === runId && r.request.decisionId === decisionId)
  const log: DecisionLog = {
    async open({ runId, request }) {
      if (!find(runId, request.decisionId)) rows.push({ runId, request })
    },
    async answer({ runId, request, answer, decidedBy }) {
      const row = find(runId, request.decisionId) ?? rows[rows.push({ runId, request }) - 1]
      Object.assign(row, { answer, decidedBy })
    },
  }
  return { log, rows }
}
