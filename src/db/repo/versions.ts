import { db } from '../client'
import { diffSpecs } from '@/domain/diff'
import { ProseEdit } from '@/domain/prose'
import type { DecisionData, ProposalData, ResearchData, SpecCheck, SpecData } from '@/domain/render-spec'
import { RephrasingRecord } from '@/domain/rephrase'
import { CELL_KEYS } from '@/domain/research'
import { cellWarnings, PageKind } from '@/domain/web-page'
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { DecisionAnswer, DecisionRequest, EvidenceVerdict, type CreateSnapshotInput } from '@/domain/schemas'
import { ConflictError, NotFoundError } from './errors'
import { assertWorking, toCard } from './cards'
import { listDecisions } from './decisions'
import { getFeasibility } from './feasibility'
import { research, type ResearchRowView } from '@/research/store'

export async function getVersion(id: string) {
  const version = await db().specVersion.findUnique({ where: { id } })
  if (!version) throw new NotFoundError(`Version ${id} not found`)
  return version
}

export function listVersions(projectId: string) {
  return db().specVersion.findMany({ where: { projectId }, orderBy: { number: 'asc' } })
}

/** A table row as the renderer sees it; warnings are judged as of `asOf`. */
function researchData(row: ResearchRowView, asOf: Date): ResearchData {
  const sources = new Map(row.sources.map((s) => [s.id, s]))
  const cells = {} as ResearchData['cells']
  for (const key of CELL_KEYS) {
    const { text, quote, status, sourceId } = row.cells[key]
    const source = sources.get(sourceId ?? '')
    cells[key] = { text, quote, status, url: source?.url, warnings: source ? cellWarnings(key, row.subjectKind, source, asOf) : [] }
  }
  return { id: row.id, name: row.subjectName, kind: row.subjectKind, url: sources.get(row.primarySourceId)?.url ?? '', cells }
}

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

/** The change proposals the user accepted or rejected up to `until`. */
async function proposalHistory(projectId: string, until: Date | null): Promise<ProposalData[]> {
  const rows = await db().changeProposal.findMany({
    where: { projectId, status: { in: ['accepted', 'rejected'] }, decidedAt: until ? { lte: until } : { not: null } },
  })
  return rows.map((p) => ({
    id: p.id,
    origin: p.origin,
    summary: p.summary,
    status: p.status as ProposalData['status'],
    decidedAt: p.decidedAt!.toISOString(),
  }))
}

/** Every evidence check of a version, of table cells and of statements on cards. */
async function checkData(versionId: string): Promise<SpecCheck[]> {
  const rows = await db().evidenceCheck.findMany({ where: { versionId }, include: { source: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  return rows.map((r) => ({
    id: r.id,
    cardId: r.cardId,
    rowId: r.rowId,
    field: r.field,
    statement: r.statement,
    quote: r.quote,
    quoteFound: r.quoteFound,
    verdict: EvidenceVerdict.parse(r.verdict),
    url: r.source.url,
    pageKind: PageKind.parse(r.source.pageKind),
  }))
}

/** Replaces the editor's wording for the working version's spec. */
export async function saveProse(versionId: string, edits: ProseEdit[]) {
  await assertWorking(versionId)
  await db().specVersion.update({ where: { id: versionId }, data: { prose: edits } })
}

/** Everything the renderer and the differ need for one version. */
export async function loadSpecData(versionId: string): Promise<SpecData> {
  const version = await getVersion(versionId)
  // A frozen version shows the history as it was when the version was made.
  const until = version.kind === 'working' ? null : version.createdAt
  const [project, cards, links, issues, decisions, proposals] = await Promise.all([
    db().project.findUniqueOrThrow({ where: { id: version.projectId } }),
    db().card.findMany({ where: { versionId }, orderBy: { createdAt: 'asc' } }),
    db().cardLink.findMany({ where: { versionId } }),
    db().issue.findMany({ where: { versionId } }),
    decisionHistory(version.projectId, until),
    proposalHistory(version.projectId, until),
  ])
  const rephrasing = RephrasingRecord.safeParse(project.rephrasing)
  const rows = await research().listRows(versionId)
  const feasibility = await getFeasibility(versionId)
  // A frozen version keeps the warnings it had, so it always renders the same text.
  const asOf = version.kind === 'working' ? new Date() : version.createdAt
  return {
    checks: await checkData(versionId),
    prose: z.array(ProseEdit).catch([]).parse(version.prose),
    research: rows.map((r) => researchData(r, asOf)),
    feasibility,
    cards: cards.map(toCard),
    links: links.map((l) => ({ id: l.id, fromCardId: l.fromCardId, toCardId: l.toCardId, relation: l.relation })),
    rephrasing: rephrasing.success ? rephrasing.data : null,
    issues: issues.map((i) => ({ id: i.id, description: i.description, status: i.status })),
    decisions,
    proposals,
  }
}

/**
 * Immutable copy of the working version. Rows keep their ids, so a later diff matches them.
 * The working version stays current and mutable. `kind: 'final'` also confirms the project.
 * A later version-scoped table (one with a `(version_id, id)` key) must be added to the copy list
 * below. Judge rounds are not copied: they belong to the version they judged.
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
        prose: working.prose as Prisma.InputJsonValue,
      },
    })

    const [cards, links, issues, researchRows, checks, feasibility] = await Promise.all([
      tx.card.findMany({ where: { versionId: working.id } }),
      tx.cardLink.findMany({ where: { versionId: working.id } }),
      tx.issue.findMany({ where: { versionId: working.id } }),
      tx.researchRow.findMany({ where: { versionId: working.id } }),
      tx.evidenceCheck.findMany({ where: { versionId: working.id } }),
      tx.feasibilityReport.findMany({ where: { versionId: working.id } }),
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

    await tx.researchRow.createMany({ data: retarget(researchRows).map((r) => ({ ...r, cells: json(r.cells) })) })
    await tx.evidenceCheck.createMany({ data: retarget(checks) })
    await tx.feasibilityReport.createMany({
      data: retarget(feasibility).map((r) => ({ ...r, inputs: json(r.inputs), estimates: json(r.estimates), suggestions: json(r.suggestions) })),
    })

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

/** The frozen copies on both sides of the last revision round, and what differs between them. */
export async function latestRevision(projectId: string) {
  const versions = await listVersions(projectId)
  const after = versions.findLast((v) => v.summary.startsWith('After revision round '))
  if (!after) return null
  const round = after.summary.slice('After revision round '.length)
  const before = versions.findLast((v) => v.number < after.number && v.summary === `Before revision round ${round}`)
  if (!before) return null
  const ref = ({ id, number }: typeof after) => ({ id, number })
  return { before: ref(before), after: ref(after), diff: await diffVersions(before.id, after.id) }
}
