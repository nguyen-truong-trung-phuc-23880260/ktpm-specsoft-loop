import { randomUUID } from 'node:crypto'
import { db } from '@/db/client'
import { assertWorking } from '@/db/repo/cards'
import { NotFoundError } from '@/db/repo/errors'
import type { Credibility } from '@/domain/credibility'
import { dedupePapers, isPeerReviewed, mergePapers, paperKeys, PaperMeta } from '@/domain/paper'
import { CELL_KEYS, FIELD_NAMES, MatrixCells, type CheckInput } from '@/domain/related-work'
import type { Prisma } from '@/generated/prisma/client'

export type SourceView = PaperMeta & { id: string; credibility: Credibility | null }

export type MatrixRow = {
  id: string
  versionId: string
  source: SourceView
  relevance: number | null
  addedBy: 'system' | 'user'
  cells: MatrixCells
}

export type RowInput = {
  paper: PaperMeta
  credibility: Credibility
  relevance: number | null
  cells: MatrixCells
  checks: CheckInput[]
  addedBy: 'system' | 'user'
}

/** The related-work matrix in the database. A seam, so workflow tests run without Postgres. */
export type RelatedWorkStore = {
  /** Saves rows (and their sources and evidence checks). `replaceSystem` first removes the rows an earlier run produced. */
  saveRows(projectId: string, versionId: string, rows: RowInput[], options: { replaceSystem: boolean }): Promise<MatrixRow[]>
  listRows(versionId: string): Promise<MatrixRow[]>
  deleteRow(versionId: string, rowId: string): Promise<void>
}

type SourceRow = Awaited<ReturnType<ReturnType<typeof db>['source']['findFirstOrThrow']>>

function toSource(row: SourceRow): SourceView {
  return {
    id: row.id,
    externalIds: row.externalIds as PaperMeta['externalIds'],
    title: row.title,
    authors: row.authors as string[],
    year: row.year,
    venue: row.venue,
    venueType: (row.venueType ?? 'unknown') as PaperMeta['venueType'],
    citationCount: row.citationCount,
    abstract: row.abstract,
    oaUrl: row.oaUrl,
    retracted: row.retracted,
    providers: [],
    credibility: (row.credibility as Credibility | null) ?? null,
  }
}

/** One source row per paper per project: a paper found again (or added by hand) reuses and refreshes its row. */
async function upsertSource(projectId: string, paper: PaperMeta, credibility: Credibility): Promise<string> {
  const existing = await db().source.findMany({ where: { projectId } })
  const keys = new Set(paperKeys(paper))
  const hit = existing.find((row) => paperKeys({ externalIds: row.externalIds as PaperMeta['externalIds'], title: row.title }).some((k) => keys.has(k)))
  const merged = hit ? mergePapers({ ...toSource(hit), providers: [] }, paper) : paper
  const data = {
    externalIds: merged.externalIds as Prisma.InputJsonValue,
    title: merged.title,
    authors: merged.authors as Prisma.InputJsonValue,
    year: merged.year,
    venue: merged.venue,
    venueType: merged.venueType,
    isPeerReviewed: isPeerReviewed(merged.venueType),
    citationCount: merged.citationCount,
    abstract: merged.abstract,
    oaUrl: merged.oaUrl,
    retracted: merged.retracted,
    credibility: credibility as unknown as Prisma.InputJsonValue,
    fetchedAt: new Date(),
  }
  if (hit) {
    await db().source.update({ where: { id: hit.id }, data })
    return hit.id
  }
  return (await db().source.create({ data: { ...data, projectId } })).id
}

async function loadRows(versionId: string): Promise<MatrixRow[]> {
  const rows = await db().relatedWorkRow.findMany({ where: { versionId }, include: { source: true } })
  return rows
    .map((r) => ({
      id: r.id,
      versionId: r.versionId,
      source: toSource(r.source),
      relevance: r.relevance,
      addedBy: r.addedBy as 'system' | 'user',
      cells: MatrixCells.parse(r.evidenceQuotes),
    }))
    .sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0) || (b.source.credibility?.score ?? 0) - (a.source.credibility?.score ?? 0) || a.source.title.localeCompare(b.source.title))
}

export const databaseRelatedWork: RelatedWorkStore = {
  async saveRows(projectId, versionId, rows, options) {
    await assertWorking(versionId)
    const prepared: { row: RowInput; sourceId: string }[] = []
    for (const row of dedupeRows(rows)) prepared.push({ row, sourceId: await upsertSource(projectId, row.paper, row.credibility) })

    await db().$transaction(async (tx) => {
      const old = await tx.relatedWorkRow.findMany({ where: { versionId } })
      // A row for the same paper is replaced; so are all system rows when a stage re-runs. Rows the user added stay.
      const incoming = new Set(prepared.map((p) => p.sourceId))
      const drop = old.filter((r) => incoming.has(r.sourceId) || (options.replaceSystem && r.addedBy === 'system')).map((r) => r.id)
      if (drop.length) {
        await tx.evidenceCheck.deleteMany({ where: { versionId, rowId: { in: drop } } })
        await tx.relatedWorkRow.deleteMany({ where: { versionId, id: { in: drop } } })
      }
      for (const { row, sourceId } of prepared) {
        const id = randomUUID()
        await tx.relatedWorkRow.create({
          data: {
            id,
            versionId,
            sourceId,
            whatItDid: row.cells.whatItDid.text,
            feedbackUsed: row.cells.feedbackUsed.text,
            openProblem: row.cells.openProblem.text,
            evidenceQuotes: row.cells as unknown as Prisma.InputJsonValue,
            relevance: row.relevance,
            addedBy: row.addedBy,
          },
        })
        for (const c of row.checks) {
          await tx.evidenceCheck.create({
            data: {
              id: randomUUID(),
              versionId,
              rowId: id,
              field: FIELD_NAMES[c.field],
              statement: c.statement,
              sourceId,
              quote: c.quote,
              quoteFound: c.found,
              verdict: c.verdict,
              rationale: c.rationale,
              checkerModel: c.checkerModel,
            },
          })
        }
      }
    })
    const saved = new Set(prepared.map((p) => p.sourceId))
    return (await loadRows(versionId)).filter((r) => saved.has(r.source.id))
  },

  listRows: loadRows,

  async deleteRow(versionId, rowId) {
    await assertWorking(versionId)
    const row = await db().relatedWorkRow.findUnique({ where: { versionId_id: { versionId, id: rowId } } })
    if (!row) throw new NotFoundError(`Related-work row ${rowId} not found`)
    await db().$transaction([
      db().evidenceCheck.deleteMany({ where: { versionId, rowId } }),
      db().relatedWorkRow.delete({ where: { versionId_id: { versionId, id: rowId } } }),
    ])
  },
}

/** Two rows of one paper in one save: keep the first. */
function dedupeRows(rows: RowInput[]): RowInput[] {
  const kept = dedupePapers(rows.map((r) => r.paper))
  return kept.flatMap((p) => {
    const row = rows.find((r) => paperKeys(r.paper).some((k) => paperKeys(p).includes(k)))
    return row ? [{ ...row, paper: p }] : []
  })
}

let current: RelatedWorkStore = databaseRelatedWork

/** Tests without a database swap in an in-memory store. */
export function setRelatedWorkStore(store: RelatedWorkStore): void {
  current = store
}

export function resetRelatedWorkStore(): void {
  current = databaseRelatedWork
}

export function relatedWork(): RelatedWorkStore {
  return current
}

export { CELL_KEYS }
export type { CheckInput }
