import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { GET as getJudgesRoute } from '@/app/api/projects/[id]/judges/route'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { listCards, updateCard } from '@/db/repo/cards'
import { createProject, deleteProject } from '@/db/repo/projects'
import { loadSpecData, listVersions } from '@/db/repo/versions'
import { JUDGES } from '@/domain/judges'
import { renderSections } from '@/domain/render-spec'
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
import { scriptedS67 } from './helpers/scripted-s67'
import { finding, scores, scriptedS89 } from './helpers/scripted-s89'

const available = await dbAvailable()
const userId = `test-m8-${Date.now()}`
const EXAMPLE: Resources = { teamSize: 2, hoursPerWeekEach: 15, deadlineWeeks: 10, monthlyBudgetUsd: 50 }
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never

describe.skipIf(!available)('M8: S8 Spec + S9 Judges against Postgres (scripted model, fake web)', () => {
  afterEach(() => {
    resetModels()
    resetWeb()
  })
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  it('renders all 15 sections from a snapshot, judges it, and notices a later change', async () => {
    const s89 = scriptedS89({
      edit: (texts) => texts.map((t) => ({ id: t.id, text: `${t.text.replace(/\.$/, '')} .` })),
      judge: (judge) => ({
        findings: judge === 'design' || judge === 'requirements' ? [finding('The reminder has no retry when sending fails', ['FR-1'])] : [],
        scores: scores(judge, 7),
      }),
    })
    const base = scriptedAgents()
    const s3 = scriptedS3()
    const s45 = scriptedS45()
    const s67 = scriptedS67({ hours: 6 })
    const respond = (prompt: string) => s89.respond(prompt) ?? s45.respond(prompt) ?? s67.respond(prompt) ?? s3.respond(prompt) ?? base.respond(prompt)
    for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
    for (const judge of JUDGES) setModel(`judge:${judge}`, scriptedModel(respond))
    setWeb(fakeWeb(s3Web()).port)

    const project = await createProject(userId, { title: 'M8 demo', ideaText: loadUseCases()[0].idea, resources: EXAMPLE })
    const id = project.id
    const outcomes = await runAll(id, 'auto', { stages: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'] })
    expect(outcomes.map((o) => `${o.status} ${o.error ?? ''}`.trim())).toEqual(Array(9).fill('success'))

    const snapshot = (await listVersions(id)).find((v) => v.kind === 'snapshot')!
    const data = await loadSpecData(snapshot.id)
    const sections = renderSections(data)
    expect(sections.filter((s) => s.markdown === '_Not yet generated._').map((s) => s.title)).toEqual([])
    expect(sections[12].markdown).toContain('| From | Requirement | Priority | Design | Tasks |')
    expect(sections[8].markdown).toContain('Personal data: yes')
    expect(data.checks!.length).toBeGreaterThan(0)

    const round = async () => (await getJudgesRoute(new Request('http://x') as never, ctx({ id }))).json()
    const first = await round()
    expect(first).toMatchObject({ round: 1, versionId: snapshot.id, outdated: false, changedCardIds: [] })
    expect(first.reports.map((r: { judge: string }) => r.judge)).toEqual(JUDGES)
    expect(first.consensus[0].judges).toEqual(['requirements', 'design'])

    const flagged = (await listCards(project.currentVersionId!)).find((c) => c.key === 'FR-1')!
    expect(first.consensus[0].targetCardIds).toEqual([flagged.id])
    await updateCard(project.currentVersionId!, flagged.id, { title: 'Send the reminder twice' }, 'user')
    expect(await round()).toMatchObject({ outdated: true, changedCardIds: [flagged.id] })
  }, 60_000)
})
