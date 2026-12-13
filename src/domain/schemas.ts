import { z } from 'zod'

// Card types, key prefixes and typed `data`: planning/03-data-model.md and ./card-data.ts
export const CardType = z.enum([
  'problem', 'target_user', 'goal', 'metric', 'feature', 'constraint', 'assumption', 'risk', 'open_question',
  'differentiator', 'out_of_scope', 'requirement', 'quality_requirement',
  'tech_choice', 'component', 'entity', 'endpoint', 'screen', 'milestone', 'task',
])
export type CardType = z.infer<typeof CardType>

export const CardStatus = z.enum(['CONFIRMED', 'PROPOSED', 'MISSING', 'AMBIGUOUS', 'UNSUPPORTED', 'CONFLICT'])
export type CardStatus = z.infer<typeof CardStatus>

export const Card = z.object({
  id: z.string(),
  /** Readable id such as 'FR-3'. Never reused within a project. */
  key: z.string(),
  type: CardType,
  title: z.string(),
  body: z.string(),
  /** Typed details, checked by `parseCardData(type, data)`. */
  data: z.unknown().optional(),
  status: CardStatus,
  stale: z.boolean().default(false),
  confidence: z.number().min(0).max(1).optional(),
  sourceIds: z.array(z.string()).default([]),
})
export type Card = z.infer<typeof Card>

export const EvidenceVerdict = z.enum(['SUPPORTS', 'PARTIAL', 'NOT_ENOUGH_INFO', 'CONTRADICTS'])
export type EvidenceVerdict = z.infer<typeof EvidenceVerdict>

// Decision points (see planning/04-pipeline.md)
export const Option = z.object({
  id: z.string(), // 'A', 'B', ...
  title: z.string(),
  explanation: z.string(),
  example: z.string(),
  recommended: z.boolean().default(false),
  /** Text the "Edit" box starts with for this option; defaults to "title: explanation". */
  prefill: z.string().optional(),
})
export const DecisionRequest = z.object({
  decisionId: z.string(),
  stage: z.string(),
  question: z.string(),
  context: z.string(),
  options: z.array(Option).min(2),
  allowEdit: z.boolean().default(true),
  allowOther: z.boolean().default(true),
})
export type DecisionRequest = z.infer<typeof DecisionRequest>
export const DecisionAnswer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('select'), optionId: z.string() }),
  z.object({ kind: z.literal('edit'), optionId: z.string(), text: z.string().min(1) }),
  z.object({ kind: z.literal('other'), text: z.string().min(1) }),
])
export type DecisionAnswer = z.infer<typeof DecisionAnswer>
export const DecisionMode = z.enum(['human', 'auto', 'simulated'])
export type DecisionMode = z.infer<typeof DecisionMode>
export const DecidedBy = z.enum(['user', 'auto', 'simulated-user'])
export const DecisionResult = z.object({
  decisionId: z.string(),
  answer: DecisionAnswer,
  decidedBy: DecidedBy,
})
export type DecisionResult = z.infer<typeof DecisionResult>
/** What a stage feeds into `decisionStep`: the request plus the context needed to log it. */
export const DecisionStepInput = z.object({
  projectId: z.string(),
  versionId: z.string().optional(),
  request: DecisionRequest,
  mode: DecisionMode,
  userProfile: z.string().optional(),
})
export type DecisionStepInput = z.infer<typeof DecisionStepInput>

/**
 * Several questions on one screen (planning/04-pipeline.md, "Batching questions").
 * `items` need an answer; `assumed` are low-impact questions the system already answered with
 * the recommended option: the user may change them, but nothing blocks on them.
 */
export const BatchDecisionRequest = z.object({
  decisionId: z.string(),
  stage: z.string(),
  title: z.string(),
  context: z.string(),
  items: z.array(DecisionRequest),
  assumed: z.array(z.object({ request: DecisionRequest, answer: DecisionAnswer })).default([]),
})
export type BatchDecisionRequest = z.infer<typeof BatchDecisionRequest>
/** One answer per `items` entry, plus optional overrides for `assumed` entries. */
export const BatchDecisionAnswer = z.object({
  answers: z.array(z.object({ decisionId: z.string(), answer: DecisionAnswer })),
})
export type BatchDecisionAnswer = z.infer<typeof BatchDecisionAnswer>
export const BatchDecisionResult = z.object({
  decisionId: z.string(),
  answers: z.array(z.object({ decisionId: z.string(), answer: DecisionAnswer, decidedBy: DecidedBy })),
})
export type BatchDecisionResult = z.infer<typeof BatchDecisionResult>
export const BatchDecisionStepInput = z.object({
  projectId: z.string(),
  versionId: z.string().optional(),
  request: BatchDecisionRequest,
  mode: DecisionMode,
  userProfile: z.string().optional(),
})
export type BatchDecisionStepInput = z.infer<typeof BatchDecisionStepInput>

