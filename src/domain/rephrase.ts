import { z } from 'zod'
import type { DecisionAnswer, DecisionRequest } from './schemas'

/** S1 output of the `rephraser` agent (planning/04-pipeline.md, S1). */
export const Rephrasing = z.object({
  plainLanguage: z.string(),
  components: z.array(z.object({ id: z.string(), label: z.string(), description: z.string() })),
  /** Edges of the concept diagram: `from` and `to` are component ids. */
  flow: z.array(z.object({ from: z.string(), to: z.string(), label: z.string() })),
  glossary: z.array(z.object({ term: z.string(), definition: z.string() })),
  assumptions: z.array(z.string()),
})
export type Rephrasing = z.infer<typeof Rephrasing>

/** What is stored in `projects.rephrasing`. */
export const RephrasingRecord = Rephrasing.extend({ confirmed: z.boolean(), attempts: z.number().int() })
export type RephrasingRecord = z.infer<typeof RephrasingRecord>

/** "Did I understand your idea correctly?" is asked at most this many times. */
export const MAX_REPHRASE_ATTEMPTS = 5

/** Keeps the concept diagram consistent: unique component ids, and no edge to a component that does not exist. */
export function tidyRephrasing(raw: Rephrasing): Rephrasing {
  const seen = new Set<string>()
  const components = raw.components.filter((c) => {
    if (!c.id || seen.has(c.id)) return false
    seen.add(c.id)
    return true
  })
  const flow = raw.flow.filter((e) => seen.has(e.from) && seen.has(e.to) && e.from !== e.to)
  return { ...raw, plainLanguage: raw.plainLanguage.trim(), components, flow }
}

export const CONFIRM_OPTION = 'A'
export const DIFFERENT_OPTION = 'B'

/** The question after each rephrasing. Each round has its own decision id, so the history keeps every round. */
export function confirmRequest(rephrasing: Rephrasing, attempt: number): DecisionRequest {
  return {
    decisionId: `s1-confirm-${attempt}`,
    stage: 's1',
    question: 'Did I understand your idea correctly?',
    context: `Here is your idea in plain language (version ${attempt} of at most ${MAX_REPHRASE_ATTEMPTS}):\n\n${rephrasing.plainLanguage}`,
    options: [
      {
        id: CONFIRM_OPTION,
        title: 'Yes, that is what I mean',
        explanation: 'Keep this reading and continue to breaking the idea into parts.',
        example: 'Pick this when the summary and the diagram match your intent, even if wording differs.',
        recommended: true,
        prefill: rephrasing.plainLanguage,
      },
      {
        id: DIFFERENT_OPTION,
        title: 'Show me a different rephrasing or an example',
        explanation: 'Try again from another angle, with a concrete example of what the idea would look like.',
        example: 'Pick this when the summary is roughly right but too abstract, or leans the wrong way.',
        recommended: false,
        prefill: rephrasing.plainLanguage,
      },
    ],
    allowEdit: true,
    allowOther: true,
  }
}

/** What an answer to the confirmation means: done, or feedback for the next round. */
export function interpretConfirmation(answer: DecisionAnswer): { confirmed: boolean; feedback?: string } {
  if (answer.kind === 'select') {
    return answer.optionId === CONFIRM_OPTION
      ? { confirmed: true }
      : { confirmed: false, feedback: 'The user wants a different rephrasing, from another angle, with a concrete example.' }
  }
  if (answer.kind === 'edit') {
    return { confirmed: false, feedback: `The user rewrote the rephrasing as: "${answer.text}". Treat this as what they mean.` }
  }
  return { confirmed: false, feedback: `The user gave their own interpretation: "${answer.text}". Treat this as what they mean.` }
}
