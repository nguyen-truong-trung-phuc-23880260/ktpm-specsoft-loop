import { db } from '@/db/client'
import { saveJudgeRound, type NewJudgeRound } from '@/db/repo/judges'
import { createSnapshot, loadSpecData, saveProse } from '@/db/repo/versions'
import type { ProseEdit } from '@/domain/prose'
import type { SpecData } from '@/domain/render-spec'

export type SnapshotRef = { id: string; number: number }

/** What S8 and S9 do with whole versions. A seam, so their workflows run in tests without Postgres. */
export type SpecStore = {
  load(versionId: string): Promise<SpecData>
  saveProse(versionId: string, edits: ProseEdit[]): Promise<void>
  createSnapshot(projectId: string, summary: string): Promise<SnapshotRef>
  /** The newest frozen copy of the spec, or null when there is none. */
  latestSnapshot(projectId: string): Promise<SnapshotRef | null>
  /** Returns the number of the round. */
  saveJudgeRound(versionId: string, round: NewJudgeRound): Promise<number>
}

const databaseSpecStore: SpecStore = {
  load: (versionId) => loadSpecData(versionId),
  saveProse: (versionId, edits) => saveProse(versionId, edits),
  async createSnapshot(projectId, summary) {
    const { id, number } = await createSnapshot(projectId, { kind: 'snapshot', summary }, 'system')
    return { id, number }
  },
  async latestSnapshot(projectId) {
    const version = await db().specVersion.findFirst({ where: { projectId, kind: { not: 'working' } }, orderBy: { number: 'desc' } })
    return version && { id: version.id, number: version.number }
  },
  saveJudgeRound: (versionId, round) => saveJudgeRound(versionId, round),
}

let current: SpecStore = databaseSpecStore

export function setSpecStore(store: SpecStore): void {
  current = store
}

export function resetSpecStore(): void {
  current = databaseSpecStore
}

export function specStore(): SpecStore {
  return current
}
