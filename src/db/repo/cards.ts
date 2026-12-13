import { randomUUID } from 'node:crypto'
import { db } from '../client'
import { CardData, KEY_PREFIX, parseCardData, type Priority } from '@/domain/card-data'
import { dependentsOfChange } from '@/domain/dependencies'
import type { Prisma } from '@/generated/prisma/client'
import {
  assertStatusChange,
  contentChanges,
  historyEntry,
  initialStatus,
  statusAfterEdit,
  type HistoryEntry,
} from '@/domain/card-rules'
import {
  Card as CardSchema,
  type Actor,
  type CardStatus,
  type CardType,
  type CreateCardInput,
  type UpdateCardInput,
} from '@/domain/schemas'
import { ConflictError, NotFoundError } from './errors'

type CardRow = Awaited<ReturnType<ReturnType<typeof db>['card']['findFirstOrThrow']>>

export function toCard(row: CardRow) {
  return CardSchema.parse({
    id: row.id,
    key: row.key,
    type: row.type,
    title: row.title,
    body: row.body,
    data: row.data ?? undefined,
    status: row.status,
    stale: row.stale,
    confidence: row.confidence ?? undefined,
    sourceIds: row.sourceIds,
  })
}

/** Cards and links may only change on the working version. */
export async function assertWorking(versionId: string) {
  const version = await db().specVersion.findUnique({ where: { id: versionId } })
  if (!version) throw new NotFoundError(`Version ${versionId} not found`)
  if (version.kind !== 'working') {
    throw new ConflictError(`Version ${version.number} is a read-only ${version.kind}; edit the working version.`)
  }
  return version
}

/**
 * The next free key for each type, in order (planning/03-data-model.md, "Card types"). Call it inside
 * the transaction that creates the cards: it locks the project row, so two writers never get the
 * same number, and the counters only grow, so a key is never reused.
 */
export async function nextKeys(tx: Prisma.TransactionClient, projectId: string, types: CardType[]): Promise<string[]> {
  await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { keyCounters: true } })
  const counters = { ...(project.keyCounters as Record<string, number>) }
  const keys = types.map((type) => {
    const prefix = KEY_PREFIX[type]
    counters[prefix] = (counters[prefix] ?? 0) + 1
    return `${prefix}-${counters[prefix]}`
  })
  await tx.project.update({ where: { id: projectId }, data: { keyCounters: counters } })
  return keys
}

export async function listCards(versionId: string) {
  const rows = await db().card.findMany({ where: { versionId }, orderBy: { createdAt: 'asc' } })
  return rows.map(toCard)
}

async function findCard(versionId: string, id: string) {
  const row = await db().card.findUnique({ where: { versionId_id: { versionId, id } } })
  if (!row) throw new NotFoundError(`Card ${id} not found in version ${versionId}`)
  return row
}

export async function getCard(versionId: string, id: string) {
  return toCard(await findCard(versionId, id))
}

export async function createCard(
  versionId: string,
  input: CreateCardInput,
  actor: Actor,
  meta: { sourceStage?: string; generatedBy?: object } = {},
) {
  const version = await assertWorking(versionId)
  const row = await db().$transaction(async (tx) => {
    const [key] = await nextKeys(tx, version.projectId, [input.type])
    return tx.card.create({
      data: {
        id: randomUUID(),
        versionId,
        key,
        type: input.type,
        title: input.title,
        body: input.body,
        status: initialStatus(actor),
        sourceStage: meta.sourceStage,
        generatedBy: meta.generatedBy,
        history: [historyEntry(actor, 'created', {})],
      },
    })
  })
  return toCard(row)
}

