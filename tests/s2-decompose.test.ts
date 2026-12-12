import { InMemoryStore } from '@mastra/core/storage'
import { createWorkflowStateReader } from '@mastra/core/workflows'
import { afterEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import { CORE_CARD_TYPES } from '@/domain/decompose'
import type { BatchDecisionRequest, DecisionMode } from '@/domain/schemas'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { memoryStageData } from './helpers/memory-stage-data'
import { scriptedAgents, rephrasing, ambiguityFor, type PromptCard, type Scenario } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'

const IDEA = 'I want to optimise prompts over multiple rounds to reduce hallucination when an LLM extracts information from papers.'

function setup(scenario: Scenario = {}) {
  const decisions = memoryDecisionLog()
  const store = memoryStageData({ ideaText: IDEA, rephrasing: { ...rephrasing(1), confirmed: true, attempts: 1 } })
  setDecisionLog(decisions.log)
  setStageData(store.data)
  const agents = scriptedAgents(scenario)
  setModel('generator', scriptedModel(agents.respond))
  setModel('fast', scriptedModel(agents.respond))
  const mastra = createMastra({ storage: new InMemoryStore() })
  return { decisions, store, agents, workflow: mastra.getWorkflow('s2Decompose') }
}

async function start(workflow: ReturnType<typeof setup>['workflow'], mode: DecisionMode, userProfile?: string) {
  const run = await workflow.createRun()
  const result = await run.start({ inputData: { projectId: 'p1', mode, userProfile } })
  return { run, result }
}

const card = (store: ReturnType<typeof setup>['store'], type: string) => store.state.cards.find((c) => c.type === type)!

describe('S2 Decompose (scripted model, no database)', () => {
  afterEach(() => {
    resetDecisionLog()
    resetStageData()
    resetModels()
  })

  it('produces cards of every core type, each with a status, and none CONFIRMED before the user answers', async () => {
    const { workflow, store } = setup()
    const { result } = await start(workflow, 'human')
    expect(result.status).toBe('suspended')

    const types = new Set(store.state.cards.map((c) => c.type))
    for (const t of CORE_CARD_TYPES) expect(types.has(t), `missing a ${t} card`).toBe(true)
    expect(store.state.cards.every((c) => ['PROPOSED', 'MISSING', 'AMBIGUOUS'].includes(c.status))).toBe(true)
    // Types the decomposer left out are shown as MISSING placeholders.
    expect(card(store, 'evidence')).toMatchObject({ status: 'MISSING', body: '' })
    expect(card(store, 'open_question').status).toBe('MISSING')
    expect(store.state.links).toHaveLength(2)
    expect(store.state.generatedBy).toEqual({ model: 'injected', promptVersion: '1' })
  })

  it('asks only the prioritised question ("How is hallucination defined?") and assumes the low-impact one', async () => {
    const { workflow, store, decisions } = setup()
    const { run, result } = await start(workflow, 'human')
    expect(result.status).toBe('suspended')

    const step = createWorkflowStateReader((await workflow.getWorkflowRunById(run.runId))!).getSuspendedStep()!
    const request = step.suspendPayload as BatchDecisionRequest
    expect(request.items.map((i) => i.question)).toEqual(['How is hallucination defined?'])
    expect(request.items[0].options.map((o) => o.id)).toEqual(['A', 'B', 'C'])
    expect(request.items[0].options.filter((o) => o.recommended)).toHaveLength(1)
    expect(request.items[0].options[0].prefill).toContain('defined as a claim the paper does not support')
    expect(request.assumed.map((a) => a.request.question)).toEqual(['Is there a hard deadline?'])
    // Nothing else is asked: the duplicate on the claim card, the unknown card and the one-option question were filtered out.
    expect(store.state.issues).toHaveLength(2)
    // Only the asked question is logged as pending; assumed answers are logged when the batch resolves.
    expect(decisions.rows.map((r) => r.request.decisionId)).toEqual(['s2-q-1'])
    // The checked cards show their problem on the board straight away.
    expect(card(store, 'claim').status).toBe('AMBIGUOUS')
  })

  it('the user\'s confirmed answer turns the card CONFIRMED and puts the clarified text on it', async () => {
    const { workflow, store, decisions } = setup()
    const { run, result } = await start(workflow, 'human')
    expect(result.status).toBe('suspended')
    const step = createWorkflowStateReader((await workflow.getWorkflowRunById(run.runId))!).getSuspendedStep()!

    const done = await run.resume({ step: step.path, resumeData: { answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'A' } }] } })
    expect(done.status).toBe('success')
    expect(card(store, 'claim')).toMatchObject({ status: 'CONFIRMED', body: 'Hallucination, defined as a claim the paper does not support.' })
    // The assumed question was answered with the recommended option but is not the user's decision: PROPOSED, not CONFIRMED.
    expect(card(store, 'constraint').status).toBe('PROPOSED')
    expect(store.state.issues.every((i) => i.status === 'resolved')).toBe(true)
    expect(done.status === 'success' && done.result).toMatchObject({ asked: 1, assumed: 1, merged: 1, confirmed: 1 })
    expect(decisions.rows.map((r) => [r.request.decisionId, r.decidedBy])).toEqual([
      ['s2-q-1', 'user'],
      ['s2-q-2', 'auto'],
    ])
  })

  it('an edited or own answer becomes the card text and also confirms it', async () => {
    for (const answer of [
      { kind: 'edit' as const, optionId: 'B', text: 'Hallucination means a wrong number in the extraction.' },
      { kind: 'other' as const, text: 'Hallucination means a wrong number in the extraction.' },
    ]) {
      const { workflow, store } = setup()
      const { run } = await start(workflow, 'human')
      const step = createWorkflowStateReader((await workflow.getWorkflowRunById(run.runId))!).getSuspendedStep()!
      await run.resume({ step: step.path, resumeData: { answers: [{ decisionId: 's2-q-1', answer }] } })
      expect(card(store, 'claim')).toMatchObject({ status: 'CONFIRMED', body: 'Hallucination means a wrong number in the extraction.' })
      resetDecisionLog()
      resetStageData()
      resetModels()
    }
  })

  it('auto mode finishes without asking, and the system never sets a card CONFIRMED', async () => {
    const { workflow, store, decisions } = setup()
    const { result } = await start(workflow, 'auto')
    expect(result.status).toBe('success')
    expect(store.state.cards.some((c) => c.status === 'CONFIRMED')).toBe(false)
    // The recommended reading is applied as an assumption.
    expect(card(store, 'claim')).toMatchObject({ status: 'PROPOSED', body: 'Hallucination, defined as a claim the paper does not support.' })
    expect(decisions.rows.every((r) => r.decidedBy === 'auto')).toBe(true)
  })

  it('simulated mode: the simulated user answers the batch from its profile, and also never confirms', async () => {
    const { workflow, store, agents, decisions } = setup({
      simulate: () => ({ answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'B' } }] }),
    })
    const { result } = await start(workflow, 'simulated', 'Hallucination means wrong facts.')
    expect(result.status).toBe('success')
    expect(agents.calls.simulated[0]).toContain('Hallucination means wrong facts.')
    expect(agents.calls.simulated[0]).toContain('How is hallucination defined?')
    expect(card(store, 'claim')).toMatchObject({ status: 'PROPOSED', body: 'Hallucination, defined as a factually wrong statement.' })
    expect(decisions.rows.find((r) => r.request.decisionId === 's2-q-1')?.decidedBy).toBe('simulated-user')
  })

  it('simulated mode repairs a skipped or invented answer instead of failing', async () => {
    const { workflow, store } = setup({ simulate: () => ({ answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'Z' } }] }) })
    const { result } = await start(workflow, 'simulated')
    expect(result.status).toBe('success')
    expect(card(store, 'claim').body).toContain('defined as a claim the paper does not support') // the recommended option
  })

  it('never blocks on more than 5 questions: the rest are assumed', async () => {
    const ambiguity = (cards: PromptCard[]) => ({
      issues: cards
        .filter((c) => c.type !== 'constraint')
        .slice(0, 7)
        .flatMap((c) => ambiguityFor(cards).issues.slice(0, 1).map((i) => ({ ...i, cardId: c.id, affectedCardIds: [], question: `About ${c.title}?`, uncertainty: 0.9 }))),
    })
    const { workflow, agents } = setup({ ambiguity })
    const { run, result } = await start(workflow, 'human')
    expect(result.status).toBe('suspended')
    const request = createWorkflowStateReader((await workflow.getWorkflowRunById(run.runId))!).getSuspendedStep()!.suspendPayload as BatchDecisionRequest
    expect(request.items).toHaveLength(5)
    expect(request.assumed.length).toBeGreaterThan(0)
    expect(agents.calls.ambiguity).toHaveLength(1)
  })

  it('finishes without a pause when nothing needs asking', async () => {
    const { workflow, store } = setup({ ambiguity: () => ({ issues: [] }) })
    const { result } = await start(workflow, 'human')
    expect(result.status).toBe('success')
    expect(result.status === 'success' && result.result).toMatchObject({ asked: 0, assumed: 0 })
    expect(store.state.cards.some((c) => c.status === 'CONFIRMED')).toBe(false) // the user has confirmed nothing yet
  })

  it('a re-run keeps the cards the user confirmed', async () => {
    const { workflow, store } = setup()
    const first = await start(workflow, 'human')
    const step = createWorkflowStateReader((await workflow.getWorkflowRunById(first.run.runId))!).getSuspendedStep()!
    await first.run.resume({ step: step.path, resumeData: { answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'A' } }] } })
    const confirmedId = card(store, 'claim').id

    await start(workflow, 'auto')
    expect(store.state.cards.find((c) => c.id === confirmedId)).toMatchObject({ status: 'CONFIRMED' })
  })

  it('sends the confirmed rephrasing and the idea to the decomposer', async () => {
    const { workflow, agents } = setup()
    await start(workflow, 'auto')
    expect(agents.calls.decomposer[0]).toContain(IDEA)
    expect(agents.calls.decomposer[0]).toContain('confirmed by the user')
    expect(agents.calls.decomposer[0]).toContain('hallucination: A claim the source paper does not support.')
  })
})
