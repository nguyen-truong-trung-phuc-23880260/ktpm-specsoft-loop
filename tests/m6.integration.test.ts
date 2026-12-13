import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { PATCH as patchCard } from '@/app/api/projects/[id]/cards/[cardId]/route'
import { GET as getChecks } from '@/app/api/projects/[id]/checks/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { listCards } from '@/db/repo/cards'
import { listIssues } from '@/db/repo/issues'
import { listLinks } from '@/db/repo/links'
import { createProject, deleteProject } from '@/db/repo/projects'
import { createSnapshot, loadSpecData } from '@/db/repo/versions'
import { renderSpec } from '@/domain/render-spec'
import { loadUseCases } from '@/eval/use-cases'
import { resetWeb, setWeb } from '@/lib/web'
import { runAll } from '@/orchestrator/stages'
import { dbAvailable } from './helpers/db'
import { fakeWeb } from './helpers/memory-research'
import { scriptedAgents } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'
import { scriptedS3, s3Web } from './helpers/scripted-s3'
import { scriptedS45 } from './helpers/scripted-s45'

const available = await dbAvailable()
const userId = `test-m6-${Date.now()}`
const IDEA = loadUseCases()[0].idea
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never
const patch = (body: unknown) => new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

function script() {
  const base = scriptedAgents()
  const s3 = scriptedS3()
  const s45 = scriptedS45()
  // The S4 verifier comes first: it answers only the checks of the opportunities.
  const respond = (prompt: string) => s45.respond(prompt) ?? s3.respond(prompt) ?? base.respond(prompt)
  for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
  setWeb(fakeWeb(s3Web()).port)
}

describe.skipIf(!available)('M6: S4 Opportunity and scope + S5 Requirements against Postgres (scripted model, fake web)', () => {
  afterEach(() => {
    resetModels()
    resetWeb()
  })
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  it('runs S1 to S5, and keeps the checks, the user’s priority and the requirements across re-runs and snapshots', async () => {
    script()
    const project = await createProject(userId, { title: 'M6 demo', ideaText: IDEA })
    const versionId = project.currentVersionId!
    const outcomes = await runAll(project.id, 'auto', { stages: ['s1', 's2', 's3', 's4', 's5'] })
    expect(outcomes.map((o) => o.status)).toEqual(['success', 'success', 'success', 'success', 'success'])

    const cards = await listCards(versionId)
    const links = await listLinks(versionId)
    const [direction] = cards.filter((c) => c.type === 'differentiator')
    expect(direction).toMatchObject({ title: 'Reply to reschedule', status: 'PROPOSED' })
    const features = cards.filter((c) => c.type === 'feature')
    expect(features.every((f) => (f.data as { priority: string }).priority === 'must')).toBe(true)
    for (const feature of features) {
      const refining = links.filter((l) => l.toCardId === feature.id && l.relation === 'refines').map((l) => cards.find((c) => c.id === l.fromCardId)!)
      expect(refining.filter((c) => c.type === 'requirement'), feature.title).toHaveLength(1)
    }

    // The statements of the direction have stored checks, served with their pages.
    const checks = await (await getChecks(new Request('http://x') as never, ctx({ id: project.id }))).json()
    expect(checks.every((c: { cardId: string; verdict: string; url: string }) => c.cardId === direction.id && c.verdict === 'SUPPORTS' && c.url.startsWith('https://'))).toBe(true)
    expect(checks).toContainEqual(expect.objectContaining({ field: 'unmet_need', domain: 'remindly.example', pageKind: 'official' }))
    const cardChecks = (version: string) => db().evidenceCheck.count({ where: { versionId: version, cardId: { not: null } } })

    // A priority the user edits is theirs: the next runs keep it and write nothing for a postponed feature.
    const later = features[1]
    const edited = await patchCard(patch({ data: { priority: 'not_now' } }) as never, ctx({ id: project.id, cardId: later.id }))
    expect(edited.status).toBe(200)
    await runAll(project.id, 'auto', { stages: ['s4', 's5'] })
    const after = await listCards(versionId)
    expect(after.find((c) => c.id === later.id)!.data).toMatchObject({ priority: 'not_now', reason: '', byUser: true })
    expect(after.filter((c) => c.type === 'differentiator')).toHaveLength(1)
    expect(after.filter((c) => c.type === 'requirement')).toHaveLength(features.length - 1)
    expect(after.filter((c) => c.type === 'out_of_scope').map((c) => c.title)).toEqual([`Not now: ${later.title}`])
    // The replaced candidates took their checks with them.
    expect(await cardChecks(versionId)).toBe(checks.length)
    expect((await listIssues(versionId)).filter((i) => i.status === 'open')).toEqual([])

    const snapshot = await createSnapshot(project.id, { kind: 'snapshot', summary: 'after S5' }, 'user')
    expect(await cardChecks(snapshot.id)).toBe(checks.length)
    const spec = renderSpec('M6 demo', await loadSpecData(snapshot.id))
    expect(spec).toContain('Reply to reschedule')
    expect(spec).toContain('As a receptionist, I want')
    expect(spec).not.toContain(`**${later.key} ${later.title}** (CONFIRMED, priority`)
  })
})
