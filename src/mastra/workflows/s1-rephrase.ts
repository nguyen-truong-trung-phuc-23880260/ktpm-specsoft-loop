import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import {
  MAX_REPHRASE_ATTEMPTS,
  Rephrasing,
  confirmRequest,
  interpretConfirmation,
  tidyRephrasing,
} from '@/domain/rephrase'
import { DecisionMode, DecisionResult, DecisionStepInput } from '@/domain/schemas'
import { rephraser } from '../agents/rephraser'
import { callAgent } from './shared/call-agent'
import { decisionStep } from './shared/decision-step'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's1'

/** State handed from one round of the confirm loop to the next. */
const RoundState = z.object({
  projectId: z.string(),
  versionId: z.string().optional(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  idea: z.string(),
  /** Rounds asked so far. */
  attempt: z.number().int(),
  /** What the user said about the last rephrasing. */
  feedback: z.string().optional(),
  rephrasing: Rephrasing.optional(),
  confirmed: z.boolean(),
})
type RoundState = z.infer<typeof RoundState>

export const S1Output = z.object({
  confirmed: z.boolean(),
  attempts: z.number().int(),
  rephrasing: Rephrasing,
})

const loadIdea = createStep({
  id: 'load-idea',
  inputSchema: StageInput,
  outputSchema: RoundState,
  execute: async ({ inputData, writer }) => {
    const project = await stageData().loadContext(inputData.projectId)
    await writer?.custom({ type: 'data-progress', data: { message: 'Reading your idea' } })
    return {
      projectId: inputData.projectId,
      versionId: inputData.versionId ?? project.workingVersionId,
      mode: inputData.mode,
      userProfile: inputData.userProfile,
      idea: project.ideaText,
      attempt: 0,
      confirmed: false,
    }
  },
})

function rephrasePrompt(state: RoundState): string {
  const parts = [`The user's idea:\n${state.idea}`]
  if (state.rephrasing) parts.push(`Your previous rephrasing (version ${state.attempt}):\n${JSON.stringify(state.rephrasing, null, 2)}`)
  if (state.feedback) parts.push(`The user's feedback on it:\n${state.feedback}`)
  parts.push(`This is rephrasing number ${state.attempt + 1}.`)
  return parts.join('\n\n')
}

const rephrase = createStep({
  id: 'rephrase',
  inputSchema: RoundState,
  outputSchema: RoundState,
  execute: async ({ inputData, writer }) => {
    const round = inputData.attempt + 1
    await writer?.custom({ type: 'data-progress', data: { message: round === 1 ? 'Rephrasing your idea' : `Rephrasing again (version ${round})` } })
    const rephrasing = tidyRephrasing(
      await callAgent(rephraser, {
        role: 'generator',
        prompt: rephrasePrompt(inputData),
        schema: Rephrasing,
        projectId: inputData.projectId,
        stage: STAGE,
      }),
    )
    // Saved every round, so the page shows the current draft even after a reload or a restart.
    await stageData().saveRephrasing(inputData.projectId, { ...rephrasing, confirmed: false, attempts: round })
    return { ...inputData, attempt: round, rephrasing, confirmed: false, feedback: undefined }
  },
})

const interpret = createStep({
  id: 'interpret-answer',
  inputSchema: DecisionResult,
  outputSchema: RoundState,
  execute: async ({ inputData, getStepResult }) => {
    const state = getStepResult(rephrase)
    const { confirmed, feedback } = interpretConfirmation(inputData.answer)
    return { ...state, confirmed, feedback }
  },
})

/** One round: rephrase, ask "did I understand?", turn the answer into feedback. Used as the body of the loop. */
const rephraseRound = createWorkflow({ id: 'rephrase-round', inputSchema: RoundState, outputSchema: RoundState })
  .then(rephrase)
  .map(async ({ inputData }): Promise<DecisionStepInput> => {
    const { rephrasing, attempt, projectId, versionId, mode, userProfile } = inputData
    return { projectId, versionId, mode, userProfile, request: confirmRequest(rephrasing!, attempt) }
  })
  .then(decisionStep('confirm-rephrase'))
  .then(interpret)
  .commit()

const finalize = createStep({
  id: 'save-rephrasing',
  inputSchema: RoundState,
  outputSchema: S1Output,
  execute: async ({ inputData, writer }) => {
    const rephrasing = inputData.rephrasing!
    await stageData().saveRephrasing(inputData.projectId, { ...rephrasing, confirmed: inputData.confirmed, attempts: inputData.attempt })
    await writer?.custom({
      type: 'data-progress',
      data: { message: inputData.confirmed ? 'Rephrasing confirmed' : `Not confirmed after ${inputData.attempt} versions; keeping the last one` },
    })
    return { confirmed: inputData.confirmed, attempts: inputData.attempt, rephrasing }
  },
})

/**
 * S1 Rephrase: say the idea back in plain language until the user confirms it (at most 5 rounds).
 * A user who never confirms ends the stage with `confirmed: false`; S2 still runs on the last version.
 */
export const s1Rephrase = createWorkflow({ id: 's1-rephrase', inputSchema: StageInput, outputSchema: S1Output })
  .then(loadIdea)
  .dountil(rephraseRound, async ({ inputData }) => inputData.confirmed || inputData.attempt >= MAX_REPHRASE_ATTEMPTS)
  .then(finalize)
  .commit()
