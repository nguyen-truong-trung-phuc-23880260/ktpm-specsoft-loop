import type { CardType } from './schemas'

/**
 * Question budget (planning/04-pipeline.md): a question is worth asking when many downstream
 * cards depend on it (impact) and the system is unsure what the user means (uncertainty).
 * Everything else is answered with the recommended option and shown as "assumed".
 */
export const QUESTION_BUDGET = {
  /** At most this many questions block the user. */
  max: 5,
  /** Questions scoring below this are assumed. One uncertain core card (3 x 0.5) just passes. */
  threshold: 1.5,
} as const

/** Every question is asked: the evaluation measures what the budget saves against this. */
export const NO_BUDGET = { max: Number.MAX_SAFE_INTEGER, threshold: 0 }

/** How much a card weighs when it depends on the answer: what the app is for counts most. */
const IMPACT_WEIGHT: Record<CardType, number> = {
  problem: 3,
  target_user: 3,
  goal: 3,
  feature: 3,
  metric: 2,
  constraint: 2,
  differentiator: 2,
  requirement: 2,
  quality_requirement: 2,
  assumption: 1,
  risk: 1,
  open_question: 1,
  out_of_scope: 1,
  tech_choice: 1,
  component: 1,
  entity: 1,
  endpoint: 1,
  screen: 1,
  milestone: 1,
  task: 1,
}

export type QuestionCandidate = {
  id: string
  /** The card the question is about. */
  cardId: string
  affectedCardIds: string[]
  /** 0..1 */
  uncertainty: number
}

export type ScoredQuestion<T extends QuestionCandidate> = T & { impact: number; score: number }

export function impactOf(candidate: QuestionCandidate, typeOf: (cardId: string) => CardType | undefined): number {
  const ids = new Set([candidate.cardId, ...candidate.affectedCardIds])
  let impact = 0
  for (const id of ids) {
    const type = typeOf(id)
    if (type) impact += IMPACT_WEIGHT[type]
  }
  return impact
}

/**
 * Splits candidates into the questions to ask and the ones to assume.
 * Only the best question per card survives (two answers to one card would overwrite each
 * other); the rest are dropped and counted in `merged`.
 */
export function prioritizeQuestions<T extends QuestionCandidate>(
  candidates: T[],
  typeOf: (cardId: string) => CardType | undefined,
  budget: { max: number; threshold: number } = QUESTION_BUDGET,
): { asked: ScoredQuestion<T>[]; assumed: ScoredQuestion<T>[]; merged: number } {
  const scored = candidates
    .map((c) => {
      const impact = impactOf(c, typeOf)
      return { ...c, impact, score: impact * c.uncertainty }
    })
    .sort((a, b) => b.score - a.score)

  const asked: ScoredQuestion<T>[] = []
  const assumed: ScoredQuestion<T>[] = []
  const cards = new Set<string>()
  let merged = 0
  for (const q of scored) {
    if (cards.has(q.cardId)) {
      merged++
      continue
    }
    cards.add(q.cardId)
    if (q.score >= budget.threshold && asked.length < budget.max) asked.push(q)
    else assumed.push(q)
  }
  return { asked, assumed, merged }
}
