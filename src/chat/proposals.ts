import { db } from '@/db/client'
import { applyPatchTx, lockProject, patchState, type ChangeResult } from '@/db/repo/changes'
import { ConflictError, NotFoundError } from '@/db/repo/errors'
import { checkPatch, previewPatch, resolvePatch, SpecPatch, type PatchPreview, type PatchState } from '@/domain/patch'
import type { Prisma } from '@/generated/prisma/client'
import { publish } from '@/orchestrator/events'

/** Change proposals: chat (and later the revision loop) makes them, only the user applies them. */

export type ProposalStatus = 'pending' | 'accepted' | 'rejected' | 'superseded'

export type ProposalView = {
  id: string
  messageId: string | null
  origin: string
  summary: string
  reason: string
  preview: PatchPreview
  status: ProposalStatus
  createdAt: string
}

type ProposalRow = Awaited<ReturnType<ReturnType<typeof db>['changeProposal']['findFirstOrThrow']>>
type State = PatchState & { rows: { id: string; updatedAt: Date }[] }

function toView(row: ProposalRow, status = row.status as ProposalStatus): ProposalView {
  return {
    id: row.id,
    messageId: row.messageId,
    origin: row.origin,
    summary: row.summary,
    reason: row.reason,
    preview: row.preview as unknown as PatchPreview,
    status,
    createdAt: row.createdAt.toISOString(),
  }
}

/** True when the spec moved on: a card it changes was edited or removed, or the patch no longer fits. */
function isOutdated(row: ProposalRow, versionId: string | null, state: State): boolean {
  if (row.versionId !== versionId) return true
  const updated = new Map(state.rows.map((r) => [r.id, r.updatedAt.toISOString()]))
  const moved = Object.entries(row.base as Record<string, string>).some(([id, at]) => updated.get(id) !== at)
  return moved || checkPatch(state, SpecPatch.parse(row.patch)).length > 0
}

/**
 * Checks a proposed change and stores it, or returns what is wrong with it so the caller (the
 * model) can fix it. Nothing in the spec changes here.
 */
export async function createProposal(input: {
  projectId: string
  versionId: string
  messageId?: string
  origin: 'chat' | 'revision'
  summary: string
  reason: string
  patch: SpecPatch
}): Promise<{ proposal: ProposalView } | { problems: string[] }> {
  return db().$transaction(async (tx) => {
    const project = await lockProject(tx, input.projectId)
    const version = await tx.specVersion.findUnique({ where: { id: input.versionId } })
    if (!version || version.kind !== 'working' || project.currentVersionId !== version.id) {
      return { problems: ['The specification is final and read-only; no change can be proposed.'] }
    }
    const state = await patchState(tx, version.id)
    const patch = resolvePatch(state.cards, input.patch)
    const problems = checkPatch(state, patch)
    if (problems.length) return { problems }
    const preview = previewPatch(state, patch)
    if (!preview.changes.length) return { problems: ['This changes nothing: the cards already say so.'] }

    const targets = new Set(patch.ops.flatMap((o) => (o.op === 'update_card' || o.op === 'remove_card' ? [o.cardId] : [])))
    const base = Object.fromEntries(state.rows.filter((r) => targets.has(r.id)).map((r) => [r.id, r.updatedAt.toISOString()]))
    const row = await tx.changeProposal.create({
      data: {
        projectId: input.projectId,
        versionId: version.id,
        messageId: input.messageId,
        origin: input.origin,
        summary: input.summary,
        reason: input.reason,
        patch: patch as Prisma.InputJsonValue,
        base,
        preview: preview as unknown as Prisma.InputJsonValue,
      },
    })
    return { proposal: toView(row) }
  })
}

/** Oldest first. A pending proposal that can no longer be accepted is shown as superseded. */
export async function listProposals(projectId: string): Promise<ProposalView[]> {
  return db().$transaction(async (tx) => {
    const rows = await tx.changeProposal.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } })
    if (!rows.some((r) => r.status === 'pending')) return rows.map((r) => toView(r))
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } })
    const state = await patchState(tx, project.currentVersionId ?? '')
    return rows.map((r) => toView(r, r.status === 'pending' && isOutdated(r, project.currentVersionId, state) ? 'superseded' : undefined))
  })
}

