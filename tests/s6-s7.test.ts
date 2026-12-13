import { InMemoryStore } from '@mastra/core/storage'
import { createWorkflowStateReader } from '@mastra/core/workflows'
import { afterEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import type { BatchDecisionRequest, Card, CardType, DecisionMode, Resources } from '@/domain/schemas'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { resetResearchStore, setResearchStore } from '@/research/store'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { memoryResearch } from './helpers/memory-research'
import { memoryStageData } from './helpers/memory-stage-data'
import { scriptedModel } from './helpers/scripted-model'
import { design, plan, scriptedS67, type S67Script } from './helpers/scripted-s67'

const card = (id: string, type: CardType, title: string, data?: unknown): Card => ({
  id, key: id.toUpperCase(), type, title, body: `${title}.`, data, status: 'PROPOSED', stale: false, sourceIds: [],
})
const requirement = (priority: string) => ({
  story: { role: 'receptionist', want: 'reminders', benefit: 'fewer calls' },
  priority,
  acceptanceCriteria: [{ given: 'a visit', when: 'it is due', then: '1 message is sent' }],
  edgeCases: [],
})

/** The resources of the example: 2 people, 15 h a week, 10 weeks, $50 a month. */
const EXAMPLE: Resources = { teamSize: 2, hoursPerWeekEach: 15, deadlineWeeks: 10, monthlyBudgetUsd: 50 }

function setup(script: S67Script = {}, resources: Resources = EXAMPLE) {
  const store = memoryStageData({ ideaText: 'An app that helps small clinics reduce missed appointments.', resources })
  setDecisionLog(memoryDecisionLog().log)
  setStageData(store.data)
  setResearchStore(memoryResearch().store)
  store.state.cards = [
    card('f1', 'feature', 'Reminder', { priority: 'must' }),
    card('f2', 'feature', 'Reschedule', { priority: 'should' }),
    card('f3', 'feature', 'Reports', { priority: 'could' }),
    card('r1', 'requirement', 'Send reminder', requirement('must')),
    card('r2', 'requirement', 'Move visit', requirement('should')),
    card('r3', 'requirement', 'Monthly report', requirement('could')),
    card('q1', 'quality_requirement', 'Privacy', { category: 'privacy', target: '0 records readable signed out', howVerified: 'try' }),
  ]
  store.state.links = [1, 2, 3].map((i) => ({ from: `r${i}`, to: `f${i}`, relation: 'refines' }))
  const agents = scriptedS67(script)
  setModel('generator', scriptedModel(agents.respond))
  setModel('verifier', scriptedModel(agents.respond))
  const mastra = createMastra({ storage: new InMemoryStore() })
  return { store, agents, mastra }
}

type Setup = ReturnType<typeof setup>
const ofType = (s: Setup, type: CardType) => s.store.state.cards.filter((c) => c.type === type)
const uncovered = (s: Setup) => s.store.state.issues.filter((i) => i.status === 'open' && i.kind === 'uncovered')

async function start(s: Setup, key: 's6Design' | 's7Plan', mode: DecisionMode) {
  const workflow = s.mastra.getWorkflow(key)
  const run = await workflow.createRun()
  return { run, workflow, result: await run.start({ inputData: { projectId: 'p1', mode } }) }
}

async function pending(workflow: ReturnType<Setup['mastra']['getWorkflow']>, runId: string) {
  const step = createWorkflowStateReader((await workflow.getWorkflowRunById(runId))!).getSuspendedStep()!
  return { path: step.path, request: step.suspendPayload as BatchDecisionRequest }
}

afterEach(() => {
  resetDecisionLog()
  resetStageData()
  resetResearchStore()
  resetModels()
})

describe('S6 Technical design (scripted model, no database)', () => {
  it('records the technology choice and a design that covers every requirement', async () => {
    const s = setup()
    const { result } = await start(s, 's6Design', 'auto')
    expect(result.status).toBe('success')
    expect(ofType(s, 'tech_choice')).toMatchObject([{ title: 'Database: PostgreSQL', status: 'PROPOSED', data: { area: 'Database', chosen: 'PostgreSQL' } }])
    // A reason from general knowledge has no check, so it is not shown as a fact.
    expect((ofType(s, 'tech_choice')[0].data as { reasons: unknown[] }).reasons).toEqual([
      { text: 'It is free to use.', checkIds: [] },
      { text: 'Most hosts offer it.', checkIds: [] },
    ])
    expect([ofType(s, 'component').length, ofType(s, 'entity').length, ofType(s, 'endpoint').length, ofType(s, 'screen').length]).toEqual([1, 1, 1, 1])
    expect(uncovered(s)).toEqual([])
    expect(result.status === 'success' && result.result).toMatchObject({ repaired: false, violations: 0 })
  })

  it("asks for the technology, and keeps the user's choice confirmed", async () => {
    const s = setup()
    const { run, workflow, result } = await start(s, 's6Design', 'human')
    expect(result.status).toBe('suspended')
    const { path, request } = await pending(workflow, run.runId)
    expect(request.items).toHaveLength(1)
    const done = await run.resume({ step: path, resumeData: { answers: [{ decisionId: request.items[0].decisionId, answer: { kind: 'select', optionId: 'B' } }] } })
    expect(done.status).toBe('success')
    expect(ofType(s, 'tech_choice')).toMatchObject([{ title: 'Database: SQLite', status: 'CONFIRMED' }])
    expect(s.agents.seen.designer[0]).toContain('Database: SQLite')
    // A second run does not ask about what is decided.
    await start(s, 's6Design', 'auto')
    expect(ofType(s, 'tech_choice')).toHaveLength(1)
    expect(ofType(s, 'component')).toHaveLength(1)
  })

  it('shows the designer its violations once, and keeps what stays as an issue', async () => {
    const s = setup({ design: (requirements, tech) => ({ ...design(requirements, tech), components: [], endpoints: [], screens: [] }) })
    const { result } = await start(s, 's6Design', 'auto')
    expect(result.status).toBe('success')
    expect(s.agents.seen.designer).toHaveLength(2)
    expect(s.agents.seen.designer[1]).toContain('Nothing in the design implements the must-have requirement')
    expect(uncovered(s).map((i) => i.cardId)).toEqual(expect.arrayContaining(['r1', 'q1']))
  })

  it('takes the repaired design', async () => {
    const s = setup({ design: (requirements, tech, attempt) => (attempt === 1 ? { ...design(requirements, tech), components: [] } : design(requirements, tech)) })
    const { result } = await start(s, 's6Design', 'auto')
    expect(result.status === 'success' && result.result).toMatchObject({ repaired: true, violations: 0 })
    expect(ofType(s, 'component')).toHaveLength(1)
  })
})

describe('S7 Plan and feasibility (scripted model, no database)', () => {
  async function designed(script: S67Script = {}, resources: Resources = EXAMPLE) {
    const s = setup(script, resources)
    await start(s, 's6Design', 'auto')
    return s
  }

  it('gives the example configuration a verdict without asking', async () => {
    const s = await designed({ hours: 12 })
    const { result } = await start(s, 's7Plan', 'human')
    expect(result.status).toBe('success')
    expect(result.status === 'success' && result.result).toMatchObject({ verdict: 'fits', tasks: 4, milestones: 1, offered: 0, monthlyCostUsd: 10 })
    expect(s.store.state.feasibility).toMatchObject({ estimate: { verdict: 'fits', money: { verdict: 'fits' } }, inputs: { costs: [{ source: 'assumed' }] } })
  })

  it('flags an oversized plan and offers smaller ones with numbers from the estimator', async () => {
    const s = await designed({ hours: 70 })
    const { run, workflow, result } = await start(s, 's7Plan', 'human')
    expect(result.status).toBe('suspended')
    const report = s.store.state.feasibility!
    expect(report.estimate.verdict).toBe('exceeds')
    expect(report.suggestions.length).toBeGreaterThan(0)
    for (const smaller of report.suggestions) expect(smaller.estimate.weeks!).toBeLessThan(report.estimate.weeks!)

    const { path, request } = await pending(workflow, run.runId)
    expect(request.items).toHaveLength(1)
    const mustOnly = report.suggestions.findIndex((p) => p.postponed.length === 2)
    const optionId = String.fromCharCode(66 + mustOnly)
    const done = await run.resume({ step: path, resumeData: { answers: [{ decisionId: 's7-plan', answer: { kind: 'select', optionId } }] } })
    expect(done.status).toBe('success')

    expect(ofType(s, 'feature').map((f) => (f.data as { priority: string }).priority)).toEqual(['must', 'not_now', 'not_now'])
    expect(ofType(s, 'out_of_scope').map((c) => c.title)).toEqual(['Not now: Reschedule', 'Not now: Reports'])
    expect(ofType(s, 'task').map((t) => t.title)).toEqual(['Build Send reminder', 'Build Privacy'])
    // The task that waited for a removed one waits for the one before that.
    const [first, last] = ofType(s, 'task')
    expect(s.store.state.links).toContainEqual({ from: last.id, to: first.id, relation: 'depends_on' })
    // The saved estimate is that of the plan that was chosen, from the same code.
    expect(s.store.state.feasibility!.estimate).toEqual(report.suggestions[mustOnly].estimate)
    expect(uncovered(s)).toEqual([])
  })

  it('reports a must requirement the planner left out, after one repair round', async () => {
    const s = await designed({ plan: (requirements) => plan(requirements.filter((r) => r.id !== 'r1'), 4) })
    await start(s, 's7Plan', 'auto')
    expect(s.agents.seen.planner).toHaveLength(2)
    expect(uncovered(s).map((i) => i.cardId)).toEqual(['r1'])
  })

  it('gives no verdict without limits', async () => {
    const s = await designed({}, {})
    const { result } = await start(s, 's7Plan', 'auto')
    expect(result.status === 'success' && result.result).toMatchObject({ verdict: 'unknown', weeks: null })
  })

  it('refuses to run without a design', async () => {
    const s = setup()
    const { result } = await start(s, 's7Plan', 'auto')
    expect(result.status).toBe('failed')
  })
})
