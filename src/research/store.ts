import { randomUUID } from 'node:crypto'
import { db } from '@/db/client'
import { assertWorking } from '@/db/repo/cards'
import { NotFoundError } from '@/db/repo/errors'
import { FIELD_NAMES, ResearchCells, planReplace, type CheckInput } from '@/domain/research'
import { domainOf, PageKind, SubjectKind, Trust } from '@/domain/web-page'
import type { Prisma } from '@/generated/prisma/client'

export type SourceView = {
  id: string
  url: string
  domain: string
  title: string
  pageKind: PageKind
  publishedAt: string | null
  fetchedAt: string
  trust: Trust
}

export type ResearchRowView = {
  id: string
  versionId: string
  subjectName: string
  subjectKind: SubjectKind
  relevance: number | null
  addedBy: 'system' | 'user'
  stale: boolean
  primarySourceId: string
  /** The primary source first, then the other pages a cell quotes. */
  sources: SourceView[]
  cells: ResearchCells
}

export type PageInput = { url: string; title: string; pageKind: PageKind; publishedAt: string | null; trust: Trust }

export type RowInput = {
  subjectName: string
  subjectKind: SubjectKind
  relevance: number | null
  addedBy: 'system' | 'user'
  /** The pages that were read; the first one is the primary source. */
  pages: PageInput[]
  cells: ResearchCells
  checks: CheckInput[]
}

/** The comparison table in the database. A seam, so workflow tests run without Postgres. */
export type ResearchStore = {
  /** Saves rows with their sources and evidence checks. `replaceSystem` first removes the rows earlier runs made. */
  saveRows(projectId: string, versionId: string, rows: RowInput[], options: { replaceSystem: boolean }): Promise<ResearchRowView[]>
  listRows(versionId: string): Promise<ResearchRowView[]>
  deleteRow(versionId: string, rowId: string): Promise<void>
}

type SourceRecord = Awaited<ReturnType<ReturnType<typeof db>['source']['findFirstOrThrow']>>

function toSource(row: SourceRecord): SourceView {
  return {
    id: row.id,
    url: row.url,
    domain: row.domain,
    title: row.title,
    pageKind: PageKind.parse(row.pageKind),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    fetchedAt: row.fetchedAt.toISOString(),
    trust: Trust.parse(row.trust),
  }
}

/** One source row per page per project: a page read again refreshes its row. */
async function upsertSource(projectId: string, page: PageInput): Promise<string> {
  const data = {
    domain: domainOf(page.url),
    title: page.title,
    pageKind: page.pageKind,
    publishedAt: page.publishedAt ? new Date(page.publishedAt) : null,
    trust: page.trust as Prisma.InputJsonValue,
    fetchedAt: new Date(),
  }
  const row = await db().source.upsert({
    where: { projectId_url: { projectId, url: page.url } },
    create: { ...data, projectId, url: page.url },
    update: data,
  })
  return row.id
}

/** Products first, then technologies; the most relevant first. */
export function sortRows(rows: ResearchRowView[]): ResearchRowView[] {
  return [...rows].sort(
    (a, b) => a.subjectKind.localeCompare(b.subjectKind) || (b.relevance ?? 0) - (a.relevance ?? 0) || a.subjectName.localeCompare(b.subjectName),
  )
}

async function loadRows(versionId: string): Promise<ResearchRowView[]> {
  const rows = await db().researchRow.findMany({ where: { versionId }, include: { primarySource: true } })
  const parsed = rows.map((r) => ({ row: r, cells: ResearchCells.parse(r.cells) }))
  const ids = parsed.flatMap(({ cells }) => Object.values(cells).flatMap((c) => (c.sourceId ? [c.sourceId] : [])))
  const sources = new Map((await db().source.findMany({ where: { id: { in: ids } } })).map((s) => [s.id, toSource(s)]))
  return sortRows(
    parsed.map(({ row, cells }) => {
      const primary = toSource(row.primarySource)
      const quoted = new Set(Object.values(cells).flatMap((c) => (c.sourceId && c.sourceId !== primary.id ? [c.sourceId] : [])))
      return {
        id: row.id,
        versionId: row.versionId,
        subjectName: row.subjectName,
        subjectKind: SubjectKind.parse(row.subjectKind),
        relevance: row.relevance,
        addedBy: row.addedBy as 'system' | 'user',
        stale: row.stale,
        primarySourceId: primary.id,
        sources: [primary, ...[...quoted].flatMap((id) => sources.get(id) ?? [])],
        cells,
      }
    }),
  )
}

export const databaseResearch: ResearchStore = {
  async saveRows(projectId, versionId, rows, options) {
    await assertWorking(versionId)
    const existing = await db().researchRow.findMany({ where: { versionId }, include: { primarySource: true } })
    const plan = planReplace(
      existing.map((r) => ({ id: r.id, subjectName: r.subjectName, addedBy: r.addedBy as 'system' | 'user', url: r.primarySource.url })),
      rows.map((r) => ({ ...r, url: r.pages[0].url })),
      options.replaceSystem,
    )

    const prepared: { row: RowInput; ids: Map<string, string> }[] = []
    for (const row of plan.add) {
      const ids = new Map<string, string>()
      for (const page of row.pages) ids.set(page.url, await upsertSource(projectId, page))
      prepared.push({ row, ids })
    }

    const saved: string[] = []
    await db().$transaction(async (tx) => {
      if (plan.drop.length) {
        await tx.evidenceCheck.deleteMany({ where: { versionId, rowId: { in: plan.drop } } })
        await tx.researchRow.deleteMany({ where: { versionId, id: { in: plan.drop } } })
      }
      for (const { row, ids } of prepared) {
        const id = randomUUID()
        saved.push(id)
        const primary = ids.get(row.pages[0].url)!
        const cells = Object.fromEntries(Object.entries(row.cells).map(([k, c]) => [k, c.url ? { ...c, sourceId: ids.get(c.url) } : c]))
        await tx.researchRow.create({
          data: {
            id,
            versionId,
            subjectName: row.subjectName,
            subjectKind: row.subjectKind,
            primarySourceId: primary,
            cells: cells as Prisma.InputJsonValue,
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
              sourceId: ids.get(c.url) ?? primary,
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
    return (await loadRows(versionId)).filter((r) => saved.includes(r.id))
  },

  listRows: loadRows,

  async deleteRow(versionId, rowId) {
    await assertWorking(versionId)
    const row = await db().researchRow.findUnique({ where: { versionId_id: { versionId, id: rowId } } })
    if (!row) throw new NotFoundError(`Research row ${rowId} not found`)
    await db().$transaction([
      db().evidenceCheck.deleteMany({ where: { versionId, rowId } }),
      db().researchRow.delete({ where: { versionId_id: { versionId, id: rowId } } }),
    ])
  },
}

let current: ResearchStore = databaseResearch

/** Tests without a database swap in an in-memory store. */
export function setResearchStore(store: ResearchStore): void {
  current = store
}

export function resetResearchStore(): void {
  current = databaseResearch
}

export function research(): ResearchStore {
  return current
}
