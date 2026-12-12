import type { DecisionAnswer, DecisionRequest } from './schemas'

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
