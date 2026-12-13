import { z } from 'zod'
import { createProject } from '@/db/repo/projects'
import { listDecisions } from '@/db/repo/decisions'
import { db } from '@/db/client'
import { autoAnswer } from '@/domain/decisions'
import { DecisionAnswer, DecisionMode, DecisionRequest, Resources } from '@/domain/schemas'

/** What every evaluated pipeline takes and returns, so one experiment runner serves them all. */

export const VariantInput = z.object({
  idea: z.string().min(1),
  resources: Resources.optional(),
  /** `human` is refused: nothing could answer. */
  mode: DecisionMode.default('simulated'),
  userProfile: z.string().optional(),
})
export type VariantInput = z.infer<typeof VariantInput>

export const VariantOutput = z.object({
  variant: z.string(),
  projectId: z.string(),
  /** False when a stage failed: the spec is then only what had been made by then. */
  completed: z.boolean(),
  error: z.string().optional(),
  title: z.string(),
  /** The specification as text, without who decided what: what every variant is scored on. */
  markdown: z.string(),
  /** The structured spec, as in the JSON export. The baselines write text only. */
  spec: z.unknown().nullable(),
  usage: z.object({
    wallMs: z.number(),
    calls: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    byModel: z.array(z.object({ model: z.string(), inputTokens: z.number(), outputTokens: z.number() })),
    /** Tokens of each stage, to compare what a revision round costs. */
    byStage: z.record(z.string(), z.number()),
  }),
  /** Questions the simulated user answered, ones the system assumed, and answers that differ from the recommendation. */
  questions: z.object({ asked: z.number(), assumed: z.number(), changed: z.number() }),
  /** The last judge round; null when no judge was asked. */
  judging: z
    .object({
      judges: z.number(),
      findings: z.number(),
      major: z.number(),
      meanScore: z.number().nullable(),
      consensus: z.number(),
      disagreements: z.number(),
    })
    .nullable(),
})
export type VariantOutput = z.infer<typeof VariantOutput>

/** Who the projects of evaluation runs belong to. */
export const EVAL_USER = 'eval'

export function createEvalProject(variant: string, input: VariantInput) {
  return createProject(EVAL_USER, {
    title: `${variant}: ${input.idea.slice(0, 80)}`,
    ideaText: input.idea,
    resources: input.resources,
  })
}

export async function usageOf(projectId: string, startedAt: number): Promise<VariantOutput['usage']> {
  const rows = await db().usageEvent.findMany({ where: { projectId } })
  const byModel = new Map<string, { model: string; inputTokens: number; outputTokens: number }>()
  const byStage: Record<string, number> = {}
  for (const row of rows) {
    const model = byModel.get(row.model) ?? { model: row.model, inputTokens: 0, outputTokens: 0 }
    model.inputTokens += row.inputTokens
    model.outputTokens += row.outputTokens
    byModel.set(row.model, model)
    byStage[row.stage] = (byStage[row.stage] ?? 0) + row.inputTokens + row.outputTokens
  }
  const models = [...byModel.values()]
  return {
    wallMs: Date.now() - startedAt,
    calls: rows.length,
    inputTokens: models.reduce((n, m) => n + m.inputTokens, 0),
    outputTokens: models.reduce((n, m) => n + m.outputTokens, 0),
    byModel: models,
    byStage,
  }
}

export async function questionsOf(projectId: string): Promise<VariantOutput['questions']> {
  const questions = { asked: 0, assumed: 0, changed: 0 }
  for (const row of await listDecisions(projectId)) {
    if (row.decidedBy === 'auto') questions.assumed++
    if (row.decidedBy !== 'simulated-user') continue
    questions.asked++
    const request = DecisionRequest.safeParse(row.request)
    const answer = DecisionAnswer.safeParse(row.answer)
    if (!request.success || !answer.success) continue
    const recommended = autoAnswer(request.data)
    if (answer.data.kind !== 'select' || recommended.kind !== 'select' || answer.data.optionId !== recommended.optionId) questions.changed++
  }
  return questions
}
