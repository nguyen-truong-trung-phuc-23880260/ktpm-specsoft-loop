import 'dotenv/config'
import { afterAll, describe, expect, it } from 'vitest'
import { db } from '@/db/client'
import { createCard, deleteCard, listCards, replaceStageCards, setCardStatus, updateCard } from '@/db/repo/cards'
import { ConflictError } from '@/db/repo/errors'
import { createIssues, listIssues } from '@/db/repo/issues'
import { addLink } from '@/db/repo/links'
import { createProject, deleteProject, getProject } from '@/db/repo/projects'
import { finishStageRun, projectUsage, recordStageRun, recordUsage } from '@/db/repo/runs'
import { createSnapshot, diffVersions, listVersions, loadSpecData } from '@/db/repo/versions'
import { CardRuleError } from '@/domain/card-rules'
import { renderSpec } from '@/domain/render-spec'
import { dbAvailable } from './helpers/db'

const available = await dbAvailable()
const userId = `test-${Date.now()}`

describe.skipIf(!available)('projects, cards and versions (needs Postgres)', () => {
  afterAll(async () => {
    const projects = await db().project.findMany({ where: { userId } })
    for (const p of projects) await deleteProject(p.id)
  })

  async function newProject() {
    const project = await createProject(userId, { title: 'Demo', ideaText: 'An app that helps small clinics reduce missed appointments' })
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
    const suggested = await createCard(versionId, { type: 'feature', title: 'F', body: '' }, 'system')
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
    const b = await createCard(versionId, { type: 'feature', title: 'Reminder', body: '' }, 'user')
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
      'Problem, goals and success metrics',
      'Risks, assumptions and open issues',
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

  it('gives cards created at the same time different keys', async () => {
    const { versionId } = await newProject()
    const cards = await Promise.all(Array.from({ length: 5 }, () => createCard(versionId, { type: 'requirement', title: 'R', body: '' }, 'user')))
    expect(cards.map((c) => c.key).sort()).toEqual(['FR-1', 'FR-2', 'FR-3', 'FR-4', 'FR-5'])
  })

  it('never reuses a key when a stage runs again, and a snapshot keeps the keys', async () => {
    const { project, versionId } = await newProject()
    const drafts = [{ ref: 'f', type: 'feature' as const, title: 'Reminder', body: '', status: 'PROPOSED' as const }]
    const run = () => replaceStageCards(versionId, 's2', drafts, [], { model: 'm', promptVersion: '1' })
    expect((await run()).cards[0].key).toBe('F-1')
    expect((await run()).cards[0].key).toBe('F-2')
    await deleteCard(versionId, (await listCards(versionId))[0].id)
    expect((await createCard(versionId, { type: 'feature', title: 'Mine', body: '' }, 'user')).key).toBe('F-3')

    const snap = await createSnapshot(project.id, { kind: 'snapshot', summary: '' }, 'user')
    expect((await listCards(snap.id)).map((c) => c.key)).toEqual(['F-3'])
    expect((await diffVersions(snap.id, versionId)).isEmpty).toBe(true)
  })

  it('checks card data against its type and logs the change', async () => {
    const { versionId } = await newProject()
    const feature = await createCard(versionId, { type: 'feature', title: 'Reminder', body: '' }, 'user')
    await expect(updateCard(versionId, feature.id, { data: { priority: 'soon' } }, 'user')).rejects.toThrow()
    expect((await updateCard(versionId, feature.id, { data: { priority: 'must' } }, 'user')).data).toEqual({ priority: 'must' })
    const row = await db().card.findUniqueOrThrow({ where: { versionId_id: { versionId, id: feature.id } } })
    expect((row.history as { changes: object }[]).at(-1)!.changes).toHaveProperty('data')
  })

  it('keeps the issues in a snapshot', async () => {
    const { project, versionId } = await newProject()
    await createIssues(versionId, [{ cardId: null, kind: 'missing', description: 'No privacy rule yet', impact: 2 }])
    const snap = await createSnapshot(project.id, { kind: 'snapshot', summary: '' }, 'user')
    expect((await listIssues(snap.id)).map((i) => i.description)).toEqual(['No privacy rule yet'])
    expect(renderSpec('Demo', await loadSpecData(snap.id))).toContain('No privacy rule yet')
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
