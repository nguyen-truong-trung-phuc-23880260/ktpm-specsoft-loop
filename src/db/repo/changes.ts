import { switches } from '@/config/variant'
import { randomUUID } from 'node:crypto'
import { CardRuleError, contentChanges, historyEntry, type HistoryEntry } from '@/domain/card-rules'
import { dependentsOfChange, makesFeasibilityStale, makesResearchStale } from '@/domain/dependencies'
import { DESIGN_TYPES } from '@/domain/design-checks'
import { checkPatch, newCardData, updatedCardData, type SpecPatch } from '@/domain/patch'
import type { Actor, CardType } from '@/domain/schemas'
import { structureFindings, structureIssueScope } from '@/domain/structure'
import type { Prisma } from '@/generated/prisma/client'
import { nextKeys, toCard } from './cards'
import { BadRequestError, ConflictError, NotFoundError } from './errors'

export type ChangeResult = {
  /** Ids of the cards that were updated, added and removed. */
  updated: string[]
  added: string[]
  removed: string[]
  /** Ids of the cards newly marked stale. */
  stale: string[]
  /** How many more cards may be affected further downstream. */
  further: number
}

/** Serializes writers of one project: held until the transaction ends. */
export async function lockProject(tx: Prisma.TransactionClient, projectId: string) {
  await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`
  const project = await tx.project.findUnique({ where: { id: projectId } })
  if (!project) throw new NotFoundError(`Project ${projectId} not found`)
  return project
}

export async function patchState(tx: Prisma.TransactionClient, versionId: string) {
  const rows = await tx.card.findMany({ where: { versionId }, orderBy: { createdAt: 'asc' } })
  const links = await tx.cardLink.findMany({ where: { versionId } })
  return { rows, cards: rows.map(toCard), links }
}

/**
 * Applies a whole patch (planning/02-architecture.md, "Chat path") and marks the direct dependents
 * of what changed stale. As the user (the default), cards they changed or added are CONFIRMED. As
 * the system (an unattended revision), they stay PROPOSED and no CONFIRMED card may be touched.
 * Call it inside a transaction.
 */
export async function applyPatchTx(
  tx: Prisma.TransactionClient,
  projectId: string,
  patch: SpecPatch,
  meta: { proposalId?: string; actor?: Actor } = {},
): Promise<ChangeResult> {
  const actor = meta.actor ?? 'user'
  const project = await lockProject(tx, projectId)
  const versionId = project.currentVersionId
  if (!versionId) throw new ConflictError('The project has no working version.')
  const version = await tx.specVersion.findUniqueOrThrow({ where: { id: versionId } })
  if (version.kind !== 'working') throw new ConflictError(`Version ${version.number} is a read-only ${version.kind}.`)

  const state = await patchState(tx, versionId)
  const problems = checkPatch(state, patch)
  if (problems.length) throw new BadRequestError(problems.join('. '))

  const rows = new Map(state.rows.map((r) => [r.id, r]))
  if (actor === 'system') {
    const locked = patch.ops.flatMap((o) => {
      const row = o.op === 'update_card' || o.op === 'remove_card' ? rows.get(o.cardId) : undefined
      return row?.status === 'CONFIRMED' ? [row.key] : []
    })
    if (locked.length) throw new CardRuleError(`The system cannot change the confirmed cards ${locked.join(', ')}.`)
  }
  const status = actor === 'user' ? 'CONFIRMED' : 'PROPOSED'
  const types = new Set<CardType>()
  const changedIds: string[] = []
  const result: ChangeResult = { updated: [], added: [], removed: [], stale: [], further: 0 }
  const entry = (action: HistoryEntry['action'], changes: HistoryEntry['changes']) =>
    historyEntry(actor, action, changes, meta.proposalId) as Prisma.InputJsonObject

  const refs = new Map<string, string>()
  const adds = patch.ops.flatMap((o) => (o.op === 'add_card' ? [o] : []))
  const keys = adds.length ? await nextKeys(tx, projectId, adds.map((a) => a.type)) : []
  for (const [i, op] of adds.entries()) {
    const id = randomUUID()
    refs.set(op.ref, id)
    result.added.push(id)
    types.add(op.type)
    await tx.card.create({
      data: {
        id,
        versionId,
        key: keys[i],
        type: op.type,
        title: op.title,
        body: op.body,
        data: newCardData(op.type, op.data) as Prisma.InputJsonValue | undefined,
        status,
        history: [entry('created', {})],
        createdAt: new Date(Date.now() + i), // keeps them in the order of the patch
      },
    })
  }

  for (const op of patch.ops) {
    if (op.op !== 'update_card') continue
    const row = rows.get(op.cardId)!
    const type = row.type as CardType
    // A priority the user sets is theirs: later stage runs leave it alone.
    // The planner's reason argued for its own priority, so a different one drops it.
    let given = op.data
    if (given && type === 'feature' && 'priority' in given) {
      const changed = given.priority !== (row.data as { priority?: string } | null)?.priority
      given = { ...(changed && { reason: '' }), ...given, ...(actor === 'user' && { byUser: true }) }
    }
    const data = given ? updatedCardData({ type, data: row.data ?? undefined }, given) : undefined
    const content = contentChanges({ title: row.title, body: row.body, data: row.data ?? undefined }, { ...op, data })
    const changes: HistoryEntry['changes'] = { ...content }
    if (row.status !== status) changes.status = { from: row.status, to: status }
    if (row.stale) changes.stale = { from: true, to: false }
    if (!Object.keys(changes).length) continue
    const edited = Object.keys(content).length > 0
    if (edited) {
      changedIds.push(row.id)
      types.add(type)
      result.updated.push(row.id)
    }
    await tx.card.update({
      where: { versionId_id: { versionId, id: row.id } },
      data: {
        title: op.title,
        body: op.body,
        data: data as Prisma.InputJsonValue | undefined,
        status,
        stale: false,
        updatedAt: edited ? new Date() : row.updatedAt,
        history: [...(row.history as Prisma.InputJsonValue[]), entry('edited', changes)],
      },
    })
  }

  for (const op of patch.ops) {
    if (op.op !== 'remove_card') continue
    changedIds.push(op.cardId)
    types.add(rows.get(op.cardId)!.type as CardType)
    result.removed.push(op.cardId)
  }

  // Dependents are found on the links as they were: a removed card takes its links with it.
  const { direct, further } = dependentsOfChange(state.links, changedIds)
  result.further = further

  for (const op of patch.ops) {
    if (op.op === 'add_link') {
      const from = refs.get(op.from) ?? op.from
      const to = refs.get(op.to) ?? op.to
      await tx.cardLink.create({ data: { id: randomUUID(), versionId, fromCardId: from, toCardId: to, relation: op.relation } })
    } else if (op.op === 'remove_link') {
      await tx.cardLink.deleteMany({ where: { versionId, id: op.linkId } })
    }
  }
  if (result.removed.length) {
    await tx.cardLink.deleteMany({ where: { versionId, OR: [{ fromCardId: { in: result.removed } }, { toCardId: { in: result.removed } }] } })
    await tx.card.deleteMany({ where: { versionId, id: { in: result.removed } } })
  }

  const removed = new Set(result.removed)
  for (const id of direct) {
    if (removed.has(id)) continue
    const row = await tx.card.findUniqueOrThrow({ where: { versionId_id: { versionId, id } } })
    if (row.stale) continue
    result.stale.push(id)
    await tx.card.update({
      where: { versionId_id: { versionId, id } },
      data: {
        stale: true,
        updatedAt: row.updatedAt, // being marked is not an edit
        history: [
          ...(row.history as Prisma.InputJsonValue[]),
          historyEntry('system', 'stale', { stale: { from: false, to: true } }, meta.proposalId) as Prisma.InputJsonObject,
        ],
      },
    })
  }

  if (makesResearchStale([...types])) await tx.researchRow.updateMany({ where: { versionId }, data: { stale: true } })
  if (makesFeasibilityStale([...types])) await tx.feasibilityReport.updateMany({ where: { versionId }, data: { stale: true } })
  await recheckStructureTx(tx, versionId, state.cards, result.removed)
  return result
}

/**
 * Clears the stale mark of the given cards, once checked again, unless an issue is open on them
 * (planning/03-data-model.md, "Links, traceability and staleness"). The content is not touched.
 */
export async function clearStaleTx(tx: Prisma.TransactionClient, versionId: string, cardIds: string[]): Promise<string[]> {
  const open = new Set((await tx.issue.findMany({ where: { versionId, status: 'open' } })).map((i) => i.cardId))
  const rows = (await tx.card.findMany({ where: { versionId, stale: true, id: { in: cardIds } } })).filter((r) => !open.has(r.id))
  for (const row of rows) {
    await tx.card.update({
      where: { versionId_id: { versionId, id: row.id } },
      data: {
        stale: false,
        updatedAt: row.updatedAt,
        history: [...(row.history as Prisma.InputJsonValue[]), historyEntry('system', 'status', { stale: { from: true, to: false } }) as Prisma.InputJsonObject],
      },
    })
  }
  return rows.map((r) => r.id)
}

/** The design and plan checks again after a change, so that taking away a design or a task shows at once. */
async function recheckStructureTx(tx: Prisma.TransactionClient, versionId: string, before: { type: string }[], removed: string[]) {
  const { cards, links } = await patchState(tx, versionId)
  // A spec with no design and no plan, before and after, has nothing to check.
  if (![...before, ...cards].some((c) => c.type === 'task' || (DESIGN_TYPES as readonly string[]).includes(c.type))) return
  const scope = structureIssueScope(cards)
  await tx.issue.deleteMany({
    where: {
      versionId,
      status: 'open',
      OR: [{ kind: 'uncovered', cardId: { in: [...scope.uncovered, ...removed] } }, { kind: 'conflict', cardId: { in: [...scope.conflict, ...removed] } }],
    },
  })
  const data = structureFindings({ cards, links }, { design: !switches().skipRuleChecks }).map(({ cardId, kind, description, impact }) => ({ id: randomUUID(), versionId, cardId, kind, description, impact }))
  if (data.length) await tx.issue.createMany({ data })
}
