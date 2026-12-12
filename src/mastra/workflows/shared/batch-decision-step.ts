import { createStep } from '@mastra/core/workflows'
import { autoBatchAnswer, resolveBatch, sanitizeSimulatedBatch } from '@/domain/decisions'
import {
  BatchDecisionAnswer,
  BatchDecisionRequest,
  BatchDecisionResult,
  BatchDecisionStepInput,
  type DecisionRequest,
} from '@/domain/schemas'
import { simulatedUser } from '../../agents/simulated-user'
import { decisionLog } from './decision-log'

/**
 * Several questions on one screen (planning/04-pipeline.md, "Batching questions").
 *
 * Questions in `items` need an answer: `human` suspends once for all of them, `auto` takes the
 * recommended options, `simulated` lets the simulated user answer each. Questions in `assumed`
 * were already answered by the system; the user may change them but is never blocked on them.
 * With no `items` the step finishes at once. Every question is logged as its own decision row.
 */
export function batchDecisionStep(id: string) {
  return createStep({
    id,
    inputSchema: BatchDecisionStepInput,
    suspendSchema: BatchDecisionRequest,
    resumeSchema: BatchDecisionAnswer,
    outputSchema: BatchDecisionResult,
    execute: async ({ inputData, resumeData, suspend, runId }) => {
      const { projectId, versionId, request, mode, userProfile } = inputData
      const log = decisionLog()
      const ctx = (item: DecisionRequest) => ({ projectId, versionId, stage: request.stage, runId, request: item })
      const questions = new Map<string, DecisionRequest>()
      for (const item of request.items) questions.set(item.decisionId, item)
      for (const a of request.assumed) questions.set(a.request.decisionId, a.request)

      async function finish(answer: BatchDecisionAnswer, decidedBy: 'user' | 'auto' | 'simulated-user') {
        const answers = resolveBatch(request, answer, decidedBy)
        for (const a of answers) await log.answer({ ...ctx(questions.get(a.decisionId)!), answer: a.answer, decidedBy: a.decidedBy })
        return { decisionId: request.decisionId, answers }
      }

      if (resumeData) return finish(resumeData, 'user')
      if (request.items.length === 0) return finish({ answers: [] }, 'auto')

      if (mode === 'human') {
        for (const item of request.items) await log.open(ctx(item))
        return await suspend(request) // snapshot saved; the run waits for all the answers
      }
      if (mode === 'auto') return finish(autoBatchAnswer(request), 'auto')

      const res = await simulatedUser.generate(
        `Profile of the user:\n${userProfile ?? '(none given: choose the most sensible options)'}\n\nA batch of decisions. Answer every question in "items":\n${JSON.stringify(
          { title: request.title, context: request.context, items: request.items },
          null,
          2,
        )}`,
        { structuredOutput: { schema: BatchDecisionAnswer } },
      )
      return finish(sanitizeSimulatedBatch(request, res.object), 'simulated-user')
    },
  })
}
