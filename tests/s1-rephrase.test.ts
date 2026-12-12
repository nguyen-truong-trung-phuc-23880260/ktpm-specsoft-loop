import { InMemoryStore } from '@mastra/core/storage'
import { createWorkflowStateReader } from '@mastra/core/workflows'
import { afterEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import type { DecisionAnswer, DecisionMode } from '@/domain/schemas'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { memoryStageData } from './helpers/memory-stage-data'
import { scriptedAgents, type Scenario } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'

const IDEA = 'I want to optimise prompts over multiple rounds to reduce hallucination when an LLM extracts information from papers.'

function setup(scenario: Scenario = {}) {
  const decisions = memoryDecisionLog()
  const store = memoryStageData({ ideaText: IDEA })
  setDecisionLog(decisions.log)
  setStageData(store.data)
  const agents = scriptedAgents(scenario)
  setModel('generator', scriptedModel(agents.respond))
  setModel('fast', scriptedModel(agents.respond)) // the simulated user
  const mastra = createMastra({ storage: new InMemoryStore() })
  return { decisions, store, agents, workflow: mastra.getWorkflow('s1Rephrase') }
}

async function start(workflow: ReturnType<typeof setup>['workflow'], mode: DecisionMode, userProfile?: string) {
  const run = await workflow.createRun()
  const result = await run.start({ inputData: { projectId: 'p1', mode, userProfile } })
  return { run, result }
}

/** Answers each pending confirmation in turn; returns the final result. */
async function answerAll(workflow: ReturnType<typeof setup>['workflow'], run: Awaited<ReturnType<typeof start>>['run'], first: Awaited<ReturnType<typeof start>>['result'], answers: DecisionAnswer[]) {
  let result = first
  for (const answer of answers) {
    expect(result.status).toBe('suspended')
    const step = createWorkflowStateReader((await workflow.getWorkflowRunById(run.runId))!).getSuspendedStep()!
    expect(step.path).toEqual(['rephrase-round', 'confirm-rephrase']) // suspended inside the loop body
    result = await run.resume({ step: step.path, resumeData: answer })
  }
  return result
}

const select = (optionId: string): DecisionAnswer => ({ kind: 'select', optionId })

describe('S1 Rephrase: the confirm loop (scripted model, no database)', () => {
  afterEach(() => {
    resetDecisionLog()
    resetStageData()
    resetModels()
  })

  it('confirms on the first round when the user picks "Yes"', async () => {
    const { workflow, store, decisions, agents } = setup()
    const { run, result } = await start(workflow, 'human')
    expect(result.status).toBe('suspended')
    // The draft is saved before the user is asked, so a reload shows it.
    expect(store.state.rephrasing).toMatchObject({ confirmed: false, attempts: 1 })

    const done = await answerAll(workflow, run, result, [select('A')])
    expect(done.status).toBe('success')
    expect(done.status === 'success' && done.result).toMatchObject({ confirmed: true, attempts: 1 })
    expect(store.state.rephrasing).toMatchObject({ confirmed: true, attempts: 1 })
    expect(agents.calls.rephraser).toHaveLength(1)
    expect(decisions.rows).toHaveLength(1)
    expect(decisions.rows[0]).toMatchObject({ decidedBy: 'user', request: { decisionId: 's1-confirm-1' } })
  })

  it('drops concept-diagram edges to components that do not exist', async () => {
    const { workflow, store } = setup()
    const { run, result } = await start(workflow, 'human')
    await answerAll(workflow, run, result, [select('A')])
    expect(store.state.rephrasing!.flow).toEqual([{ from: 'verifier', to: 'optimizer', label: 'feeds errors to' }])
  })

  it('"Show a different rephrasing" loops: the next round sees the previous rephrasing and asks again', async () => {
    const { workflow, store, agents, decisions } = setup()
    const { run, result } = await start(workflow, 'human')
    const done = await answerAll(workflow, run, result, [select('B'), select('A')])

    expect(done.status).toBe('success')
    expect(done.status === 'success' && done.result).toMatchObject({ confirmed: true, attempts: 2 })
    expect(agents.calls.rephraser).toHaveLength(2)
    const second = agents.calls.rephraser[1]
    expect(second).toContain('Version 1: a method') // the previous rephrasing
    expect(second).toContain('different rephrasing') // the feedback
    expect(second).toContain('rephrasing number 2')
    expect(store.state.rephrasing!.plainLanguage).toContain('Version 2')
    expect(decisions.rows.map((r) => r.request.decisionId)).toEqual(['s1-confirm-1', 's1-confirm-2']) // each round is kept in the history
  })

  it('an edited rephrasing goes into the next round as the user\'s own words, and still needs confirming', async () => {
    const { workflow, agents } = setup()
    const { run, result } = await start(workflow, 'human')
    const done = await answerAll(workflow, run, result, [{ kind: 'edit', optionId: 'A', text: 'Only papers in NLP, and only methods sections.' }, select('A')])
    expect(done.status).toBe('success')
    expect(agents.calls.rephraser[1]).toContain('Only papers in NLP, and only methods sections.')
    expect(agents.calls.rephraser).toHaveLength(2)
  })

  it('an "Other" answer is passed on as the user\'s interpretation', async () => {
    const { workflow, agents } = setup()
    const { run, result } = await start(workflow, 'human')
    await answerAll(workflow, run, result, [{ kind: 'other', text: 'I really mean a benchmark, not a method.' }, select('A')])
    expect(agents.calls.rephraser[1]).toContain('own interpretation')
    expect(agents.calls.rephraser[1]).toContain('I really mean a benchmark, not a method.')
  })

  it('stops after 5 rounds without confirmation and keeps the last rephrasing, marked unconfirmed', async () => {
    const { workflow, store, agents, decisions } = setup()
    const { run, result } = await start(workflow, 'human')
    const done = await answerAll(workflow, run, result, [select('B'), select('B'), select('B'), select('B'), select('B')])

    expect(done.status).toBe('success')
    expect(done.status === 'success' && done.result).toMatchObject({ confirmed: false, attempts: 5 })
    expect(agents.calls.rephraser).toHaveLength(5)
    expect(decisions.rows).toHaveLength(5)
    expect(store.state.rephrasing).toMatchObject({ confirmed: false, attempts: 5 })
    expect(store.state.rephrasing!.plainLanguage).toContain('Version 5')
  })

  it('auto mode confirms the recommended option in one round without asking', async () => {
    const { workflow, decisions } = setup()
    const { result } = await start(workflow, 'auto')
    expect(result.status).toBe('success')
    expect(result.status === 'success' && result.result).toMatchObject({ confirmed: true, attempts: 1 })
    expect(decisions.rows[0]).toMatchObject({ decidedBy: 'auto', answer: { kind: 'select', optionId: 'A' } })
  })

  it('simulated mode: the simulated user can ask for another version, then confirm', async () => {
    const { workflow, agents, decisions } = setup({
      simulate: (user) => (user.includes('s1-confirm-1') ? { kind: 'select', optionId: 'B' } : { kind: 'select', optionId: 'A' }),
    })
    const { result } = await start(workflow, 'simulated', 'The user wants a concrete example first.')
    expect(result.status).toBe('success')
    expect(result.status === 'success' && result.result).toMatchObject({ confirmed: true, attempts: 2 })
    expect(agents.calls.simulated[0]).toContain('concrete example first')
    expect(decisions.rows.map((r) => r.decidedBy)).toEqual(['simulated-user', 'simulated-user'])
  })

  it('a simulated user that never confirms is stopped by the round limit', async () => {
    const { workflow, agents } = setup({ simulate: () => ({ kind: 'select', optionId: 'B' }) })
    const { result } = await start(workflow, 'simulated')
    expect(result.status).toBe('success')
    expect(result.status === 'success' && result.result).toMatchObject({ confirmed: false, attempts: 5 })
    expect(agents.calls.rephraser).toHaveLength(5)
  })

  it('records the tokens each agent call used', async () => {
    const { workflow, store } = setup()
    await start(workflow, 'auto')
    expect(store.state.usage).toEqual([{ projectId: 'p1', stage: 's1', model: 'injected', inputTokens: 10, outputTokens: 10, latencyMs: expect.any(Number) }])
  })
})
