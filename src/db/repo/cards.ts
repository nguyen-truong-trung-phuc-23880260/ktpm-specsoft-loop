import { randomUUID } from 'node:crypto'
import { db } from '../client'
import { KEY_PREFIX, parseCardData } from '@/domain/card-data'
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

/**
 * Stores the cards a stage generated. A re-run replaces what that stage produced before,
 * except cards the user has CONFIRMED, which are theirs. Links are given by draft ref.
 */
export async function replaceStageCards(
  versionId: string,
  stage: string,
  drafts: DraftCard[],
  links: { from: string; to: string; relation: string }[],
  generatedBy: { model: string; promptVersion: string },
) {
  const version = await assertWorking(versionId)
  return db().$transaction(async (tx) => {
    const old = await tx.card.findMany({
      where: { versionId, sourceStage: stage, status: { not: 'CONFIRMED' } },
      select: { id: true },
    })
    const oldIds = old.map((c) => c.id)
    if (oldIds.length) {
      await tx.cardLink.deleteMany({ where: { versionId, OR: [{ fromCardId: { in: oldIds } }, { toCardId: { in: oldIds } }] } })
      await tx.card.deleteMany({ where: { versionId, id: { in: oldIds } } })
    }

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
          },
        }),
      )
    }
    for (const l of links) {
      const from = refToId.get(l.from)
      const to = refToId.get(l.to)
      if (from && to) await tx.cardLink.create({ data: { id: randomUUID(), versionId, fromCardId: from, toCardId: to, relation: l.relation } })
    }
    return { cards: rows.map(toCard), refToId: Object.fromEntries(refToId) }
  })
}
