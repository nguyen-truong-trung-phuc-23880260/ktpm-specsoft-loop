import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { DELETE as deleteRow } from '@/app/api/projects/[id]/research/[rowId]/route'
import { GET as getTable, POST as postLink } from '@/app/api/projects/[id]/research/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { createProject, deleteProject } from '@/db/repo/projects'
import { createSnapshot, loadSpecData } from '@/db/repo/versions'
import { renderSpec } from '@/domain/render-spec'
import { loadUseCases } from '@/eval/use-cases'
import { resetWeb, setWeb } from '@/lib/web'
import { runAll } from '@/orchestrator/stages'
import { research } from '@/research/store'
import { dbAvailable } from './helpers/db'
import { fakeWeb } from './helpers/memory-research'
import { scriptedAgents } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'
import { NEWTOOL, PRICING, scriptedS3, s3Web, THREAD } from './helpers/scripted-s3'

const available = await dbAvailable()
const userId = `test-m4-${Date.now()}`
const IDEA = loadUseCases()[0].idea
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never
const add = (body: unknown, params: never) => postLink(new Request('http://x', json(body)) as never, params)

function script(down = false) {
  const base = scriptedAgents()
  const s3 = scriptedS3()
  const respond = (prompt: string) => s3.respond(prompt) ?? base.respond(prompt)
  for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
  setWeb(fakeWeb({ ...s3Web(), down }).port)
}

describe.skipIf(!available)('M4: S3 research against Postgres (scripted model, fake web)', () => {
  afterEach(() => {
    resetModels()
    resetWeb()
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

    const rows = await research().listRows(versionId)
    expect(rows.map((r) => r.subjectName)).toEqual(['ClinicPing', 'Remindly', 'Sendwave'])
    const remindly = rows[1]
    expect(remindly.cells.pricing).toMatchObject({ status: 'VERIFIED', sourceId: remindly.sources[1].id })
    expect(remindly.sources[1]).toMatchObject({ url: PRICING, domain: 'remindly.example', pageKind: 'official' })
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(5)

    // Every filled cell has a stored check, with its page, verdict and checker.
    const checks = await db().evidenceCheck.findMany({ where: { versionId }, include: { source: true } })
    expect(checks).toHaveLength(10)
    expect(checks.every((c) => c.quoteFound && c.verdict === 'SUPPORTS')).toBe(true)
    expect(checks.filter((c) => c.rowId === remindly.id).map((c) => c.field).sort()).toEqual(['audience', 'limitation', 'pricing', 'what_it_does'])
    expect(checks.find((c) => c.rowId === remindly.id && c.field === 'pricing')!.source.url).toBe(PRICING)

    // The second run replaces rather than duplicates.
    await runAll(project.id, 'auto', { stages: ['s3'] })
    expect(await db().researchRow.count({ where: { versionId } })).toBe(3)
    expect(await db().evidenceCheck.count({ where: { versionId } })).toBe(10)
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(5)

    // A snapshot keeps its own copy; the rendered spec shows the table with quotes and their pages.
    const snap = await createSnapshot(project.id, { kind: 'snapshot', summary: 'after S3' }, 'user')
    expect(await db().researchRow.count({ where: { versionId: snap.id } })).toBe(3)
    expect(await db().evidenceCheck.count({ where: { versionId: snap.id } })).toBe(10)
    const spec = renderSpec('M4 demo', await loadSpecData(snap.id))
    expect(spec).toContain(`quote: "Starter costs $29 per month", source: ${PRICING}`)
    expect(spec).toContain('Technologies:\n- **Sendwave**')
    expect(spec).not.toContain(THREAD)
  })

  it('serves the table over HTTP, adds a link, refuses unusable ones (422) and removes a row', async () => {
    script()
    const project = await createProject(userId, { title: 'M4 routes', ideaText: IDEA })
    const params = ctx({ id: project.id })
    const list = async () => (await getTable(new Request('http://x') as never, params)).json()

    expect(await list()).toEqual([])

    for (const url of ['http://localhost:3000/api/projects', 'file:///etc/passwd', 'http://127.0.0.1/', 'not a link']) {
      expect((await add({ url }, params)).status, url).toBe(422)
    }
    const unreadable = await add({ url: THREAD }, params)
    expect(unreadable.status).toBe(422)
    expect((await unreadable.json()).error).toMatch(/can't be read/)
    const elsewhere = await add({ url: NEWTOOL, name: 'SomethingElse' }, params)
    expect(elsewhere.status).toBe(422)
    expect((await elsewhere.json()).error).toMatch(/never mentions "SomethingElse"/)
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(0)

    // A readable page is added with its quotes, flagged as added by the user. No scheme means https.
    const ok = await add({ url: 'newtool.example/pricing' }, params)
    expect(ok.status).toBe(201)
    const added = (await ok.json()).row
    expect(added).toMatchObject({ addedBy: 'user', subjectName: 'NewTool', subjectKind: 'product', sources: [{ url: NEWTOOL }] })
    expect(added.cells.pricing).toMatchObject({ found: true, status: 'VERIFIED' })

    // Adding it again replaces its row, it does not duplicate.
    await add({ url: `${NEWTOOL}?utm_source=x` }, params)
    const rows = await list()
    expect(rows).toHaveLength(1)

    expect((await deleteRow(new Request('http://x', { method: 'DELETE' }) as never, ctx({ id: project.id, rowId: rows[0].id }))).status).toBe(204)
    expect(await list()).toEqual([])
    expect((await deleteRow(new Request('http://x', { method: 'DELETE' }) as never, ctx({ id: project.id, rowId: 'nope' }))).status).toBe(404)
  })

  it('answers 503, not "unreadable", when the provider is down', async () => {
    script(true)
    const project = await createProject(userId, { title: 'M4 outage', ideaText: IDEA })
    const res = await add({ url: NEWTOOL }, ctx({ id: project.id }))
    expect(res.status).toBe(503)
    expect(await db().source.count({ where: { projectId: project.id } })).toBe(0)
  })

  it('keeps a row the user added when S3 runs again', async () => {
    script()
    const project = await createProject(userId, { title: 'M4 keep', ideaText: IDEA })
    await add({ url: NEWTOOL }, ctx({ id: project.id }))
    await runAll(project.id, 'auto', { stages: ['s1', 's2', 's3'] })
    const titles = (await research().listRows(project.currentVersionId!)).map((r) => `${r.addedBy}:${r.subjectName}`).sort()
    expect(titles).toEqual(['system:ClinicPing', 'system:Remindly', 'system:Sendwave', 'user:NewTool'])
  })
})
