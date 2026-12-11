import 'dotenv/config'
import { afterAll, describe, expect, it } from 'vitest'
import { db } from '@/db/client'
import { createCard, listCards, setCardStatus, updateCard } from '@/db/repo/cards'
import { ConflictError } from '@/db/repo/errors'
import { addLink } from '@/db/repo/links'
import { createProject, deleteProject, getProject } from '@/db/repo/projects'
import { finishStageRun, projectUsage, recordStageRun, recordUsage } from '@/db/repo/runs'
import { createSnapshot, diffVersions, listVersions } from '@/db/repo/versions'
import { CardRuleError } from '@/domain/card-rules'
import { dbAvailable } from './helpers/db'

const available = await dbAvailable()
const userId = `test-${Date.now()}`

describe.skipIf(!available)('projects, cards and versions (needs Postgres)', () => {
  afterAll(async () => {
    const projects = await db().project.findMany({ where: { userId } })
    for (const p of projects) await deleteProject(p.id)
  })

  async function newProject() {
    const project = await createProject(userId, { title: 'Demo', ideaText: 'Prompt optimisation with LLM feedback' })
    return { project, versionId: project.currentVersionId! }
  }

  it('creates a project with a working version', async () => {
    const { project, versionId } = await newProject()
    expect(project.status).toBe('draft')
    const versions = await listVersions(project.id)
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ id: versionId, number: 1, kind: 'working' })
  })

  it('adds and edits cards; user work is CONFIRMED, system work is PROPOSED', async () => {
    const { versionId } = await newProject()
    const mine = await createCard(versionId, { type: 'problem', title: 'P', body: '' }, 'user')
    const suggested = await createCard(versionId, { type: 'claim', title: 'C', body: '' }, 'system')
    expect(mine.status).toBe('CONFIRMED')
    expect(suggested.status).toBe('PROPOSED')

    const edited = await updateCard(versionId, suggested.id, { body: 'now with detail' }, 'user')
    expect(edited).toMatchObject({ body: 'now with detail', status: 'CONFIRMED' })

    await expect(updateCard(versionId, mine.id, { title: 'x' }, 'system')).rejects.toThrow(CardRuleError)
    await expect(setCardStatus(versionId, mine.id, 'UNSUPPORTED', 'system')).rejects.toThrow(CardRuleError)
    expect(await listCards(versionId)).toHaveLength(2)

    const row = await db().card.findUniqueOrThrow({ where: { versionId_id: { versionId, id: suggested.id } } })
    expect((row.history as unknown[]).length).toBe(2) // created + edited
  })

  it('snapshots the working version and diffs it structurally', async () => {
    const { project, versionId } = await newProject()
    const a = await createCard(versionId, { type: 'problem', title: 'Problem', body: 'old text' }, 'user')
    const b = await createCard(versionId, { type: 'claim', title: 'Claim', body: '' }, 'user')
    await addLink(versionId, b.id, a.id, 'depends_on')

    const snap = await createSnapshot(project.id, { kind: 'snapshot', summary: 'after S8' }, 'user')
    expect(snap).toMatchObject({ number: 2, kind: 'snapshot', parentVersionId: versionId })
    expect(await listCards(snap.id)).toHaveLength(2) // same ids, copied
    expect((await getProject(project.id)).currentVersionId).toBe(versionId) // working stays current

    // Snapshots are immutable.
    await expect(updateCard(snap.id, a.id, { title: 'nope' }, 'user')).rejects.toThrow(ConflictError)

    // Change the working version, then diff snapshot -> working.
    await updateCard(versionId, a.id, { body: 'new text' }, 'user')
    await createCard(versionId, { type: 'risk', title: 'Risk', body: '' }, 'user')
    const diff = await diffVersions(snap.id, versionId)

    expect(diff.cards.changed.map((c) => c.id)).toEqual([a.id])
    expect(diff.cards.changed[0].changes.map((c) => c.field)).toEqual(['body'])
    expect(diff.cards.added).toHaveLength(1)
    expect(diff.cards.removed).toHaveLength(0)
    expect(diff.links.added).toHaveLength(0)
    expect(diff.sections.filter((s) => s.changed).map((s) => s.section)).toEqual([
      'Problem statement',
      'Risks and limitations',
    ])

    // Snapshot vs. an unchanged copy is empty.
    const again = await createSnapshot(project.id, { kind: 'snapshot', summary: '' }, 'user')
    expect((await diffVersions(again.id, versionId)).isEmpty).toBe(true)
  })

  it('a final version confirms the project and freezes it', async () => {
    const { project } = await newProject()
    const final = await createSnapshot(project.id, { kind: 'final', summary: 'done' }, 'user')
    const updated = await getProject(project.id)
    expect(updated).toMatchObject({ status: 'confirmed', currentVersionId: final.id })
    await expect(createCard(final.id, { type: 'risk', title: 'r', body: '' }, 'user')).rejects.toThrow(ConflictError)
    await expect(createSnapshot(project.id, { kind: 'snapshot', summary: '' }, 'user')).rejects.toThrow(ConflictError)
  })

  it('records stage runs and usage', async () => {
    const { project, versionId } = await newProject()
    const run = await recordStageRun({
      projectId: project.id, versionId, stage: 's1', runId: 'run-1', workflowId: 's1-rephrase', mode: 'auto',
    })
    expect((await finishStageRun(run.id, 'success')).finishedAt).not.toBeNull()
    await recordUsage({ projectId: project.id, stage: 's1', model: 'm', inputTokens: 10, outputTokens: 5, costUsd: 0.01, latencyMs: 100 })
    await recordUsage({ projectId: project.id, stage: 's1', model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0.02, latencyMs: 50 })
    const usage = await projectUsage(project.id)
    expect(usage.tokens).toBe(17)
    expect(usage.costUsd).toBeCloseTo(0.03)
  })
})
