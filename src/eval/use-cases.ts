import { z } from 'zod'
import raw from './datasets/use-cases.v1.json'

/**
 * One evaluation item (planning/06-evaluation.md): an idea, the user's resources, a hidden
 * profile only the simulated user sees, and facts the final spec must contain.
 */
export const UseCase = z.object({
  id: z.string(),
  domain: z.string(),
  idea: z.string().min(1),
  resources: z.object({ gpu: z.string(), apiBudgetUsd: z.number().nonnegative(), deadlineWeeks: z.number().positive() }),
  profile: z.string().min(1),
  mustHave: z.array(z.string()).min(1),
})
export type UseCase = z.infer<typeof UseCase>

export const USE_CASES_DATASET_NAME = 'use-cases-v1'

/** The use cases, validated. Throws when the JSON drifts from the schema. */
export function loadUseCases(): UseCase[] {
  return z.array(UseCase).parse(raw)
}
