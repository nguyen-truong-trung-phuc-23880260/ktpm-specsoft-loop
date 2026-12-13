import { z } from 'zod'
import { CardData } from './card-data'
import { MAX_OPTIONS } from './decompose'
import { qualityData, requirementData, story, vagueWords, type TextField } from './requirement-checks'
import type { Card, DecisionRequest } from './schemas'

/** S5, requirements (planning/04-pipeline.md, S5): what the writer and the checker return. */

export { story }

export const MAX_PER_FEATURE = 4
export const MAX_QUALITY = 8

const Priority = z.enum(['must', 'should', 'could'])

/** Output of the `requirement-writer` for one feature. */
export const RequirementsOutput = z.object({
  requirements: z.array(
    z.object({
      title: z.string(),
      story: z.object({ role: z.string(), want: z.string(), benefit: z.string() }),
      priority: Priority,
      acceptanceCriteria: z.array(z.object({ given: z.string(), when: z.string(), then: z.string() })),
      edgeCases: z.array(z.string()),
    }),
  ),
})
export type RequirementsOutput = z.infer<typeof RequirementsOutput>

/** Output of the `requirement-writer` for the whole app. */
export const QualityOutput = z.object({
  qualityRequirements: z.array(
    z.object({
      title: z.string(),
      body: z.string(),
      category: CardData.quality_requirement.shape.category,
      target: z.string(),
      howVerified: z.string(),
      /** The feature or goal card it refines; empty when there is none. */
      refinesCardId: z.string(),
    }),
  ),
})
export type QualityOutput = z.infer<typeof QualityOutput>

/** Requirements that can be saved: a title, and at least one complete acceptance criterion. */
export function usableRequirements(out: RequirementsOutput): RequirementsOutput['requirements'] {
  return out.requirements
    .map((r) => ({ ...r, acceptanceCriteria: r.acceptanceCriteria.filter((c) => c.when.trim() && c.then.trim()) }))
    .filter((r) => r.title.trim() && r.story.want.trim() && r.acceptanceCriteria.length)
    .slice(0, MAX_PER_FEATURE)
}

const AnswerOption = z.object({
  title: z.string(),
  explanation: z.string(),
  example: z.string(),
  /** The new text, standing alone. */
  resolution: z.string(),
  recommended: z.boolean().default(false),
})

/** Output of the `requirement-checker` agent. */
export const CheckerOutput = z.object({
  issues: z.array(
    z.object({
      kind: z.enum(['conflict', 'ambiguous']),
      cardId: z.string(),
      affectedCardIds: z.array(z.string()),
      question: z.string(),
      whyItMatters: z.string(),
      uncertainty: z.number().min(0).max(1),
      options: z.array(AnswerOption),
    }),
  ),
  /** Concrete wordings for each vague finding. */
  rewrites: z.array(z.object({ findingId: z.string(), options: z.array(AnswerOption) })),
})
export type CheckerOutput = z.infer<typeof CheckerOutput>
export type AnswerOption = z.infer<typeof AnswerOption>

/** Up to 4 options with a new text each, lettered, with exactly one recommended. */
export function answerOptions(options: AnswerOption[]) {
  const usable = options.filter((o) => o.title.trim() && o.resolution.trim()).slice(0, MAX_OPTIONS)
  const recommended = Math.max(0, usable.findIndex((o) => o.recommended))
  return usable.map((o, i) => ({ ...o, id: String.fromCharCode(65 + i), recommended: i === recommended }))
}

/** Rewrites worth offering: ones that are not vague themselves. */
export function measurableRewrites(options: AnswerOption[]): AnswerOption[] {
  return options.filter((o) => o.resolution.trim() && vagueWords(o.resolution).length === 0)
}

export const KEEP_TITLE = 'Keep it as written'

/** A question about one card. Its id names the card, so the requirements table can show the options. */
export const questionId = (cardId: string) => `s5:${cardId}`

export function requirementRequest(
  cardId: string,
  question: string,
  context: string,
  options: (Omit<AnswerOption, 'resolution'> & { id: string; resolution?: string })[],
): DecisionRequest {
  return {
    decisionId: questionId(cardId),
    stage: 's5',
    question,
    context,
    options: options.map(({ id, title, explanation, example, recommended, resolution }) => ({ id, title, explanation, example, recommended, prefill: resolution || undefined })),
    allowEdit: true,
    allowOther: true,
  }
}

/** The change that puts `text` where `field` is. A requirement's body is its story, so it follows `want`. */
export function rewriteField(card: Card, field: TextField, text: string): { title?: string; body?: string; data?: Record<string, unknown> } {
  if (field === 'title') return { title: text }
  if (field === 'body') return { body: text }
  const [name, at] = field.split(':')
  const requirement = requirementData(card)
  if (requirement) {
    if (name === 'want') {
      const next = { ...requirement.story, want: text }
      return { body: story(next), data: { ...requirement, story: next } }
    }
    if (name === 'then') {
      const acceptanceCriteria = requirement.acceptanceCriteria.map((c, i) => (i === Number(at) ? { ...c, then: text } : c))
      return { data: { ...requirement, acceptanceCriteria } }
    }
    if (name === 'edge') return { data: { ...requirement, edgeCases: requirement.edgeCases.map((e, i) => (i === Number(at) ? text : e)) } }
  }
  const quality = qualityData(card)
  if (quality && name === 'target') return { body: text, data: { ...quality, target: text } }
  return { body: text }
}
