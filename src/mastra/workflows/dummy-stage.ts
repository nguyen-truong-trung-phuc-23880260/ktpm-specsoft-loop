import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { DecidedBy, DecisionAnswer, DecisionMode, DecisionStepInput } from '@/domain/schemas'
import { decisionStep } from './shared/decision-step'

/** The input every stage workflow takes (planning/04-pipeline.md). */
export const StageInput = z.object({
  projectId: z.string(),
  versionId: z.string().optional(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
})
export type StageInput = z.infer<typeof StageInput>

const DummyOutput = z.object({
  summary: z.string(),
  answer: DecisionAnswer,
  decidedBy: DecidedBy,
})

const prepare = createStep({
  id: 'prepare',
  inputSchema: StageInput,
  outputSchema: DecisionStepInput,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Preparing the question' } })
    return {
      projectId: inputData.projectId,
      versionId: inputData.versionId,
      mode: inputData.mode,
      userProfile: inputData.userProfile,
      request: {
        decisionId: 'dummy-direction',
        stage: 'dummy',
        question: 'Which direction should the dummy stage take?',
        context: 'This stage only exists to exercise the decision-point framework.',
        options: [
          { id: 'A', title: 'Algorithm', explanation: 'Focus on the optimisation algorithm.', example: 'A new mutation operator.', recommended: true },
          { id: 'B', title: 'Verifier', explanation: 'Focus on how errors are checked.', example: 'A claim-level evidence checker.', recommended: false },
          { id: 'C', title: 'Human in the loop', explanation: 'Focus on how the user steers the process.', example: 'Confirmation after every round.', recommended: false },
        ],
        allowEdit: true,
        allowOther: true,
      },
    }
  },
})

const finish = createStep({
  id: 'finish',
  inputSchema: z.object({ decisionId: z.string(), answer: DecisionAnswer, decidedBy: DecidedBy }),
  outputSchema: DummyOutput,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Applying the answer' } })
    const { answer, decidedBy } = inputData
    const detail = answer.kind === 'select' ? `option ${answer.optionId}` : answer.kind === 'edit' ? `edited option ${answer.optionId}: ${answer.text}` : `own answer: ${answer.text}`
    return { summary: `Chose ${detail} (${decidedBy})`, answer, decidedBy }
  },
})

/** A stage with one decision point. Exists to prove suspend/resume, `auto` and `simulated`; remove once S1 lands. */
export const dummyStage = createWorkflow({
  id: 'dummy-stage',
  inputSchema: StageInput,
  outputSchema: DummyOutput,
})
  .then(prepare)
  .then(decisionStep('dummy-decision'))
  .then(finish)
  .commit()
