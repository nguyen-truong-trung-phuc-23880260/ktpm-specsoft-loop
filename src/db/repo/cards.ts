import { randomUUID } from 'node:crypto'
import { db } from '../client'
import {
  assertStatusChange,
  historyEntry,
  initialStatus,
  statusAfterEdit,
  type HistoryEntry,
} from '@/domain/card-rules'
import {
  Card as CardSchema,
  type Actor,
  type CardStatus,
  type CreateCardInput,
  type UpdateCardInput,
} from '@/domain/schemas'
import { ConflictError, NotFoundError } from './errors'

type CardRow = Awaited<ReturnType<ReturnType<typeof db>['card']['findFirstOrThrow']>>

export function toCard(row: CardRow) {
  return CardSchema.parse({
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    status: row.status,
    stale: row.stale,
    confidence: row.confidence ?? undefined,
    sourceIds: row.sourceIds,
  })
}

/** Cards, links and experiments may only change on the working version. */
export async function assertWorking(versionId: string) {
  const version = await db().specVersion.findUnique({ where: { id: versionId } })
  if (!version) throw new NotFoundError(`Version ${versionId} not found`)
  if (version.kind !== 'working') {
    throw new ConflictError(`Version ${version.number} is a read-only ${version.kind}; edit the working version.`)
  }
  return version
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
  await assertWorking(versionId)
  const row = await db().card.create({
    data: {
      id: randomUUID(),
      versionId,
      type: input.type,
      title: input.title,
      body: input.body,
      status: initialStatus(actor),
      sourceStage: meta.sourceStage,
      generatedBy: meta.generatedBy,
      history: [historyEntry(actor, 'created', {})],
    },
  })
  return toCard(row)
}

export async function updateCard(versionId: string, id: string, input: UpdateCardInput, actor: Actor) {
  await assertWorking(versionId)
  const current = await findCard(versionId, id)
  const status = statusAfterEdit(actor, current.status as CardStatus)

  const changes: HistoryEntry['changes'] = {}
  for (const field of ['title', 'body'] as const) {
    if (input[field] !== undefined && input[field] !== current[field]) {
      changes[field] = { from: current[field], to: input[field] }
    }
  }
  if (status !== current.status) changes.status = { from: current.status, to: status }
  if (!Object.keys(changes).length) return toCard(current)

  const row = await db().card.update({
    where: { versionId_id: { versionId, id } },
    data: {
      title: input.title,
      body: input.body,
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
  if (current.status === to) return toCard(current)

  const row = await db().card.update({
    where: { versionId_id: { versionId, id } },
    data: {
      status: to,
      history: [
        ...(current.history as HistoryEntry[]),
        historyEntry(actor, 'status', { status: { from: current.status, to } }),
      ],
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