async function findProposal(tx: Prisma.TransactionClient, projectId: string, id: string) {
  const row = await tx.changeProposal.findFirst({ where: { id, projectId } })
  if (!row) throw new NotFoundError(`Proposal ${id} not found in project ${projectId}`)
  if (row.status !== 'pending') throw new ConflictError(`This proposal is already ${row.status}.`)
  return row
}

/**
 * The user accepts: the whole patch is applied in one transaction. Refused while a stage runs or
 * waits (it writes to the same version), and when a card it changes was edited since.
 */
export async function acceptProposal(projectId: string, id: string): Promise<{ proposal: ProposalView; change: ChangeResult }> {
  const outcome = await db().$transaction(async (tx) => {
    const project = await lockProject(tx, projectId)
    const row = await findProposal(tx, projectId, id)
    if (project.status === 'confirmed') throw new ConflictError('The specification is final and read-only.')
    if (await tx.stageRun.findFirst({ where: { projectId, status: { in: ['running', 'suspended'] } } })) {
      throw new ConflictError('A step is running or waiting for your answer. Finish it, then accept the change.')
    }
    const state = await patchState(tx, project.currentVersionId ?? '')
    if (isOutdated(row, project.currentVersionId, state)) {
      await tx.changeProposal.update({ where: { id }, data: { status: 'superseded', decidedAt: new Date() } })
      return null // committed first, reported after
    }
    const change = await applyPatchTx(tx, projectId, SpecPatch.parse(row.patch), { proposalId: id })
    const accepted = await tx.changeProposal.update({ where: { id }, data: { status: 'accepted', decidedAt: new Date() } })
    return { proposal: toView(accepted), change }
  })
  if (!outcome) throw new ConflictError('The cards this would change have been edited since. Ask for the change again.')
  publish({ type: 'data-changed', projectId, stage: 'chat' })
  return outcome
}

/**
 * A change of the revision loop: the user decided on it by answering the question it came from, so
 * it is stored as an accepted proposal and applied by the same code. Called from inside step 10,
 * which is why it does not wait for the running stage like `acceptProposal`.
 */
export async function applyRevision(input: {
  projectId: string
  summary: string
  reason: string
  patch: SpecPatch
  actor: 'user' | 'system'
}): Promise<ChangeResult> {
  const change = await db().$transaction(async (tx) => {
    const project = await lockProject(tx, input.projectId)
    const versionId = project.currentVersionId
    if (!versionId) throw new ConflictError('The project has no working version.')
    const state = await patchState(tx, versionId)
    const problems = checkPatch(state, input.patch)
    if (problems.length) throw new ConflictError(problems.join('. '))
    const targets = new Set(input.patch.ops.flatMap((o) => (o.op === 'update_card' || o.op === 'remove_card' ? [o.cardId] : [])))
    const row = await tx.changeProposal.create({
      data: {
        projectId: input.projectId,
        versionId,
        origin: 'revision',
        summary: input.summary,
        reason: input.reason,
        patch: input.patch as Prisma.InputJsonValue,
        base: Object.fromEntries(state.rows.filter((r) => targets.has(r.id)).map((r) => [r.id, r.updatedAt.toISOString()])),
        preview: previewPatch(state, input.patch) as unknown as Prisma.InputJsonValue,
        status: 'accepted',
        decidedAt: new Date(),
      },
    })
    return applyPatchTx(tx, input.projectId, input.patch, { proposalId: row.id, actor: input.actor })
  })
  publish({ type: 'data-changed', projectId: input.projectId, stage: 's10' })
  return change
}

export async function rejectProposal(projectId: string, id: string): Promise<{ proposal: ProposalView }> {
  const proposal = await db().$transaction(async (tx) => {
    await lockProject(tx, projectId)
    await findProposal(tx, projectId, id)
    return toView(await tx.changeProposal.update({ where: { id }, data: { status: 'rejected', decidedAt: new Date() } }))
  })
  publish({ type: 'data-changed', projectId, stage: 'chat' })
  return { proposal }
}
