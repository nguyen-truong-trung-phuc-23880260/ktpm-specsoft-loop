import { applyRevision } from '@/chat/proposals'
import { db } from '@/db/client'
import { clearStaleTx, type ChangeResult } from '@/db/repo/changes'
import { latestJudgeRound, saveJudgeRound, type JudgeRoundView, type NewJudgeRound } from '@/db/repo/judges'
import { createSnapshot, loadSpecData, saveProse } from '@/db/repo/versions'
import type { ProseEdit } from '@/domain/prose'
import type { SpecPatch } from '@/domain/patch'
import type { SpecData } from '@/domain/render-spec'

export type SnapshotRef = { id: string; number: number }

/** What S8 to S10 do with whole versions. A seam, so their workflows run in tests without Postgres. */
export type SpecStore = {
  load(versionId: string): Promise<SpecData>
  saveProse(versionId: string, edits: ProseEdit[]): Promise<void>
  /** A frozen copy of the working version. `final` also confirms the project, which only a user may ask for. */
  createSnapshot(projectId: string, summary: string, kind?: 'snapshot' | 'final'): Promise<SnapshotRef>
  /** The newest frozen copy of the spec, or null when there is none. */
  latestSnapshot(projectId: string): Promise<SnapshotRef | null>
  /** Returns the number of the round. */
  saveJudgeRound(versionId: string, round: NewJudgeRound): Promise<number>
  latestRound(projectId: string): Promise<JudgeRoundView | null>
  /** Applies a change the revision loop made, as an accepted proposal. */
  applyRevision(input: { projectId: string; summary: string; reason: string; patch: SpecPatch; actor: 'user' | 'system' }): Promise<ChangeResult>
  /** Clears the stale mark of checked cards that have no open issue. */
  clearStale(versionId: string, cardIds: string[]): Promise<string[]>
}

const databaseSpecStore: SpecStore = {
  load: (versionId) => loadSpecData(versionId),
  saveProse: (versionId, edits) => saveProse(versionId, edits),
  async createSnapshot(projectId, summary, kind = 'snapshot') {
    const { id, number } = await createSnapshot(projectId, { kind, summary }, kind === 'final' ? 'user' : 'system')
    return { id, number }
  },
  async latestSnapshot(projectId) {
    const version = await db().specVersion.findFirst({ where: { projectId, kind: { not: 'working' } }, orderBy: { number: 'desc' } })
    return version && { id: version.id, number: version.number }
  },
  saveJudgeRound: (versionId, round) => saveJudgeRound(versionId, round),
  latestRound: (projectId) => latestJudgeRound(projectId),
  applyRevision: (input) => applyRevision(input),
  clearStale: (versionId, cardIds) => db().$transaction((tx) => clearStaleTx(tx, versionId, cardIds)),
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
