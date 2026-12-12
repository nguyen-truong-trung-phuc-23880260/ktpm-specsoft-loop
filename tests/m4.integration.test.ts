import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { DELETE as deleteRow } from '@/app/api/projects/[id]/related-work/[rowId]/route'
import { GET as getMatrix, POST as postPaper } from '@/app/api/projects/[id]/related-work/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { createProject, deleteProject } from '@/db/repo/projects'
import { createSnapshot, loadSpecData } from '@/db/repo/versions'
import { renderSpec } from '@/domain/render-spec'
import { loadUseCases } from '@/eval/use-cases'
import { resetScholar, setScholar } from '@/lib/scholar'
import { runAll } from '@/orchestrator/stages'
import { relatedWork } from '@/related-work/store'
import { dbAvailable } from './helpers/db'
import { fakeScholar } from './helpers/memory-related-work'
import { scriptedAgents } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'
import { fabricated, noIds, opro, OPRO_TEXT, scriptedS3 } from './helpers/scripted-s3'

const available = await dbAvailable()
const userId = `test-m4-${Date.now()}`
const IDEA = loadUseCases()[0].idea
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never

function script(down = false) {
  const base = scriptedAgents()
  const s3 = scriptedS3()
  const respond = (prompt: string) => s3.respond(prompt) ?? base.respond(prompt)
  for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
  const textbook = { ...opro, title: 'A textbook on optimisation', externalIds: { doi: '10.1000/textbook' }, abstract: 'A textbook.' }
  const fake = fakeScholar({
    results: { 'prompt optimization': [opro, fabricated, noIds], 'hallucination extraction': [opro] },
    known: { '10.48550/arxiv.2309.03409': opro, '2309.03409': opro, '10.1000/textbook': textbook },
    texts: { '10.48550/arxiv.2309.03409': OPRO_TEXT },
  })
  setScholar(down ? { ...fake.port, resolve: async () => ({ ok: false, reason: 'unavailable', message: 'doi.org is down' }) } : fake.port)
  return fake
}

describe.skipIf(!available)('M4: S3 Related work against Postgres (scripted model, fake scholar)', () => {
  afterEach(() => {
    resetModels()
    resetScholar()
  })
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  it('runs S1 to S3, saves sources, rows and evidence checks, and keeps them in snapshots and the rendered spec', async () => {
    script()
    const project = await createProject(userId, { title: 'M4 demo', ideaText: IDEA })
    const versionId = project.currentVersionId!
    const outcomes = await runAll(project.id, 'auto', { stages: ['s1', 's2', 's3'] })
    expect(outcomes.map((o) => o.status)).toEqual(['success', 'success', 'success'])

    // The fabricated paper was rejected; the real one is in the matrix once, with credibility.
    const rows = await relatedWork().listRows(versionId)
    expect(rows.map((r) => r.source.title)).toEqual(['Large Language Models as Optimizers'])
    expect(rows[0].source.credibility).toMatchObject({ level: expect.any(String), warnings: expect.any(Array) })
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(1)

    // Every shown cell has a stored check whose quote was found, with the verdict and checker.
    const checks = await db().evidenceCheck.findMany({ where: { versionId } })
    expect(checks).toHaveLength(3)
    expect(checks.every((c) => c.quoteFound && c.verdict === 'SUPPORTS' && c.rowId === rows[0].id)).toBe(true)
    expect(checks.map((c) => c.field).sort()).toEqual(['feedback_used', 'open_problem', 'what_it_did'])
    expect(await db().relatedWorkRow.findFirst({ where: { versionId } })).toMatchObject({ whatItDid: expect.stringContaining('language model') })

    // The second run replaces rather than duplicates.
    await runAll(project.id, 'auto', { stages: ['s3'] })
    expect(await db().relatedWorkRow.count({ where: { versionId } })).toBe(1)
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(1)

    // A snapshot keeps its own copy; the rendered spec shows the matrix with the quote.
    const snap = await createSnapshot(project.id, { kind: 'snapshot', summary: 'after S3' }, 'user')
    expect(await db().relatedWorkRow.count({ where: { versionId: snap.id } })).toBe(1)
    expect(await db().evidenceCheck.count({ where: { versionId: snap.id } })).toBe(3)
    const spec = renderSpec('M4 demo', await loadSpecData(snap.id))
    expect(spec).toContain('Large Language Models as Optimizers')
    expect(spec).toContain('Our method is limited by the context window')
    expect(spec).not.toContain(fabricated.title)
  })

  it('serves the matrix over HTTP, adds a paper by DOI, rejects a fabricated DOI (422) and removes a row', async () => {
    script()
    const project = await createProject(userId, { title: 'M4 routes', ideaText: IDEA })
    const params = ctx({ id: project.id })

    expect(await (await getMatrix(new Request('http://x') as never, params)).json()).toEqual([])

    // Fabricated reference: no registry knows the DOI.
    const fake = await postPaper(new Request('http://x', json({ identifier: 'https://doi.org/10.9999/this-doi-does-not-exist' })) as never, params)
    expect(fake.status).toBe(422)
    expect((await fake.json()).error).toMatch(/no registry knows/i)
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(0)

    // Not an identifier at all.
    expect((await postPaper(new Request('http://x', json({ identifier: 'my favourite paper' })) as never, params)).status).toBe(422)

    // A real DOI is added with its quotes, flagged as added by the user.
    const ok = await postPaper(new Request('http://x', json({ identifier: 'arXiv:2309.03409' })) as never, params)
    expect(ok.status).toBe(201)
    const added = (await ok.json()).row
    expect(added).toMatchObject({ addedBy: 'user', source: { title: 'Large Language Models as Optimizers' } })
    expect(added.cells.openProblem).toMatchObject({ found: true, status: 'VERIFIED' })

    // Adding it again replaces its row, it does not duplicate.
    await postPaper(new Request('http://x', json({ identifier: '10.48550/arXiv.2309.03409' })) as never, params)
    const list = await (await getMatrix(new Request('http://x') as never, params)).json()
    expect(list).toHaveLength(1)

    expect((await deleteRow(new Request('http://x', { method: 'DELETE' }) as never, ctx({ id: project.id, rowId: list[0].id }))).status).toBe(204)
    expect(await (await getMatrix(new Request('http://x') as never, params)).json()).toEqual([])
    expect((await deleteRow(new Request('http://x', { method: 'DELETE' }) as never, ctx({ id: project.id, rowId: 'nope' }))).status).toBe(404)
  })

  it('answers 503, not "fabricated", when the registries cannot be reached', async () => {
    script(true)
    const project = await createProject(userId, { title: 'M4 outage', ideaText: IDEA })
    const res = await postPaper(new Request('http://x', json({ identifier: '10.1038/nature14539' })) as never, ctx({ id: project.id }))
    expect(res.status).toBe(503)
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(0)
  })

  it('keeps a user-added paper when S3 runs again', async () => {
    script()
    const project = await createProject(userId, { title: 'M4 keep', ideaText: IDEA })
    const params = ctx({ id: project.id })
    await postPaper(new Request('http://x', json({ identifier: '10.1000/textbook' })) as never, params)
    await runAll(project.id, 'auto', { stages: ['s1', 's2', 's3'] })
    const titles = (await relatedWork().listRows(project.currentVersionId!)).map((r) => `${r.addedBy}:${r.source.title}`).sort()
    expect(titles).toEqual(['system:Large Language Models as Optimizers', 'user:A textbook on optimisation'])
  })
})
