import { randomUUID } from 'node:crypto'
import { db } from '../client'

export type NewIssue = { cardId: string | null; kind: string; description: string; impact: number }

export async function createIssues(versionId: string, issues: NewIssue[]): Promise<string[]> {
  const rows = issues.map((i) => ({ ...i, id: randomUUID(), versionId }))
  if (rows.length) await db().issue.createMany({ data: rows })
  return rows.map((r) => r.id)
}

export async function resolveIssues(versionId: string, ids: string[]) {
  if (!ids.length) return
  await db().issue.updateMany({ where: { versionId, id: { in: ids } }, data: { status: 'resolved' } })
}

/** Issues still open when a stage re-runs are replaced by the new run's findings. */
export async function dropOpenIssues(versionId: string, kinds: string[]) {
  await db().issue.deleteMany({ where: { versionId, status: 'open', kind: { in: kinds } } })
}

export function listIssues(versionId: string) {
  return db().issue.findMany({ where: { versionId }, orderBy: { id: 'asc' } })
}