export async function updateCard(versionId: string, id: string, input: UpdateCardInput, actor: Actor) {
  await assertWorking(versionId)
  const current = await findCard(versionId, id)
  const status = statusAfterEdit(actor, current.status as CardStatus)

  const data = input.data === undefined ? undefined : (parseCardData(current.type as CardType, input.data) as Prisma.InputJsonObject)

  const changes = contentChanges({ title: current.title, body: current.body, data: current.data ?? undefined }, { ...input, data })
  if (status !== current.status) changes.status = { from: current.status, to: status }
  if (!Object.keys(changes).length) return toCard(current)

  const row = await db().card.update({
    where: { versionId_id: { versionId, id } },
    data: {
      title: input.title,
      body: input.body,
      data,
      status,
      history: [...(current.history as HistoryEntry[]), historyEntry(actor, 'edited', changes)],
    },
  })
  return toCard(row)
}

/** Status changes by checkers (system) or by decisions (user). The rules live in domain/card-rules. */
export async function setCardStatus(versionId: string, id: string, to: CardStatus, actor: Actor) {
  await assertWorking(versionId)
  const current = await findCard(versionId, id)
  assertStatusChange(actor, current.status as CardStatus, to)
  // A user who confirms a stale card has checked it.
  const checked = actor === 'user' && to === 'CONFIRMED' && current.stale
  if (current.status === to && !checked) return toCard(current)

  const changes: HistoryEntry['changes'] = {}
  if (current.status !== to) changes.status = { from: current.status, to }
  if (checked) changes.stale = { from: true, to: false }
  const row = await db().card.update({
    where: { versionId_id: { versionId, id } },
    data: {
      status: to,
      stale: checked ? false : undefined,
      updatedAt: current.updatedAt, // the content did not change, so open proposals stay valid
      history: [...(current.history as HistoryEntry[]), historyEntry(actor, 'status', changes)],
    },
  })
  return toCard(row)
}

export async function deleteCard(versionId: string, id: string) {
  await assertWorking(versionId)
  await findCard(versionId, id)
  await db().$transaction([
    db().cardLink.deleteMany({ where: { versionId, OR: [{ fromCardId: id }, { toCardId: id }] } }),
    db().card.delete({ where: { versionId_id: { versionId, id } } }),
  ])
}

/** The user accepts a card as it is. Only a user can do this (planning/03-data-model.md, status rules). */
export function confirmCard(versionId: string, id: string) {
  return setCardStatus(versionId, id, 'CONFIRMED', 'user')
}

export type DraftCard = {
  ref: string
  type: CardType
  title: string
  body: string
  status: CardStatus
  confidence?: number
  data?: unknown
}

type DraftLink = { from: string; to: string; relation: string }
type Provenance = { model: string; promptVersion: string }

/** Link ends are draft refs or ids of cards that are already there; a link to anything else is dropped. */
async function insertCards(
  tx: Prisma.TransactionClient,
  version: { id: string; projectId: string },
  stage: string,
  drafts: DraftCard[],
  links: DraftLink[],
  generatedBy: Provenance,
) {
  const versionId = version.id
  const keys = await nextKeys(tx, version.projectId, drafts.map((d) => d.type))
  const refToId = new Map<string, string>()
  const rows = []
  for (const [i, d] of drafts.entries()) {
    const id = randomUUID()
    refToId.set(d.ref, id)
    rows.push(
      await tx.card.create({
        data: {
          id,
          versionId,
          key: keys[i],
          data: d.data === undefined ? undefined : (parseCardData(d.type, d.data) as Prisma.InputJsonObject),
          type: d.type,
          title: d.title,
          body: d.body,
          status: d.status,
          sourceStage: stage,
          confidence: d.confidence,
          generatedBy: { ...generatedBy, stage },
          history: [historyEntry('system', 'created', {})],
          createdAt: new Date(Date.now() + i), // keeps them in the order of the drafts
        },
      }),
    )
  }
  const present = new Set((await tx.card.findMany({ where: { versionId }, select: { id: true } })).map((c) => c.id))
  for (const l of links) {
    const from = refToId.get(l.from) ?? l.from
    const to = refToId.get(l.to) ?? l.to
    if (present.has(from) && present.has(to)) await tx.cardLink.create({ data: { id: randomUUID(), versionId, fromCardId: from, toCardId: to, relation: l.relation } })
  }
  return { cards: rows.map(toCard), refToId: Object.fromEntries(refToId) }
}

