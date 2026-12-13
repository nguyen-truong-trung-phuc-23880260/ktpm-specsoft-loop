import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { DELETE as deleteCardRoute } from '@/app/api/projects/[id]/cards/[cardId]/route'
import { GET as getFeasibilityRoute } from '@/app/api/projects/[id]/feasibility/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { listCards } from '@/db/repo/cards'
import { listIssues } from '@/db/repo/issues'
import { createProject, deleteProject } from '@/db/repo/projects'
import { createSnapshot, loadSpecData } from '@/db/repo/versions'
import { renderSpec } from '@/domain/render-spec'
import type { Resources } from '@/domain/schemas'
import { loadUseCases } from '@/eval/use-cases'
import { resetWeb, setWeb } from '@/lib/web'
import { runAll } from '@/orchestrator/stages'
import { dbAvailable } from './helpers/db'
import { fakeWeb } from './helpers/memory-research'
import { scriptedAgents } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'
import { scriptedS3, s3Web } from './helpers/scripted-s3'
import { scriptedS45 } from './helpers/scripted-s45'
import { scriptedS67, type S67Script } from './helpers/scripted-s67'

const available = await dbAvailable()
const userId = `test-m7-${Date.now()}`
const IDEA = loadUseCases()[0].idea
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never
const EXAMPLE: Resources = { teamSize: 2, hoursPerWeekEach: 15, deadlineWeeks: 10, monthlyBudgetUsd: 50 }

function script(s67Script: S67Script) {
  const base = scriptedAgents()
  const s3 = scriptedS3()
  const s45 = scriptedS45()
  const s67 = scriptedS67(s67Script)
  const respond = (prompt: string) => s45.respond(prompt) ?? s67.respond(prompt) ?? s3.respond(prompt) ?? base.respond(prompt)
  for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
  setWeb(fakeWeb(s3Web()).port)
}

async function run(title: string) {
  const project = await createProject(userId, { title, ideaText: IDEA, resources: EXAMPLE })
  const outcomes = await runAll(project.id, 'auto', { stages: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'] })
  expect(outcomes.map((o) => `${o.status} ${o.error ?? ''}`.trim())).toEqual(Array(7).fill('success'))
  return { id: project.id, versionId: project.currentVersionId!, outcomes }
}

const feasibility = async (id: string) => (await getFeasibilityRoute(new Request('http://x') as never, ctx({ id }))).json()
const openUncovered = async (versionId: string) => (await listIssues(versionId)).filter((i) => i.status === 'open' && i.kind === 'uncovered')

describe.skipIf(!available)('M7: S6 Design + S7 Plan against Postgres (scripted model, fake web)', () => {
  afterEach(() => {
    resetModels()
    resetWeb()
  })
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  it('designs and plans the example, raises uncovered when a design is deleted, and keeps the estimate in snapshots', async () => {
    script({ hours: 6 })
    const { id, versionId } = await run('M7 demo')

    const cards = await listCards(versionId)
    for (const type of ['tech_choice', 'component', 'entity', 'endpoint', 'screen', 'milestone', 'task'] as const) {
      expect(cards.filter((c) => c.type === type).length, type).toBeGreaterThan(0)
    }
    expect(await openUncovered(versionId)).toEqual([])
    const report = await feasibility(id)
    expect(report).toMatchObject({ stale: false, estimate: { verdict: 'fits' }, inputs: { limits: EXAMPLE } })

    const remove = async (cardId: string) => {
      const res = await deleteCardRoute(new Request('http://x', { method: 'DELETE' }) as never, ctx({ id, cardId }))
      expect(res.status).toBe(204)
    }
    const must = cards.filter((c) => c.type === 'requirement')
    for (const c of cards.filter((c) => c.type === 'component' || c.type === 'endpoint')) await remove(c.id)
    expect((await openUncovered(versionId)).map((i) => i.cardId)).toEqual(expect.arrayContaining(must.map((c) => c.id)))

    // Removing a task makes the estimate out of date and leaves its requirement without one.
    const before = (await openUncovered(versionId)).length
    await remove(cards.find((c) => c.type === 'task')!.id)
    expect((await feasibility(id)).stale).toBe(true)
    expect((await openUncovered(versionId)).length).toBe(before + 1)

    const snapshot = await createSnapshot(id, { kind: 'snapshot', summary: 'after S7' }, 'user')
    const spec = renderSpec('M7 demo', await loadSpecData(snapshot.id))
    expect(spec).toContain('Database: PostgreSQL')
    expect(spec).toContain('Walking skeleton')
    expect(spec).toContain('Estimate (out of date')
    expect(spec).toContain('assumed price')
  })

  it('flags an oversized plan and, in a quick run, takes a smaller one with the estimator’s numbers', async () => {
    script({
      hours: 90,
      advice: (cards) => ({
        explanation: 'The tasks are large.',
        options: [{ title: 'Use a reminder service', explanation: 'Buy instead of build.', postponeFeatureIds: [], removeTaskIds: [], reducedTasks: cards.filter((c) => c.type === 'task').map((c) => ({ taskId: c.id, hours: { low: 2, likely: 4, high: 8 } })) }],
      }),
    })
    const { id, versionId, outcomes } = await run('M7 oversized')
    expect(outcomes[6].output).toMatchObject({ verdict: 'fits', shrunk: true })
    const report = await feasibility(id)
    expect(report.suggestions[0]).toMatchObject({ title: 'Use a reminder service', estimate: report.estimate })
    const tasks = (await listCards(versionId)).filter((c) => c.type === 'task')
    expect(tasks.every((t) => (t.data as { hours: { likely: number } }).hours.likely === 4)).toBe(true)
  })
})