/** What a pending run is waiting for: one question or a batch. */
export const PendingRequest = z.union([BatchDecisionRequest, DecisionRequest])
export type PendingRequest = z.infer<typeof PendingRequest>
export function isBatchRequest(request: PendingRequest): request is BatchDecisionRequest {
  return 'items' in request
}
/** The body of an answer POST: a single answer or a batch. */
export const AnyDecisionAnswer = z.union([DecisionAnswer, BatchDecisionAnswer])
export type AnyDecisionAnswer = z.infer<typeof AnyDecisionAnswer>

// Judges (see planning/05-agents-tools-judges.md)
export const JudgeId = z.enum(['scope', 'requirements', 'design', 'evidence', 'readiness'])
export type JudgeId = z.infer<typeof JudgeId>
export const Finding = z.object({
  issue: z.string(),
  reason: z.string(),
  severity: z.enum(['MAJOR', 'MINOR', 'SUGGESTION']),
  suggestion: z.string(),
  targetCardIds: z.array(z.string()),
})
export const JudgeReport = z.object({
  judge: JudgeId,
  model: z.string(),
  findings: z.array(Finding),
  scores: z.record(z.string(), z.number().min(1).max(10)),
})

// Projects and versions (M1)
export const ProjectStatus = z.enum(['draft', 'in_review', 'confirmed'])
export const VersionKind = z.enum(['working', 'snapshot', 'final'])
export type VersionKind = z.infer<typeof VersionKind>
export const Actor = z.enum(['system', 'user'])
export type Actor = z.infer<typeof Actor>
export const Stage = z.enum(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10'])

export const LinkRelation = z.enum([
  'addresses', 'serves', 'measured_by', 'refines', 'implemented_by', 'uses', 'delivered_by', 'depends_on', 'part_of', 'conflicts_with',
])
export type LinkRelation = z.infer<typeof LinkRelation>

/** Something a checker found that the user should look at. */
export const IssueKind = z.enum(['missing', 'ambiguous', 'conflict', 'unsupported', 'vague', 'over_scoped', 'uncovered'])
export type IssueKind = z.infer<typeof IssueKind>

/**
 * What the user can spend on the app (planning/03-data-model.md). Every field is optional.
 * Not to be confused with the project's budgets, which limit what our own AI calls may cost.
 */
export const Resources = z
  .object({
    teamSize: z.number().int().positive(),
    hoursPerWeekEach: z.number().positive(),
    deadlineWeeks: z.number().positive(),
    monthlyBudgetUsd: z.number().nonnegative(), // running cost of the finished app
    platforms: z.array(z.enum(['web', 'ios', 'android', 'desktop', 'other'])),
  })
  .partial()
export type Resources = z.infer<typeof Resources>

export const CreateProjectInput = z.object({
  title: z.string().trim().min(1).max(200),
  ideaText: z.string().trim().min(1),
  resources: Resources.optional(),
  budgetTokens: z.number().int().positive().optional(),
  budgetUsd: z.number().positive().optional(),
})
export type CreateProjectInput = z.infer<typeof CreateProjectInput>

export const UpdateProjectInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    ideaText: z.string().trim().min(1),
    status: ProjectStatus,
    budgetTokens: z.number().int().positive().nullable(),
    budgetUsd: z.number().positive().nullable(),
  })
  .partial()
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>

/** A user adds a card: always user-authored, hence CONFIRMED. */
export const CreateCardInput = z.object({
  type: CardType,
  title: z.string().trim().min(1),
  body: z.string().default(''),
})
export type CreateCardInput = z.infer<typeof CreateCardInput>

export const UpdateCardInput = z
  .object({ title: z.string().trim().min(1), body: z.string(), data: z.record(z.string(), z.unknown()) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update')
export type UpdateCardInput = z.infer<typeof UpdateCardInput>

export const CreateSnapshotInput = z.object({
  kind: z.enum(['snapshot', 'final']).default('snapshot'),
  summary: z.string().default(''),
})
