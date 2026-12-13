import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { GET as getEvents } from '@/app/api/projects/[id]/events/route'
import { GET as getDecision, POST as postDecision } from '@/app/api/projects/[id]/decisions/[runId]/route'
import { GET as listStages } from '@/app/api/projects/[id]/stages/route'
import { POST as postStart } from '@/app/api/projects/[id]/stages/[stage]/start/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { BadRequestError, ConflictError } from '@/db/repo/errors'
import { listDecisions } from '@/db/repo/decisions'
import { createProject, deleteProject } from '@/db/repo/projects'
import { runAllUseCases } from '@/eval/run-experiments'
import { loadUseCases } from '@/eval/use-cases'
import { createMastra } from '@/mastra/create'
import { publish, subscribe, type ProjectEvent } from '@/orchestrator/events'
import { answerDecision, getPendingDecision, runAll, startStage } from '@/orchestrator/stages'
import { dbAvailable } from './helpers/db'
import { scriptedModel } from './helpers/scripted-model'

const available = await dbAvailable()
const userId = `test-orch-${Date.now()}`
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never

async function waitFor<T>(read: () => Promise<T | null | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await read()
    if (value) return value
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

describe.skipIf(!available)('orchestrator and decision routes (needs Postgres)', () => {
  afterEach(resetModels)
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  const newProject = () => createProject(userId, { title: 'Orchestrator demo', ideaText: 'idea' })

  it('a dummy stage suspends, and the answer resumes it on a fresh Mastra instance (server restart)', async () => {
    const project = await newProject()
    const events: ProjectEvent[] = []
    const unsubscribe = subscribe(project.id, (e) => events.push(e))

    const first = createMastra()
    const started = await startStage(project.id, 'dummy', 'human', {}, { mastra: first })
    expect((await started.done).status).toBe('suspended')

    // "Restart": a second instance that shares only the database.
    const second = createMastra()
    const pending = await getPendingDecision(project.id, started.runId, { mastra: second })
    expect(pending?.request).toMatchObject({ decisionId: 'dummy-direction', stage: 'dummy' })
    expect(pending?.request).not.toHaveProperty('__workflow_meta')

    const [open] = await listDecisions(project.id)
    expect(open).toMatchObject({ runId: started.runId, answer: null })

    await expect(answerDecision(project.id, started.runId, { kind: 'select', optionId: 'nope' }, { mastra: second })).rejects.toThrow(BadRequestError)

    const { done } = await answerDecision(project.id, started.runId, { kind: 'edit', optionId: 'B', text: 'verifier first' }, { mastra: second })
    const outcome = await done
    expect(outcome).toMatchObject({ status: 'success', output: { decidedBy: 'user' } })

    const [answered] = await listDecisions(project.id)
    expect(answered).toMatchObject({ answer: { kind: 'edit', optionId: 'B' }, decidedBy: 'user' })
    expect(answered.answeredAt).not.toBeNull()
    expect(await getPendingDecision(project.id, started.runId, { mastra: second })).toBeNull()
    await expect(answerDecision(project.id, started.runId, { kind: 'select', optionId: 'A' }, { mastra: second })).rejects.toThrow(ConflictError)

    const run = await db().stageRun.findFirstOrThrow({ where: { runId: started.runId } })
    expect(run).toMatchObject({ status: 'success', stage: 'dummy', mode: 'human' })
    expect(run.finishedAt).not.toBeNull()

    unsubscribe()
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['stage-started', 'progress', 'decision-pending', 'decision-answered', 'stage-finished', 'data-changed']),
    )
  })

  it('refuses a second run of the same stage while one waits for a decision', async () => {
    const project = await newProject()
    const first = await startStage(project.id, 'dummy', 'human')
    await first.done
    await expect(startStage(project.id, 'dummy', 'human')).rejects.toThrow(ConflictError)
  })

  it('completes the same stage in auto and simulated modes, logging who decided', async () => {
    setModel('fast', scriptedModel(() => ({ kind: 'select', optionId: 'C' })))
    const project = await newProject()

    const auto = await (await startStage(project.id, 'dummy', 'auto')).done
    expect(auto).toMatchObject({ status: 'success', output: { decidedBy: 'auto', answer: { optionId: 'A' } } })

    const simulated = await (await startStage(project.id, 'dummy', 'simulated', { userProfile: 'Wants the human-in-the-loop angle.' })).done
    expect(simulated).toMatchObject({ status: 'success', output: { decidedBy: 'simulated-user', answer: { optionId: 'C' } } })

    const decisions = await listDecisions(project.id)
    expect(decisions.map((d) => d.decidedBy)).toEqual(['auto', 'simulated-user'])
  })

  it('runAll runs the requested stages without a human and refuses human mode', async () => {
    const project = await newProject()
    const outcomes = await runAll(project.id, 'auto', { stages: ['dummy'] })
    expect(outcomes.map((o) => o.status)).toEqual(['success'])
    await expect(runAll(project.id, 'human' as never)).rejects.toThrow(BadRequestError)
  })

  it('refuses to start when the token budget is used up', async () => {
    const project = await createProject(userId, { title: 'Budget', ideaText: 'idea', budgetTokens: 10 })
    await db().usageEvent.create({ data: { projectId: project.id, stage: 'dummy', model: 'm', inputTokens: 8, outputTokens: 8, costUsd: 0, latencyMs: 1 } })
    await expect(startStage(project.id, 'dummy', 'auto')).rejects.toThrow(/budget/i)
  })

  it('serves and answers decisions over the HTTP routes', async () => {
    const project = await newProject()
    const params = ctx({ id: project.id })

    const bad = await postStart(new Request('http://x', json({ mode: 'human' })) as never, ctx({ id: project.id, stage: 's6' }))
    expect(bad.status).toBe(409) // not implemented yet
    expect((await postStart(new Request('http://x', json({ mode: 'human' })) as never, ctx({ id: project.id, stage: 'bogus' }))).status).toBe(404)

    const start = await postStart(new Request('http://x', json({ mode: 'human' })) as never, ctx({ id: project.id, stage: 'dummy' }))
    expect(start.status).toBe(202)
    const { runId } = await start.json()

    const pending = await waitFor(async () => {
      const res = await getDecision(new Request('http://x') as never, ctx({ id: project.id, runId }))
      return res.status === 200 ? res.json() : null
    }, 'the pending decision')
    expect(pending.request.options.map((o: { id: string }) => o.id)).toEqual(['A', 'B', 'C'])

    const invalid = await postDecision(new Request('http://x', json({ kind: 'edit', optionId: 'A', text: '' })) as never, ctx({ id: project.id, runId }))
    expect(invalid.status).toBe(400) // empty edit
    const unknown = await postDecision(new Request('http://x', json({ kind: 'select', optionId: 'Q' })) as never, ctx({ id: project.id, runId }))
    expect(unknown.status).toBe(400)

    const ok = await postDecision(new Request('http://x', json({ kind: 'other', text: 'Something else' })) as never, ctx({ id: project.id, runId }))
    expect(ok.status).toBe(202)

    await waitFor(async () => (await db().stageRun.findFirstOrThrow({ where: { runId } })).status === 'success', 'the stage to finish')
    const again = await getDecision(new Request('http://x') as never, ctx({ id: project.id, runId }))
    expect(again.status).toBe(404)

    const runs = await (await listStages(new Request('http://x') as never, params)).json()
    expect(runs.map((r: { status: string }) => r.status)).toEqual(['success'])
  })

  it('streams project events over SSE and stops when the client disconnects', async () => {
    const project = await newProject()
    const abort = new AbortController()
    const res = await getEvents(new Request('http://x', { signal: abort.signal }) as never, ctx({ id: project.id }))
    expect(res.headers.get('content-type')).toBe('text/event-stream')

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    publish({ type: 'progress', projectId: project.id, stage: 'dummy', runId: 'r1', message: 'Screening page 7/20' })
    publish({ type: 'progress', projectId: 'another-project', stage: 'dummy', runId: 'r2', message: 'not for this stream' })

    let text = ''
    while (!text.includes('Screening page 7/20')) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value)
    }
    expect(text).toContain('event: progress')
    expect(text).toContain('"message":"Screening page 7/20"')
    expect(text).not.toContain('not for this stream')

    abort.abort()
    expect((await reader.read()).done).toBe(true)

    const unknown = await getEvents(new Request('http://x') as never, ctx({ id: 'no-such-project' }))
    expect(unknown.status).toBe(404)
  })

  it('the evaluation stub runs every use case unattended in simulated mode', async () => {
    const seen: string[] = []
    setModel('fast', scriptedModel((prompt) => {
      seen.push(prompt)
      return { kind: 'select', optionId: 'B' }
    }))
    const runs = await runAllUseCases({ mode: 'simulated', userId, stages: ['dummy'] })

    expect(runs).toHaveLength(loadUseCases().length)
    expect(runs.every((r) => r.ok)).toBe(true)
    expect(runs.every((r) => r.decisions.byActor['simulated-user'] === 1)).toBe(true)
    // Each simulated user saw its own hidden profile, and nobody else's.
    expect(seen).toHaveLength(loadUseCases().length)
    loadUseCases().forEach((u, i) => {
      expect(seen[i]).toContain(JSON.stringify(u.profile).slice(1, 40))
    })
  })
})
