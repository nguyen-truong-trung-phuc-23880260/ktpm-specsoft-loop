import { InMemoryStore } from '@mastra/core/storage'
import { createWorkflowStateReader } from '@mastra/core/workflows'
import { afterEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import { emptyCells } from '@/domain/research'
import type { BatchDecisionRequest, Card, CardType, DecisionMode, DecisionRequest } from '@/domain/schemas'
import { OWN_USE_TITLE } from '@/domain/scope'
import type { PageKind } from '@/domain/web-page'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { resetResearchStore, setResearchStore } from '@/research/store'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { memoryResearch } from './helpers/memory-research'
import { memoryStageData } from './helpers/memory-stage-data'
import { scriptedModel } from './helpers/scripted-model'
import { scriptedS45, type S45Script } from './helpers/scripted-s45'

const card = (id: string, type: CardType, title: string, over: Partial<Card> = {}): Card => ({
  id, key: id.toUpperCase(), type, title, body: `${title}.`, status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})

const SCOPE: S45Script['scope'] = {
  Reminder: { priority: 'must', uncertainty: 0.1 },
  Reschedule: { priority: 'should', uncertainty: 0.8 },
  Reports: { priority: 'not_now', uncertainty: 0.2 },
}

type Options = { pageKind?: PageKind | null; verdict?: string; script?: S45Script }

/** A project after S2 and, unless `pageKind` is null, one research row whose page is of that kind. */
async function setup({ pageKind = 'official', verdict, script = {} }: Options = {}) {
  const decisions = memoryDecisionLog()
  const store = memoryStageData({ ideaText: 'An app that helps small clinics reduce missed appointments.' })
  const research = memoryResearch()
  setDecisionLog(decisions.log)
  setStageData(store.data)
  setResearchStore(research.store)
  if (pageKind) {
    const url = 'https://remindly.example/'
    const cell = (text: string) => ({ text, quote: `${text} It says so.`, found: true, status: 'VERIFIED' as const, url })
    await research.store.saveRows(
      'p1',
      'v1',
      [
        {
          subjectName: 'Remindly',
          subjectKind: 'product',
          relevance: 3,
          addedBy: 'system',
          pages: [{ url, title: 'Remindly', pageKind, publishedAt: null, trust: { score: 1, warnings: [] } }],
          cells: { ...emptyCells(), whatItDoes: cell('Remindly sends SMS reminders.'), limitation: cell('Patients cannot reschedule by replying.') },
          checks: [],
        },
      ],
      { replaceSystem: true },
    )
  }
  store.state.cards = [
    card('p', 'problem', 'Missed appointments'),
    card('g', 'goal', 'Fewer no-shows'),
    card('f1', 'feature', 'Reminder', { status: 'CONFIRMED' }),
    card('f2', 'feature', 'Reschedule'),
    card('f3', 'feature', 'Reports'),
  ]
  const agents = scriptedS45({ scope: SCOPE, ...script }, verdict)
  setModel('generator', scriptedModel(agents.respond))
  setModel('verifier', scriptedModel(agents.respond))
  const workflow = createMastra({ storage: new InMemoryStore() }).getWorkflow('s4Scope')
  return { decisions, store, agents, workflow }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function start(workflow: Setup['workflow'], mode: DecisionMode) {
  const run = await workflow.createRun()
  return { run, result: await run.start({ inputData: { projectId: 'p1', mode } }) }
}

async function suspended<T>(workflow: Setup['workflow'], runId: string) {
  const step = createWorkflowStateReader((await workflow.getWorkflowRunById(runId))!).getSuspendedStep()!
  return { path: step.path, request: step.suspendPayload as T }
}

const differentiators = (s: Setup) => s.store.state.cards.filter((c) => c.type === 'differentiator')
const priorityOf = (s: Setup, id: string) => (s.store.state.cards.find((c) => c.id === id)!.data as { priority: string; byUser?: boolean })
const recommended = (r: DecisionRequest) => r.options.find((o) => o.recommended)!.title

describe('S4 Opportunity and scope (scripted model, no database)', () => {
  afterEach(() => {
    resetDecisionLog()
    resetStageData()
    resetResearchStore()
    resetModels()
  })

  it('recommends a direction the research backs, and keeps its checked statements', async () => {
    const s = await setup()
    const { run, result } = await start(s.workflow, 'human')
    expect(result.status).toBe('suspended')

    const { request } = await suspended<DecisionRequest>(s.workflow, run.runId)
    expect(request.options.map((o) => [o.id, o.title])).toEqual([['A', 'Reply to reschedule'], ['B', OWN_USE_TITLE]])
    expect(recommended(request)).toBe('Reply to reschedule')
    expect(differentiators(s)).toMatchObject([{ status: 'PROPOSED', key: 'D-1' }])
    expect(s.store.state.checks.map((c) => [c.field, c.verdict])).toEqual([['exists_today', 'SUPPORTS'], ['unmet_need', 'SUPPORTS']])
    // The finder saw the cells as page text, and only real cards are linked.
    expect(s.agents.seen.finder[0]).toContain('<page id="r1.limitation"')
    expect(s.store.state.links).toEqual([{ from: differentiators(s)[0].id, to: 'p', relation: 'addresses' }])
  })

  it('never recommends a direction supported only by a vendor comparison page', async () => {
    const s = await setup({ pageKind: 'vendor_comparison' })
    const { run } = await start(s.workflow, 'human')
    const { request } = await suspended<DecisionRequest>(s.workflow, run.runId)
    expect(recommended(request)).toBe(OWN_USE_TITLE)
    expect(request.options[0]).toMatchObject({ title: 'Reply to reschedule', recommended: false, explanation: expect.stringContaining('Not backed') })
    expect(differentiators(s)[0].status).toBe('UNSUPPORTED')
  })

  it('does not count a quote that supports only part of the statement', async () => {
    const s = await setup({ verdict: 'PARTIAL' })
    const { run } = await start(s.workflow, 'human')
    expect(recommended((await suspended<DecisionRequest>(s.workflow, run.runId)).request)).toBe(OWN_USE_TITLE)
  })

  it('without research rows recommends building it for your own use, and says no research was done', async () => {
    const s = await setup({ pageKind: null })
    const { run } = await start(s.workflow, 'human')
    const { request } = await suspended<DecisionRequest>(s.workflow, run.runId)
    expect(recommended(request)).toBe(OWN_USE_TITLE)
    expect(request.context).toContain('No market research was done')
  })

  it('auto mode takes the recommended direction and priorities, and confirms nothing', async () => {
    const s = await setup({ pageKind: null })
    const { result } = await start(s.workflow, 'auto')
    expect(result.status).toBe('success')
    expect(differentiators(s)).toMatchObject([{ title: OWN_USE_TITLE, status: 'PROPOSED' }])
    expect([priorityOf(s, 'f1').priority, priorityOf(s, 'f2').priority, priorityOf(s, 'f3').priority]).toEqual(['must', 'should', 'not_now'])
    // The feature the user had confirmed keeps that status: only its priority was added.
    expect(s.store.state.cards.find((c) => c.id === 'f1')!.status).toBe('CONFIRMED')
    const out = s.store.state.cards.filter((c) => c.type === 'out_of_scope')
    expect(out).toMatchObject([{ title: 'Not now: Reports', status: 'PROPOSED' }])
    expect(s.store.state.links).toContainEqual({ from: out[0].id, to: 'f3', relation: 'depends_on' })
  })

  it("keeps the user's choices: an unsupported direction with its warning, and a priority across runs", async () => {
    const s = await setup({ pageKind: 'vendor_comparison' })
    const { run } = await start(s.workflow, 'human')
    const direction = await suspended<DecisionRequest>(s.workflow, run.runId)
    const paused = await run.resume({ step: direction.path, resumeData: { kind: 'select', optionId: 'A' } })
    expect(paused.status).toBe('suspended')
    expect(differentiators(s)).toMatchObject([{ title: 'Reply to reschedule', status: 'CONFIRMED' }])
    expect(s.store.state.issues).toMatchObject([{ kind: 'unsupported', status: 'open' }])

    // Only the uncertain feature is asked; the sure ones are listed as assumed.
    const scope = await suspended<BatchDecisionRequest>(s.workflow, run.runId)
    expect(scope.request.items.map((i) => i.question)).toEqual(['How important is "Reschedule" for the first version?'])
    expect(scope.request.assumed).toHaveLength(2)
    const done = await run.resume({ step: scope.path, resumeData: { answers: [{ decisionId: 's4-scope:f2', answer: { kind: 'select', optionId: 'D' } }] } })
    expect(done.status).toBe('success')
    expect(priorityOf(s, 'f2')).toMatchObject({ priority: 'not_now', byUser: true })
    expect(s.store.state.cards.find((c) => c.title === 'Not now: Reschedule')!.status).toBe('CONFIRMED')

    // A second run does not plan that feature again, nor replace the confirmed direction.
    const again = await start(s.workflow, 'auto')
    expect(again.result.status).toBe('success')
    expect(s.agents.seen.planner.at(-1)).toContain('Already decided by the user:\n- Reschedule: not_now')
    expect(priorityOf(s, 'f2')).toMatchObject({ priority: 'not_now', byUser: true })
    expect(differentiators(s).map((c) => c.title)).toEqual(['Reply to reschedule'])
    expect(s.store.state.cards.filter((c) => c.type === 'out_of_scope').map((c) => c.title).sort()).toEqual(['Not now: Reports', 'Not now: Reschedule'])
  })

  it("records the user's own direction as their own words, claiming nothing", async () => {
    const s = await setup()
    const { run } = await start(s.workflow, 'human')
    const direction = await suspended<DecisionRequest>(s.workflow, run.runId)
    await run.resume({ step: direction.path, resumeData: { kind: 'other', text: 'Only for dentists.' } })
    expect(differentiators(s)).toMatchObject([{ title: 'Only for dentists.', body: 'Only for dentists.', status: 'CONFIRMED', data: { unmetNeed: [] } }])
    expect(s.store.state.checks).toEqual([])
  })
})
