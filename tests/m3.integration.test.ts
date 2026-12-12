import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { GET as getDecision, POST as postDecision } from '@/app/api/projects/[id]/decisions/[runId]/route'
import { POST as postConfirm } from '@/app/api/projects/[id]/cards/[cardId]/confirm/route'
import { GET as getLinks } from '@/app/api/projects/[id]/links/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { listCards } from '@/db/repo/cards'
import { BadRequestError, ConflictError } from '@/db/repo/errors'
import { listDecisions } from '@/db/repo/decisions'
import { listIssues } from '@/db/repo/issues'
import { createProject, deleteProject, getProject } from '@/db/repo/projects'
import { projectUsage } from '@/db/repo/runs'
import { CORE_CARD_TYPES } from '@/domain/decompose'
import { RephrasingRecord } from '@/domain/rephrase'
import { runAllUseCases } from '@/eval/run-experiments'
import { loadUseCases } from '@/eval/use-cases'
import { createMastra } from '@/mastra/create'
import { answerDecision, getPendingDecision, runAll, startStage } from '@/orchestrator/stages'
import { dbAvailable } from './helpers/db'
import { scriptedAgents, type Scenario } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'

const available = await dbAvailable()
const userId = `test-m3-${Date.now()}`
const BRIEF_IDEA = loadUseCases()[0].idea // the brief's example: optimise prompts to reduce hallucination (RTX 3090)
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never

function script(scenario: Scenario = {}) {
  const agents = scriptedAgents(scenario)
  setModel('generator', scriptedModel(agents.respond))
  setModel('fast', scriptedModel(agents.respond))
  return agents
}

