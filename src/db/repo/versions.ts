import { db } from '../client'
import { diffSpecs } from '@/domain/diff'
import type { DecisionData, SpecData } from '@/domain/render-spec'
import type { CellStatus } from '@/domain/related-work'
import { RephrasingRecord } from '@/domain/rephrase'
import type { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { DecisionAnswer, DecisionRequest, type CreateSnapshotInput } from '@/domain/schemas'
import { ConflictError, NotFoundError } from './errors'
import { toCard } from './cards'
import { listDecisions } from './decisions'
import { relatedWork } from '@/related-work/store'

export async function getVersion(id: string) {
  const version = await db().specVersion.findUnique({ where: { id } })
  if (!version) throw new NotFoundError(`Version ${id} not found`)
  return version
}

export function listVersions(projectId: string) {
  return db().specVersion.findMany({ where: { projectId }, orderBy: { number: 'asc' } })
}

const pick = (c: { text: string; quote: string; status: CellStatus }) => ({ text: c.text, quote: c.quote, status: c.status })

/** The decisions answered up to `until`, in the shape the history section renders. */
async function decisionHistory(projectId: string, until: Date | null): Promise<DecisionData[]> {
  const rows = await listDecisions(projectId)
  return rows.flatMap((d) => {
    const request = DecisionRequest.safeParse(d.request)
    const answer = DecisionAnswer.safeParse(d.answer)
    if (!request.success || !answer.success || !d.answeredAt || (until && d.answeredAt > until)) return []
    return [{ id: d.id, stage: d.stage, request: request.data, answer: answer.data, decidedBy: d.decidedBy ?? 'user', createdAt: d.createdAt.toISOString() }]
  })
}

/** Everything the renderer and the differ need for one version. */
export async function loadSpecData(versionId: string): Promise<SpecData> {
  const version = await getVersion(versionId)
  const [project, cards, links, issues, decisions] = await Promise.all([
    db().project.findUniqueOrThrow({ where: { id: version.projectId } }),
    db().card.findMany({ where: { versionId }, orderBy: { createdAt: 'asc' } }),
    db().cardLink.findMany({ where: { versionId } }),
    db().issue.findMany({ where: { versionId } }),
    // A frozen version shows the history as it was when the version was made.
    decisionHistory(version.projectId, version.kind === 'working' ? null : version.createdAt),
  ])
  const rephrasing = RephrasingRecord.safeParse(project.rephrasing)
  const matrix = await relatedWork().listRows(versionId)
  return {
    relatedWork: matrix.map((r) => ({
      id: r.id,
      title: r.source.title,
      authors: r.source.authors,
      year: r.source.year,
      venue: r.source.venue,
      doi: r.source.externalIds.doi,
      arxiv: r.source.externalIds.arxiv,
      credibilityLevel: r.source.credibility?.level,
      warnings: r.source.credibility?.warnings ?? [],
      cells: {
        whatItDid: pick(r.cells.whatItDid),
        feedbackUsed: pick(r.cells.feedbackUsed),
        openProblem: pick(r.cells.openProblem),
      },
    })),
    cards: cards.map(toCard),
    links: links.map((l) => ({ id: l.id, fromCardId: l.fromCardId, toCardId: l.toCardId, relation: l.relation })),
    rephrasing: rephrasing.success ? rephrasing.data : null,
    issues: issues.map((i) => ({ id: i.id, description: i.description, status: i.status })),
    decisions,
  }
}

/**
 * Immutable copy of the working version. Rows keep their ids, so a later diff matches them.
 * The working version stays current and mutable. `kind: 'final'` also confirms the project.
 * Later milestones add the other version-scoped tables (related work, evidence, feasibility...)
 * to the copy list below.
 */
export async function createSnapshot(projectId: string, input: z.infer<typeof CreateSnapshotInput>, createdBy: 'system' | 'user') {
  return db().$transaction(async (tx) => {
    const project = await tx.project.findUnique({ where: { id: projectId } })
    if (!project) throw new NotFoundError(`Project ${projectId} not found`)
    if (project.status === 'confirmed') throw new ConflictError('The project is already final and read-only.')
    if (!project.currentVersionId) throw new ConflictError('The project has no working version.')

    const working = await tx.specVersion.findUniqueOrThrow({ where: { id: project.currentVersionId } })
    const last = await tx.specVersion.aggregate({ where: { projectId }, _max: { number: true } })

    const snapshot = await tx.specVersion.create({
      data: {
        projectId,
        number: (last._max.number ?? 0) + 1,
        parentVersionId: working.id,
        kind: input.kind,
        createdBy,
        summary: input.summary,
      },
    })

    const [cards, links, issues, matrixRows, checks] = await Promise.all([
      tx.card.findMany({ where: { versionId: working.id } }),
      tx.cardLink.findMany({ where: { versionId: working.id } }),
      tx.issue.findMany({ where: { versionId: working.id } }),
      tx.relatedWorkRow.findMany({ where: { versionId: working.id } }),
      tx.evidenceCheck.findMany({ where: { versionId: working.id } }),
    ])
    const retarget = <T extends { versionId: string }>(rows: T[]) =>
      rows.map((row) => ({ ...row, versionId: snapshot.id }))

    // Json columns read back as JsonValue; a stored SQL NULL must be re-sent as Prisma.JsonNull.
    const json = (v: Prisma.JsonValue) => (v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue))
    await tx.card.createMany({
      data: retarget(cards).map((c) => ({
        ...c,
        data: json(c.data),
        sourceIds: json(c.sourceIds),
        history: json(c.history),
        generatedBy: json(c.generatedBy),
      })),
    })
    await tx.cardLink.createMany({ data: retarget(links) })
    await tx.issue.createMany({ data: retarget(issues) })

    await tx.relatedWorkRow.createMany({ data: retarget(matrixRows).map((r) => ({ ...r, evidenceQuotes: json(r.evidenceQuotes) })) })
    await tx.evidenceCheck.createMany({ data: retarget(checks) })

    if (input.kind === 'final') {
      await tx.project.update({ where: { id: projectId }, data: { status: 'confirmed', currentVersionId: snapshot.id } })
    }
    return snapshot
  })
}

/** Structured diff of cards and links by id, plus word-level diff of each rendered section. */
export async function diffVersions(fromVersionId: string, toVersionId: string) {
  const [from, to] = await Promise.all([getVersion(fromVersionId), getVersion(toVersionId)])
  if (from.projectId !== to.projectId) throw new ConflictError('Versions belong to different projects.')
  const [before, after] = await Promise.all([loadSpecData(from.id), loadSpecData(to.id)])
  return diffSpecs(before, after)
}