/** Cards, with their links, open issues and evidence checks. */
async function deleteCards(tx: Prisma.TransactionClient, versionId: string, ids: string[]) {
  if (!ids.length) return
  await tx.cardLink.deleteMany({ where: { versionId, OR: [{ fromCardId: { in: ids } }, { toCardId: { in: ids } }] } })
  await tx.evidenceCheck.deleteMany({ where: { versionId, cardId: { in: ids } } })
  await tx.issue.deleteMany({ where: { versionId, cardId: { in: ids }, status: 'open' } })
  await tx.card.deleteMany({ where: { versionId, id: { in: ids } } })
}

/**
 * Stores the cards a stage generated. A re-run replaces what that stage produced before,
 * except cards the user has CONFIRMED, which are theirs. Links are given by draft ref.
 */
export async function replaceStageCards(versionId: string, stage: string, drafts: DraftCard[], links: DraftLink[], generatedBy: Provenance) {
  const version = await assertWorking(versionId)
  return db().$transaction(async (tx) => {
    const old = await tx.card.findMany({ where: { versionId, sourceStage: stage, status: { not: 'CONFIRMED' } }, select: { id: true } })
    await deleteCards(tx, versionId, old.map((c) => c.id))
    return insertCards(tx, version, stage, drafts, links, generatedBy)
  })
}

/** Adds a stage's cards beside the ones that are there. */
export async function addCards(versionId: string, stage: string, drafts: DraftCard[], links: DraftLink[], generatedBy: Provenance) {
  const version = await assertWorking(versionId)
  return db().$transaction((tx) => insertCards(tx, version, stage, drafts, links, generatedBy))
}

export async function removeCards(versionId: string, ids: string[]) {
  await assertWorking(versionId)
  await db().$transaction((tx) => deleteCards(tx, versionId, ids))
}

/**
 * Puts a priority on a feature. It is the one thing a stage may write on a CONFIRMED card: the user
 * confirmed what the feature is, not when to build it. A priority the user decided stays theirs.
 * Changing a priority that was already set marks the direct dependents stale.
 */
export async function setFeaturePriority(versionId: string, id: string, priority: Priority, reason: string, byUser: boolean) {
  await assertWorking(versionId)
  const current = await findCard(versionId, id)
  if (current.type !== 'feature') throw new ConflictError(`${current.key} is not a feature.`)
  const before = CardData.feature.safeParse(current.data).data
  if (before?.byUser && !byUser) return toCard(current)

  const data = parseCardData('feature', { priority, reason, ...(byUser && { byUser: true }) }) as Prisma.InputJsonObject
  const changes = contentChanges({ title: current.title, body: current.body, data: current.data ?? undefined }, { data })
  if (!Object.keys(changes).length) return toCard(current)
  const actor = byUser ? 'user' : 'system'

  return db().$transaction(async (tx) => {
    const row = await tx.card.update({
      where: { versionId_id: { versionId, id } },
      data: { data, history: [...(current.history as HistoryEntry[]), historyEntry(actor, 'edited', changes)] },
    })
    if (before && before.priority !== 'undecided' && before.priority !== priority) {
      const links = await tx.cardLink.findMany({ where: { versionId } })
      const { direct } = dependentsOfChange(links, [id])
      for (const dependent of await tx.card.findMany({ where: { versionId, id: { in: direct }, stale: false } })) {
        await tx.card.update({
          where: { versionId_id: { versionId, id: dependent.id } },
          data: {
            stale: true,
            updatedAt: dependent.updatedAt, // being marked is not an edit
            history: [...(dependent.history as HistoryEntry[]), historyEntry('system', 'stale', { stale: { from: false, to: true } })],
          },
        })
      }
    }
    return toCard(row)
  })
}