describe.skipIf(!available)('M3: S1 Rephrase + S2 Decompose against Postgres (scripted model)', () => {
  afterEach(resetModels)
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  const newProject = () => createProject(userId, { title: 'M3 demo', ideaText: BRIEF_IDEA })

  it('takes the brief\'s example idea to confirmed cards, across a server restart', async () => {
    const agents = script()
    const project = await newProject()
    const versionId = project.currentVersionId!

    // S2 needs S1 first.
    await expect(startStage(project.id, 's2', 'human', {}, { mastra: createMastra() })).rejects.toThrow(/needs stage s1/)

    // --- S1: the user asks for another version, then confirms it, on a "restarted" server.
    const first = createMastra()
    const s1 = await startStage(project.id, 's1', 'human', {}, { mastra: first })
    expect((await s1.done).status).toBe('suspended')
    expect(RephrasingRecord.parse((await getProject(project.id)).rephrasing)).toMatchObject({ confirmed: false, attempts: 1 })
    expect(agents.calls.rephraser[0]).toContain(BRIEF_IDEA)

    const second = createMastra()
    const pending1 = await getPendingDecision(project.id, s1.runId, { mastra: second })
    expect(pending1).toMatchObject({ kind: 'single', path: ['rephrase-round', 'confirm-rephrase'] })
    const again = await answerDecision(project.id, s1.runId, { kind: 'select', optionId: 'B' }, { mastra: second })
    expect((await again.done).status).toBe('suspended')
    expect((await getPendingDecision(project.id, s1.runId, { mastra: second }))?.request).toMatchObject({ decisionId: 's1-confirm-2' })

    const confirmed = await answerDecision(project.id, s1.runId, { kind: 'select', optionId: 'A' }, { mastra: second })
    expect((await confirmed.done).status).toBe('success')
    expect(RephrasingRecord.parse((await getProject(project.id)).rephrasing)).toMatchObject({ confirmed: true, attempts: 2 })

    // --- S2: cards, then one batch of questions.
    const s2 = await startStage(project.id, 's2', 'human', {}, { mastra: second })
    expect((await s2.done).status).toBe('suspended')

    const cards = await listCards(versionId)
    for (const type of CORE_CARD_TYPES) expect(cards.some((c) => c.type === type), `no ${type} card`).toBe(true)
    expect(cards.every((c) => c.status !== 'CONFIRMED')).toBe(true) // the user has not confirmed anything yet
    expect(cards.filter((c) => c.status === 'MISSING').map((c) => c.type).sort()).toEqual(['constraint', 'evidence', 'open_question']) // the constraint card was flagged by the "deadline" question

    const third = createMastra()
    const pending = await getPendingDecision(project.id, s2.runId, { mastra: third })
    expect(pending?.kind).toBe('batch')
    const batch = pending!.request as import('@/domain/schemas').BatchDecisionRequest
    expect(batch.items.map((i) => i.question)).toEqual(['How is hallucination defined?'])
    expect(batch.items.length).toBeLessThanOrEqual(5)

    // A batch with a missing answer is refused; the run keeps waiting.
    await expect(answerDecision(project.id, s2.runId, { answers: [] }, { mastra: third })).rejects.toThrow(BadRequestError)
    await expect(answerDecision(project.id, s2.runId, { kind: 'select', optionId: 'A' }, { mastra: third })).rejects.toThrow(BadRequestError)

    const answered = await answerDecision(
      project.id,
      s2.runId,
      { answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'A' } }] },
      { mastra: third },
    )
    const outcome = await answered.done
    expect(outcome).toMatchObject({ status: 'success', output: { asked: 1, assumed: 1, confirmed: 1 } })

    // --- What is in the database now.
    const after = await listCards(versionId)
    const claim = after.find((c) => c.type === 'claim')!
    expect(claim).toMatchObject({ status: 'CONFIRMED', body: 'Hallucination, defined as a claim the paper does not support.' })
    expect(after.filter((c) => c.status === 'CONFIRMED')).toHaveLength(1)
    expect(after.find((c) => c.type === 'constraint')!.status).toBe('PROPOSED') // assumed, not confirmed
    expect((await listIssues(versionId)).map((i) => i.status)).toEqual(['resolved', 'resolved'])
    expect(await db().cardLink.count({ where: { versionId } })).toBe(2)

    const row = await db().card.findFirstOrThrow({ where: { versionId, type: 'claim' } })
    expect(row).toMatchObject({ sourceStage: 's2', generatedBy: { model: 'injected', promptVersion: '1', stage: 's2' } })
    // The card's history shows who did what: created by the system, then clarified and confirmed by the user.
    expect((row.history as { actor: string }[]).map((h) => h.actor)).toEqual(['system', 'user'])

    const decisions = await listDecisions(project.id)
    expect(decisions.map((d) => [d.stage, d.decidedBy])).toEqual([
      ['s1', 'user'],
      ['s1', 'user'],
      ['s2', 'user'],
      ['s2', 'auto'],
    ])
    expect(decisions.every((d) => d.answeredAt)).toBe(true)
    expect((await projectUsage(project.id)).tokens).toBeGreaterThan(0) // 2 rephrasings + decompose + check, 20 tokens each
    expect(await db().usageEvent.count({ where: { projectId: project.id } })).toBe(4)
    expect(await db().stageRun.count({ where: { projectId: project.id, status: 'success' } })).toBe(2)
  })

  it('a re-run of S2 keeps the card the user confirmed and replaces the rest', async () => {
    script()
    const project = await newProject()
    const versionId = project.currentVersionId!
    await runAll(project.id, 'auto', { stages: ['s1', 's2'] })
    const [claim] = await db().card.findMany({ where: { versionId, type: 'claim' } })
    await postConfirm(new Request('http://x', { method: 'POST' }) as never, ctx({ id: project.id, cardId: claim.id }))

    const [rerun] = await runAll(project.id, 'auto', { stages: ['s2'] })
    expect(rerun.status).toBe('success')
    const cards = await listCards(versionId)
    expect(cards.find((c) => c.id === claim.id)?.status).toBe('CONFIRMED')
    // 6 proposed + 2 placeholders from the new run, plus the one confirmed card of the old run.
    expect(cards).toHaveLength(9)
    expect((await listIssues(versionId)).filter((i) => i.status === 'open')).toEqual([])
  })

  it('serves and answers a batch over the HTTP routes, and the board data over the cards and links routes', async () => {
    script()
    const project = await newProject()
    expect((await (await startStage(project.id, 's1', 'auto')).done).status).toBe('success')
    const s2 = await startStage(project.id, 's2', 'human')
    await s2.done
    const params = ctx({ id: project.id, runId: s2.runId })

    const got = await getDecision(new Request('http://x') as never, params)
    expect(got.status).toBe(200)
    const body = await got.json()
    expect(body.kind).toBe('batch')
    expect(body.request.items).toHaveLength(1)
    expect(body.request).not.toHaveProperty('__workflow_meta')

    const incomplete = await postDecision(new Request('http://x', json({ answers: [] })) as never, params)
    expect(incomplete.status).toBe(400)
    expect((await incomplete.json()).error).toMatch(/Missing an answer/)
    const garbage = await postDecision(new Request('http://x', json({ nonsense: true })) as never, params)
    expect(garbage.status).toBe(400)

    const ok = await postDecision(new Request('http://x', json({ answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'C' } }] })) as never, params)
    expect(ok.status).toBe(202)

    const links = await (await getLinks(new Request('http://x') as never, ctx({ id: project.id }))).json()
    expect(links).toHaveLength(2)
    expect(links[0]).toEqual({ id: expect.any(String), fromCardId: expect.any(String), toCardId: expect.any(String), relation: expect.any(String) })

    // The answer reaches the card once the run has finished.
    for (let i = 0; i < 100 && (await db().stageRun.findFirstOrThrow({ where: { runId: s2.runId } })).status !== 'success'; i++) {
      await new Promise((r) => setTimeout(r, 50))
    }
    const claim = (await listCards(project.currentVersionId!)).find((c) => c.type === 'claim')!
    expect(claim).toMatchObject({ status: 'CONFIRMED', body: 'Hallucination, defined as a claim the paper does not support.'.replace('a claim the paper does not support', 'a citation that does not exist') })
  })

  it('every use case runs S1 and S2 unattended in auto mode, and the system confirms nothing', async () => {
    script()
    const runs = await runAllUseCases({ mode: 'auto', userId, stages: ['s1', 's2'] })
    expect(runs).toHaveLength(5)
    expect(runs.every((r) => r.ok && r.outcomes.map((o) => o.status).join() === 'success,success')).toBe(true)
    for (const run of runs) {
      const project = await getProject(run.projectId)
      const cards = await listCards(project.currentVersionId!)
      expect(cards.some((c) => c.status === 'CONFIRMED')).toBe(false)
      expect(run.decisions.byActor).toEqual({ auto: 3 }) // one S1 confirmation, plus S2's asked and assumed questions
    }
  })

  it('simulated mode answers from the use case profile', async () => {
    const agents = script({ simulate: (user) => (user.includes('items') ? { answers: [{ decisionId: 's2-q-1', answer: { kind: 'select', optionId: 'B' } }] } : { kind: 'select', optionId: 'A' }) })
    const [useCase] = loadUseCases()
    const [run] = await runAllUseCases({ mode: 'simulated', userId, useCases: [useCase], stages: ['s1', 's2'] })
    expect(run.ok).toBe(true)
    expect(run.decisions.byActor).toEqual({ 'simulated-user': 2, auto: 1 })
    expect(agents.calls.simulated).toHaveLength(2)
    expect(agents.calls.simulated.every((p) => p.includes(useCase.profile.slice(0, 40)))).toBe(true)
  })

  it('a failed stage shows why it failed (for example a missing API key), not "[object Object]"', async () => {
    const failing = {
      ...scriptedModel(() => ({})),
      async doGenerate(): Promise<never> {
        throw new Error('Could not find API key process.env.ANTHROPIC_API_KEY for model id anthropic/claude-sonnet-5-5')
      },
    }
    setModel('generator', failing as never)
    const project = await newProject()
    const started = await startStage(project.id, 's1', 'auto')
    const outcome = await started.done
    expect(outcome.status).toBe('failed')
    expect(outcome.error).toContain('ANTHROPIC_API_KEY')
    const run = await db().stageRun.findFirstOrThrow({ where: { runId: started.runId } })
    expect(run).toMatchObject({ status: 'failed', error: expect.stringContaining('ANTHROPIC_API_KEY') })
  })

  it('refuses to start the same stage twice at once', async () => {
    script()
    const project = await newProject()
    const first = await startStage(project.id, 's1', 'human')
    await first.done
    await expect(startStage(project.id, 's1', 'human')).rejects.toThrow(ConflictError)
  })
})
