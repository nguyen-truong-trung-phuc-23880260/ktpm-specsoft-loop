import 'dotenv/config'
import { afterAll, describe, expect, it } from 'vitest'
import { db } from '@/db/client'
import { GET as getSpec } from '@/app/api/projects/[id]/versions/[versionId]/spec/route'
import { PATCH as patchCard } from '@/app/api/projects/[id]/cards/[cardId]/route'
import { GET as listCardsRoute, POST as postCard } from '@/app/api/projects/[id]/cards/route'
import { DELETE as deleteProjectRoute, GET as getProjectRoute } from '@/app/api/projects/[id]/route'
import { GET as listVersionsRoute, POST as postVersion } from '@/app/api/projects/[id]/versions/route'
import { POST as postProject } from '@/app/api/projects/route'
import { DEV_USER_ID } from '@/lib/api'
import { dbAvailable } from './helpers/db'

const available = await dbAvailable()
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never

// `next/server` helpers used by two routes need a request context; the handlers below that call
// `connection()` are covered by the live app, so these tests use only the plain ones.
describe.skipIf(!available)('project API (route handlers, needs Postgres)', () => {
  const created: string[] = []
  afterAll(async () => {
    for (const id of created) await deleteProjectRoute(new Request('http://x') as never, ctx({ id }))
    await db().$disconnect()
  })

  it('creates a project, adds and edits cards, snapshots, and renders', async () => {
    const res = await postProject(new Request('http://x', json({ title: 'API demo', ideaText: 'idea' })))
    expect(res.status).toBe(201)
    const project = await res.json()
    created.push(project.id)
    expect(project.userId).toBe(DEV_USER_ID)
    const params = ctx({ id: project.id })

    const c = await postCard(new Request('http://x', json({ type: 'problem', title: 'P', body: 'old' })) as never, params)
    expect(c.status).toBe(201)
    const card = await c.json()
    expect(card.status).toBe('CONFIRMED')

    const s = await postVersion(new Request('http://x', json({ summary: 'first' })) as never, params)
    expect(s.status).toBe(201)
    const snap = await s.json()

    const p = await patchCard(
      new Request('http://x', { ...json({ body: 'new' }), method: 'PATCH' }) as never,
      ctx({ id: project.id, cardId: card.id }),
    )
    expect((await p.json()).body).toBe('new')

    const versions = await (await listVersionsRoute(new Request('http://x') as never, params)).json()
    expect(versions.map((v: { kind: string }) => v.kind)).toEqual(['working', 'snapshot'])

    const cards = await (await listCardsRoute(new Request('http://x') as never, params)).json()
    expect(cards).toHaveLength(1)

    const md = await (
      await getSpec(new Request('http://x') as never, ctx({ id: project.id, versionId: project.currentVersionId }))
    ).text()
    expect(md).toContain('- **P-1 P** (CONFIRMED): new')
    const oldMd = await (
      await getSpec(new Request('http://x') as never, ctx({ id: project.id, versionId: snap.id }))
    ).text()
    expect(oldMd).toContain('- **P-1 P** (CONFIRMED): old')

    expect((await getProjectRoute(new Request('http://x') as never, params)).status).toBe(200)
  })

  it('rejects bad input and unknown ids', async () => {
    expect((await postProject(new Request('http://x', json({ title: '' })))).status).toBe(400)
    const missing = ctx({ id: '00000000-0000-0000-0000-000000000000' })
    expect((await getProjectRoute(new Request('http://x') as never, missing)).status).toBe(404)
  })

  it('refuses to edit a read-only version', async () => {
    const project = await (await postProject(new Request('http://x', json({ title: 'F', ideaText: 'i' })))).json()
    created.push(project.id)
    const params = ctx({ id: project.id })
    await postVersion(new Request('http://x', json({ kind: 'final' })) as never, params)
    const res = await postCard(new Request('http://x', json({ type: 'risk', title: 'r' })) as never, params)
    expect(res.status).toBe(409) // current version is now the read-only final
  })
})
