import { z } from 'zod'
import type { Priority, Statement } from './card-data'
import type { DecisionRequest, EvidenceVerdict } from './schemas'
import type { PageKind } from './web-page'

type DecisionOption = DecisionRequest['options'][number]

/** S4, opportunity and scope (planning/04-pipeline.md, S4). */

export const MAX_CANDIDATES = 3

const ClaimDraft = z.object({
  text: z.string(),
  /** Ids of the research cells the statement rests on. */
  cells: z.array(z.string()),
})

/** Output of the `opportunity-finder` agent. */
export const OpportunityOutput = z.object({
  candidates: z.array(
    z.object({
      title: z.string(),
      /** What this app would do in this direction. No claims about other products. */
      body: z.string(),
      existsToday: z.array(ClaimDraft),
      unmetNeed: z.array(ClaimDraft),
      whyItMatters: z.string(),
      forWhom: z.string(),
      testableBy: z.string(),
      /** Problem and goal cards this direction helps with. */
      addressesCardIds: z.array(z.string()),
    }),
  ),
  /** The "own use or learning" option, written for this idea. */
  ownUse: z.object({ explanation: z.string(), example: z.string() }),
})
export type OpportunityOutput = z.infer<typeof OpportunityOutput>

/** A check of one statement, as far as deciding what it supports. */
export type CheckView = { quoteFound: boolean; verdict: z.infer<typeof EvidenceVerdict>; pageKind: PageKind }

/** A statement is shown as a fact only when a quote on its page backs it, at least in part. */
export function isStatementShown(statement: Statement, checks: Map<string, CheckView>): boolean {
  return statement.checkIds.some((id) => {
    const c = checks.get(id)
    return !!c && c.quoteFound && (c.verdict === 'SUPPORTS' || c.verdict === 'PARTIAL')
  })
}

/**
 * A candidate is supported when at least one `unmetNeed` statement has a check with a found quote,
 * the verdict SUPPORTS, and a source that is not a vendor comparison: a company's page about its
 * rivals' weak points is advertising.
 */
export function isCandidateSupported(candidate: { unmetNeed: Statement[] }, checks: Map<string, CheckView>): boolean {
  return candidate.unmetNeed.some((s) =>
    s.checkIds.some((id) => {
      const c = checks.get(id)
      return !!c && c.quoteFound && c.verdict === 'SUPPORTS' && c.pageKind !== 'vendor_comparison'
    }),
  )
}

export const OWN_USE_TITLE = 'Own use or learning'
const OWN_USE = {
  explanation: 'Build it to solve your own problem or to learn. No claim is made that the market lacks it.',
  example: 'You use it yourself for a month and keep what helps.',
}
const NO_ANGLE: Omit<DecisionOption, 'id' | 'recommended'> = {
  title: 'No particular angle yet',
  explanation: 'Build the idea as described, without claiming that it differs from what exists.',
  example: 'You decide what sets it apart after the first users have tried it.',
}

export const DIRECTION_DECISION = 's4-direction'

export type DirectionCandidate = { title: string; body: string; testableBy: string; supported: boolean }

/**
 * The direction question: each candidate (A, B, C), then "own use" last. Code decides what is
 * recommended: the first supported candidate, else own use. So an unsupported one never is.
 */
export function directionRequest(candidates: DirectionCandidate[], ownUse: OpportunityOutput['ownUse'], researched: boolean): DecisionRequest {
  const best = candidates.findIndex((c) => c.supported)
  const options: Omit<DecisionOption, 'id'>[] = candidates.map((c, i) => ({
    title: c.title,
    explanation: `${c.body} ${c.supported ? 'A quote from a page that is not a competitor’s advertising backs the unmet need.' : 'Not backed by the research: treat it as a guess to test.'}`,
    example: `How to test it: ${c.testableBy}`,
    recommended: i === best,
    prefill: c.body,
  }))
  options.push({
    title: OWN_USE_TITLE,
    explanation: ownUse.explanation.trim() || OWN_USE.explanation,
    example: ownUse.example.trim() || OWN_USE.example,
    recommended: best < 0,
  })
  if (options.length < 2) options.push({ ...NO_ANGLE, recommended: false })

  return {
    decisionId: DIRECTION_DECISION,
    stage: 's4',
    question: 'Which direction should this app take?',
    context: !researched
      ? 'No market research was done, so no direction can be backed by it.'
      : best < 0
        ? 'The research backs none of these directions, so none of them is recommended over building it for your own use.'
        : 'The recommended direction is the one the research backs.',
    options: options.map((o, i) => ({ ...o, id: String.fromCharCode(65 + i) })),
    allowEdit: true,
    allowOther: true,
  }
}

/** Output of the `scope-planner` agent. */
export const ScopeOutput = z.object({
  features: z.array(
    z.object({
      cardId: z.string(),
      priority: z.enum(['must', 'should', 'could', 'not_now']),
      /** Refers to a goal or a constraint. */
      reason: z.string(),
      /** How unsure the planner is about this priority, 0 to 1. */
      uncertainty: z.number().min(0).max(1),
    }),
  ),
})
export type ScopeOutput = z.infer<typeof ScopeOutput>

export type PlannedPriority = { cardId: string; priority: Exclude<Priority, 'undecided'>; reason: string; uncertainty: number }

/** One answer per feature to plan: a feature the model skipped is asked about, not silently dropped. */
export function tidyPriorities(output: ScopeOutput, featureIds: string[]): PlannedPriority[] {
  const given = new Map(output.features.map((f) => [f.cardId, f]))
  return featureIds.map((cardId) => {
    const f = given.get(cardId)
    return f
      ? { cardId, priority: f.priority, reason: f.reason.trim(), uncertainty: Math.min(1, Math.max(0, f.uncertainty)) }
      : { cardId, priority: 'should', reason: 'The planner gave no priority for this feature.', uncertainty: 1 }
  })
}

const PRIORITY_CHOICES = [
  { priority: 'must', title: 'Must have', explanation: 'The first version is not worth releasing without it.' },
  { priority: 'should', title: 'Should have', explanation: 'Important, but the first version still works without it.' },
  { priority: 'could', title: 'Could have', explanation: 'Built only if there is time left.' },
  { priority: 'not_now', title: 'Not now', explanation: 'Left out of the first version on purpose.' },
] as const

export function priorityRequest(decisionId: string, feature: { key: string; title: string; body: string }, planned: PlannedPriority): DecisionRequest {
  return {
    decisionId,
    stage: 's4',
    question: `How important is "${feature.title}" for the first version?`,
    context: `${feature.key}: ${feature.body}`,
    options: PRIORITY_CHOICES.map((c, i) => ({
      id: String.fromCharCode(65 + i),
      title: c.title,
      explanation: c.priority === planned.priority && planned.reason ? `${c.explanation} ${planned.reason}` : c.explanation,
      example: '',
      recommended: c.priority === planned.priority,
    })),
    allowEdit: true,
    allowOther: true,
  }
}

/** The priority an option stands for, in the order `priorityRequest` lists them. */
export function priorityOfOption(optionId: string): PlannedPriority['priority'] | undefined {
  return PRIORITY_CHOICES[optionId.charCodeAt(0) - 65]?.priority
}
