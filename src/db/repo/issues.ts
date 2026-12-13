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

/** Removes the open issues of these kinds on these cards; `null` stands for issues about no card. */
export async function dropCardIssues(versionId: string, kinds: string[], cardIds: (string | null)[]) {
  const ids = cardIds.filter((id): id is string => id !== null)
  const onNone = cardIds.includes(null) ? [{ cardId: null }] : []
  await db().issue.deleteMany({ where: { versionId, status: 'open', kind: { in: kinds }, OR: [{ cardId: { in: ids } }, ...onNone] } })
}

export function listIssues(versionId: string) {
  return db().issue.findMany({ where: { versionId }, orderBy: { id: 'asc' } })
}
