import { InMemoryStore } from '@mastra/core/storage'
import { createWorkflowStateReader } from '@mastra/core/workflows'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { scriptedModel } from './helpers/scripted-model'

// The dummy stage has one decision: options A (recommended), B, C.
async function startDummy(mode: 'human' | 'auto' | 'simulated', userProfile?: string) {
  const mastra = createMastra({ storage: new InMemoryStore() })
  const workflow = mastra.getWorkflow('dummyStage')
  const run = await workflow.createRun()
  const result = await run.start({ inputData: { projectId: 'p1', mode, userProfile } })
  return { workflow, run, result }
}

describe('decisionStep (no database)', () => {
  let rows: ReturnType<typeof memoryDecisionLog>['rows']
  beforeEach(() => {
    const mem = memoryDecisionLog()
    rows = mem.rows
    setDecisionLog(mem.log)
  })
  afterEach(() => {
    resetDecisionLog()
    resetModels()
  })

  it('human mode suspends with the request, logs it as pending, and resumes with the answer', async () => {
    const { workflow, run, result } = await startDummy('human')
    expect(result.status).toBe('suspended')
    expect(rows).toHaveLength(1)
    expect(rows[0].answer).toBeUndefined() // pending

    const state = await workflow.getWorkflowRunById(run.runId)
    const step = createWorkflowStateReader(state!).getSuspendedStep()!
    expect(step.suspendPayload).toMatchObject({ decisionId: 'dummy-direction', question: expect.any(String) })

    const resumed = await run.resume({ step: step.path, resumeData: { kind: 'edit', optionId: 'B', text: 'claim-level verifier' } })
    expect(resumed.status).toBe('success')
    expect(rows).toHaveLength(1) // the same row is answered, not duplicated
    expect(rows[0]).toMatchObject({ answer: { kind: 'edit', optionId: 'B' }, decidedBy: 'user' })
  })

  it('auto mode picks the recommended option without suspending', async () => {
    const { result } = await startDummy('auto')
    expect(result.status).toBe('success')
    expect(rows[0]).toMatchObject({ answer: { kind: 'select', optionId: 'A' }, decidedBy: 'auto' })
  })

  it('simulated mode lets the simulated user answer from the hidden profile', async () => {
    let prompt = ''
    setModel('fast', scriptedModel((p) => {
      prompt = p
      return { kind: 'select', optionId: 'C' }
    }))
    const { result } = await startDummy('simulated', 'I care most about the human-in-the-loop design.')
    expect(result.status).toBe('success')
    expect(prompt).toContain('human-in-the-loop design') // the profile reaches the agent
    expect(prompt).toContain('dummy-direction') // and so does the decision
    expect(rows[0]).toMatchObject({ answer: { kind: 'select', optionId: 'C' }, decidedBy: 'simulated-user' })
  })

  it('simulated mode falls back to the auto answer when the simulated user invents an option', async () => {
    setModel('fast', scriptedModel(() => ({ kind: 'select', optionId: 'Z' })))
    const { result } = await startDummy('simulated')
    expect(result.status).toBe('success')
    expect(rows[0].answer).toEqual({ kind: 'select', optionId: 'A' })
    expect(rows[0].decidedBy).toBe('simulated-user')
  })
})
