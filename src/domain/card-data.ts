import { z } from 'zod'
import type { CardType } from './schemas'

/** Typed `cards.data` per card type, and the key prefixes (planning/03-data-model.md). */

/** A statement about the outside world, with the checks that back it. No checks = not shown as a fact. */
export const Statement = z.object({ text: z.string(), checkIds: z.array(z.string()) })
export type Statement = z.infer<typeof Statement>

export const Priority = z.enum(['must', 'should', 'could', 'not_now', 'undecided'])
export type Priority = z.infer<typeof Priority>

export const ConstraintCategory = z.enum(['platform', 'team', 'deadline', 'budget', 'hosting', 'compliance', 'technology', 'integration', 'other'])
export type ConstraintCategory = z.infer<typeof ConstraintCategory>

export const CardData = {
  /** `reason` says why it has this priority; `byUser` marks a priority the user decided, which no stage changes. */
  feature: z.object({ priority: Priority, reason: z.string().optional(), byUser: z.boolean().optional() }),
  constraint: z.object({ category: ConstraintCategory }),
  differentiator: z.object({
    existsToday: z.array(Statement),
    unmetNeed: z.array(Statement),
    whyItMatters: z.string(),
    forWhom: z.string(),
    testableBy: z.string(),
  }),
  requirement: z.object({
    story: z.object({ role: z.string(), want: z.string(), benefit: z.string() }),
    priority: Priority,
    acceptanceCriteria: z.array(z.object({ given: z.string(), when: z.string(), then: z.string() })).min(1),
    edgeCases: z.array(z.string()),
  }),
  quality_requirement: z.object({
    category: z.enum(['performance', 'security', 'privacy', 'accessibility', 'reliability', 'scalability', 'usability', 'maintainability', 'compliance', 'cost']),
    target: z.string(), // a number or a checkable condition
    howVerified: z.string(),
  }),
  tech_choice: z.object({
    area: z.string(),
    chosen: z.string(),
    alternatives: z.array(z.object({ name: z.string(), whyNot: z.string() })),
    reasons: z.array(Statement),
  }),
  component: z.object({ kind: z.enum(['client', 'server', 'worker', 'database', 'external_service', 'other']), responsibilities: z.array(z.string()) }),
  entity: z.object({
    fields: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean(), notes: z.string() })),
    personalData: z.boolean(),
    retention: z.string(),
  }),
  endpoint: z.object({
    kind: z.enum(['http', 'webhook', 'job', 'command']), // not every app has an HTTP API
    method: z.string(),
    path: z.string(),
    auth: z.string(),
    request: z.string(),
    response: z.string(),
    errors: z.array(z.string()),
  }),
  screen: z.object({ purpose: z.string(), elements: z.array(z.string()), states: z.array(z.string()) }),
  milestone: z.object({ order: z.number().int(), outcome: z.string() }),
  task: z.object({ hours: z.object({ low: z.number(), likely: z.number(), high: z.number() }), doneWhen: z.string() }),
} as const

export const KEY_PREFIX: Record<CardType, string> = {
  problem: 'P',
  target_user: 'U',
  goal: 'G',
  metric: 'M',
  feature: 'F',
  constraint: 'C',
  assumption: 'A',
  risk: 'R',
  open_question: 'Q',
  differentiator: 'D',
  out_of_scope: 'X',
  requirement: 'FR',
  quality_requirement: 'NFR',
  tech_choice: 'TECH',
  component: 'CMP',
  entity: 'ENT',
  endpoint: 'API',
  screen: 'SCR',
  milestone: 'MS',
  task: 'TASK',
}

/**
 * Checks the `data` of a card of the given type and returns it. Throws a ZodError when it does not
 * fit, also when a type without `data` is given some.
 */
export function parseCardData(type: CardType, data: unknown): unknown {
  const schema = type in CardData ? CardData[type as keyof typeof CardData] : z.undefined()
  return schema.parse(data)
}
