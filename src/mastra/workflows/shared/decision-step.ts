import { createStep } from '@mastra/core/workflows'
import { autoAnswer, sanitizeSimulatedAnswer } from '@/domain/decisions'
import { DecisionAnswer, DecisionRequest, DecisionResult, DecisionStepInput } from '@/domain/schemas'
import { simulatedUser } from '../../agents/simulated-user'
import { decisionLog } from './decision-log'

/**
 * The decision-point step used by every stage (planning/04-pipeline.md).
 *
 * - `human`: record the request, then suspend with it; the answer arrives as `resumeData`.
 * - `auto`: take the recommended option.
 * - `simulated`: a simulated-user agent answers from a hidden profile.
 *
 * Every request and answer is also written to the `decisions` table, so the decision
 * history does not depend on Mastra internals.
 */
export function decisionStep(id: string) {
  return createStep({
    id,
    inputSchema: DecisionStepInput,
    suspendSchema: DecisionRequest,
    resumeSchema: DecisionAnswer,
    outputSchema: DecisionResult,
    execute: async ({ inputData, resumeData, suspend, runId }) => {
      const { projectId, versionId, request, mode, userProfile } = inputData
      const ctx = { projectId, versionId, stage: request.stage, runId, request }
      const log = decisionLog()

      // Resumed: the user answered while the run was suspended.
      if (resumeData) {
        await log.answer({ ...ctx, answer: resumeData, decidedBy: 'user' })
        return { decisionId: request.decisionId, answer: resumeData, decidedBy: 'user' as const }
      }

      if (mode === 'human') {
        await log.open(ctx)
        return await suspend(request) // snapshot saved; the run waits for the answer
      }

      if (mode === 'auto') {
        const answer = autoAnswer(request)
        await log.answer({ ...ctx, answer, decidedBy: 'auto' })
        return { decisionId: request.decisionId, answer, decidedBy: 'auto' as const }
      }

      const res = await simulatedUser.generate(
        `Profile of the user:\n${userProfile ?? '(none given: choose the most sensible option)'}\n\nDecision:\n${JSON.stringify(request, null, 2)}`,
        { structuredOutput: { schema: DecisionAnswer } },
      )
      const answer = sanitizeSimulatedAnswer(request, res.object)
      await log.answer({ ...ctx, answer, decidedBy: 'simulated-user' })
      return { decisionId: request.decisionId, answer, decidedBy: 'simulated-user' as const }
    },
  })
}
