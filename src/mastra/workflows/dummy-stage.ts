import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { DecidedBy, DecisionAnswer, DecisionStepInput } from '@/domain/schemas'
import { decisionStep } from './shared/decision-step'
import { StageInput } from './shared/stage-input'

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
          { id: 'A', title: 'Text messages', explanation: 'Remind patients by SMS.', example: 'A message the day before the visit.', recommended: true },
          { id: 'B', title: 'Email', explanation: 'Remind patients by email.', example: 'An email with a link to cancel.', recommended: false },
          { id: 'C', title: 'Phone calls', explanation: 'The receptionist calls, helped by a list.', example: 'A list of tomorrow\'s patients to ring.', recommended: false },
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
