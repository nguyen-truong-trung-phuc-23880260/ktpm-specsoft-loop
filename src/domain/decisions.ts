import type { BatchDecisionAnswer, BatchDecisionRequest, BatchDecisionResult, DecisionAnswer, DecisionRequest } from './schemas'

/** The answer `auto` mode gives: the recommended option, else the first one (planning/04-pipeline.md). */
export function autoAnswer(request: DecisionRequest): DecisionAnswer {
  const pick = request.options.find((o) => o.recommended) ?? request.options[0]
  return { kind: 'select', optionId: pick.id }
}

/**
 * Checks an answer against the request it answers. Returns a human-readable problem,
 * or null when the answer is acceptable. Used for HTTP answers and simulated-user output.
 */
export function answerProblem(request: DecisionRequest, answer: DecisionAnswer): string | null {
  if (answer.kind === 'other') {
    return request.allowOther ? null : 'This decision does not accept an "Other" answer.'
  }
  if (!request.options.some((o) => o.id === answer.optionId)) {
    return `Unknown option "${answer.optionId}".`
  }
  if (answer.kind === 'edit' && !request.allowEdit) {
    return 'This decision does not accept an edited answer.'
  }
  return null
}

/** The simulated user may hallucinate an option id: fall back to the auto answer instead of crashing a run. */
export function sanitizeSimulatedAnswer(request: DecisionRequest, answer: DecisionAnswer): DecisionAnswer {
  return answerProblem(request, answer) ? autoAnswer(request) : answer
}

type BatchEntry = { decisionId: string; answer: DecisionAnswer }

/** `auto` mode for a batch: the recommended option for every question that needs an answer. */
export function autoBatchAnswer(request: BatchDecisionRequest): BatchDecisionAnswer {
  return { answers: request.items.map((item) => ({ decisionId: item.decisionId, answer: autoAnswer(item) })) }
}

/** Checks a batch answer: every open question answered once, no unknown ids, every answer valid. */
export function batchAnswerProblem(request: BatchDecisionRequest, answer: BatchDecisionAnswer): string | null {
  const byId = new Map<string, DecisionRequest>()
  for (const item of request.items) byId.set(item.decisionId, item)
  for (const a of request.assumed) byId.set(a.request.decisionId, a.request)

  const seen = new Set<string>()
  for (const entry of answer.answers) {
    const question = byId.get(entry.decisionId)
    if (!question) return `Unknown question "${entry.decisionId}".`
    if (seen.has(entry.decisionId)) return `Question "${entry.decisionId}" is answered twice.`
    seen.add(entry.decisionId)
    const problem = answerProblem(question, entry.answer)
    if (problem) return `${entry.decisionId}: ${problem}`
  }
  const missing = request.items.filter((i) => !seen.has(i.decisionId))
  if (missing.length) return `Missing an answer for: ${missing.map((m) => m.decisionId).join(', ')}.`
  return null
}

/**
 * Final answer of every question in a batch. Open questions take the given answers (decided by
 * `decidedBy`); assumed ones keep the system's answer (decided by `auto`) unless the user changed them.
 */
export function resolveBatch(
  request: BatchDecisionRequest,
  answer: BatchDecisionAnswer,
  decidedBy: BatchDecisionResult['answers'][number]['decidedBy'],
): BatchDecisionResult['answers'] {
  const given = new Map<string, BatchEntry>(answer.answers.map((a) => [a.decisionId, a]))
  const open = request.items.map((item) => ({
    decisionId: item.decisionId,
    answer: given.get(item.decisionId)!.answer,
    decidedBy,
  }))
  const assumed = request.assumed.map((a) => {
    const override = given.get(a.request.decisionId)
    return override
      ? { decisionId: a.request.decisionId, answer: override.answer, decidedBy }
      : { decisionId: a.request.decisionId, answer: a.answer, decidedBy: 'auto' as const }
  })
  return [...open, ...assumed]
}

/** A simulated user may skip or garble questions of a batch: repair each one instead of failing the run. */
export function sanitizeSimulatedBatch(request: BatchDecisionRequest, answer: BatchDecisionAnswer): BatchDecisionAnswer {
  const given = new Map(answer.answers.map((a) => [a.decisionId, a.answer]))
  return {
    answers: request.items.map((item) => {
      const a = given.get(item.decisionId)
      return { decisionId: item.decisionId, answer: a ? sanitizeSimulatedAnswer(item, a) : autoAnswer(item) }
    }),
  }
}
