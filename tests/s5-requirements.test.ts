import { InMemoryStore } from '@mastra/core/storage'
import { createWorkflowStateReader } from '@mastra/core/workflows'
import { afterEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import type { BatchDecisionRequest, Card, CardType, DecisionMode } from '@/domain/schemas'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { memoryStageData } from './helpers/memory-stage-data'
import { scriptedModel } from './helpers/scripted-model'
import { requirement, scriptedS45, type S45Script } from './helpers/scripted-s45'

const card = (id: string, type: CardType, title: string, over: Partial<Card> = {}): Card => ({
  id, key: id.toUpperCase(), type, title, body: `${title}.`, status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})

/** "the app must be fast", as a card the user typed in. */
const FAST = card('speed', 'quality_requirement', 'Speed', { body: 'The app must be fast.', status: 'CONFIRMED' })

function setup(script: S45Script = {}, extra: Card[] = []) {
  const store = memoryStageData({ ideaText: 'An app that helps small clinics reduce missed appointments.' })
  setDecisionLog(memoryDecisionLog().log)
  setStageData(store.data)
  store.state.cards = [
    card('f1', 'feature', 'Reminder', { data: { priority: 'must' } }),
    card('f2', 'feature', 'Reschedule', { data: { priority: 'should' } }),
    card('f3', 'feature', 'Reports', { data: { priority: 'not_now' } }),
    ...extra.map((c) => ({ ...c })),
  ]
  const agents = scriptedS45({
    requirements: (feature) => [requirement(`Handle ${feature}`, { priority: feature === 'Reminder' ? 'must' : 'should' })],
    ...script,
  })
  setModel('generator', scriptedModel(agents.respond))
  const workflow = createMastra({ storage: new InMemoryStore() }).getWorkflow('s5Requirements')
  return { store, agents, workflow }
}

type Setup = ReturnType<typeof setup>

async function start(workflow: Setup['workflow'], mode: DecisionMode) {
  const run = await workflow.createRun()
  return { run, result: await run.start({ inputData: { projectId: 'p1', mode } }) }
}

async function pending(workflow: Setup['workflow'], runId: string) {
  const step = createWorkflowStateReader((await workflow.getWorkflowRunById(runId))!).getSuspendedStep()!
  return { path: step.path, request: step.suspendPayload as BatchDecisionRequest }
}

const ofType = (s: Setup, type: CardType) => s.store.state.cards.filter((c) => c.type === type)
const criteria = (c: Card) => (c.data as { acceptanceCriteria?: unknown[] } | undefined)?.acceptanceCriteria ?? []
const featureOf = (s: Setup, c: Card) => s.store.state.links.find((l) => l.from === c.id && l.relation === 'refines')?.to

describe('S5 Requirements (scripted model, no database)', () => {
  afterEach(() => {
    resetDecisionLog()
    resetStageData()
    resetModels()
  })

  it('gives every must-have feature a requirement with acceptance criteria, one call per feature in scope', async () => {
    const s = setup()
    const { result } = await start(s.workflow, 'auto')
    expect(result.status).toBe('success')

    const requirements = ofType(s, 'requirement')
    expect(requirements.map((r) => featureOf(s, r))).toEqual(['f1', 'f2'])
    expect(requirements.every((r) => criteria(r).length > 0 && r.status === 'PROPOSED')).toBe(true)
    expect(requirements[0].body).toBe('As a receptionist, I want the app to handle "Handle Reminder", so that I do not have to call.')
    expect(ofType(s, 'quality_requirement')).toHaveLength(1)
    // Two features in scope and one call for the whole app: the postponed one is not written.
    expect(s.agents.seen.writer).toHaveLength(3)
    expect(result.status === 'success' && result.result).toMatchObject({ requirements: 2, qualityRequirements: 1, mustWithout: 0, issues: {} })
  })

  it('asks the writer again when a requirement has no acceptance criteria', async () => {
    const s = setup({ requirements: (f, attempt) => [requirement(`Handle ${f}`, { priority: 'should', ...(attempt === 1 && { acceptanceCriteria: [] }) })] })
    await start(s.workflow, 'auto')
    expect(ofType(s, 'requirement').every((r) => criteria(r).length > 0)).toBe(true)
    expect(s.agents.seen.writer.filter((p) => p.includes('complete acceptance criterion'))).toHaveLength(2)
  })

  it('shows a must-have feature it could not write for as MISSING, with an issue', async () => {
    const s = setup({ requirements: (f) => (f === 'Reminder' ? [] : [requirement('Move a visit', { priority: 'should' })]) })
    const { result } = await start(s.workflow, 'auto')
    expect(ofType(s, 'requirement').find((r) => featureOf(s, r) === 'f1')).toMatchObject({ status: 'MISSING', title: 'No requirement yet: Reminder' })
    expect(s.store.state.issues).toContainEqual(expect.objectContaining({ kind: 'missing', cardId: 'f1', status: 'open' }))
    expect(result.status === 'success' && result.result).toMatchObject({ mustWithout: 1 })
  })

  it('raises a vague issue for "the app must be fast", with measurable rewrites', async () => {
    const s = setup({}, [FAST])
    const { run, result } = await start(s.workflow, 'human')
    expect(result.status).toBe('suspended')
    expect(s.store.state.issues).toMatchObject([{ kind: 'vague', cardId: 'speed', status: 'open', description: expect.stringContaining('"fast"') }])

    const { path, request } = await pending(s.workflow, run.runId)
    expect(request.items).toHaveLength(1)
    expect(request.items[0].decisionId).toBe('s5:speed')
    // The rewrite that is just as vague was left out.
    expect(request.items[0].options.map((o) => o.prefill)).toEqual(['Every screen loads within 2 seconds on a 4G phone.', 'Every screen loads within 5 seconds.'])
    expect(request.items[0].options.filter((o) => o.recommended)).toHaveLength(1)

    const done = await run.resume({ step: path, resumeData: { answers: [{ decisionId: 's5:speed', answer: { kind: 'select', optionId: 'A' } }] } })
    expect(done.status).toBe('success')
    expect(ofType(s, 'quality_requirement').find((c) => c.id === 'speed')).toMatchObject({ status: 'CONFIRMED', body: 'Every screen loads within 2 seconds on a 4G phone.' })
    expect(s.store.state.issues[0].status).toBe('resolved')
  })

  it("never rewrites the user's card without the user: the issue stays open", async () => {
    const s = setup({}, [FAST])
    const { result } = await start(s.workflow, 'auto')
    expect(result.status).toBe('success')
    expect(ofType(s, 'quality_requirement').find((c) => c.id === 'speed')).toMatchObject({ status: 'CONFIRMED', body: 'The app must be fast.' })
    expect(s.store.state.issues).toMatchObject([{ kind: 'vague', status: 'open' }])
    // The confirmed card is kept beside the new quality requirements, and no other one is doubled by a second run.
    await start(s.workflow, 'auto')
    expect(ofType(s, 'quality_requirement')).toHaveLength(2)
    expect(ofType(s, 'requirement')).toHaveLength(2)
    expect(s.store.state.issues).toHaveLength(1)
  })

  it('rewrites a vague sentence of its own requirement, which stays PROPOSED', async () => {
    const s = setup({ requirements: (f) => [requirement(`Handle ${f}`, { priority: 'should', acceptanceCriteria: [{ given: 'a list', when: 'it opens', then: 'it loads fast' }] })] })
    await start(s.workflow, 'auto')
    const [first] = ofType(s, 'requirement')
    expect(criteria(first)).toEqual([{ given: 'a list', when: 'it opens', then: 'Every screen loads within 2 seconds on a 4G phone.' }])
    expect(first.status).toBe('PROPOSED')
  })

  it('asks whether a must requirement of a should feature is really a must', async () => {
    const s = setup({ requirements: (f) => [requirement(`Handle ${f}`)] })
    const { run } = await start(s.workflow, 'human')
    const { path, request } = await pending(s.workflow, run.runId)
    const [first, second] = ofType(s, 'requirement')
    expect(second.status).toBe('CONFLICT')
    expect(request.items.map((i) => i.decisionId)).toEqual([`s5:${second.id}`])
    await run.resume({ step: path, resumeData: { answers: [{ decisionId: `s5:${second.id}`, answer: { kind: 'select', optionId: 'A' } }] } })
    const after = ofType(s, 'requirement')
    expect((after[1].data as { priority: string }).priority).toBe('should')
    expect((after[0].data as { priority: string }).priority).toBe((first.data as { priority: string }).priority)
  })

  it('refuses to run when no feature is in scope', async () => {
    const s = setup()
    s.store.state.cards = s.store.state.cards.filter((c) => c.id === 'f3')
    const { result } = await start(s.workflow, 'auto')
    expect(result.status).toBe('failed')
  })
})
