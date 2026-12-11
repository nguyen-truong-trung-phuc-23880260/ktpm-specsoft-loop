import { randomUUID } from 'node:crypto'
import { db } from '../client'
import { assertWorking } from './cards'
import { NotFoundError } from './errors'

export async function addLink(versionId: string, fromCardId: string, toCardId: string, relation: string) {
  await assertWorking(versionId)
  const found = await db().card.count({ where: { versionId, id: { in: [fromCardId, toCardId] } } })
  if (found !== new Set([fromCardId, toCardId]).size) throw new NotFoundError('Both cards must exist in this version')
  return db().cardLink.create({ data: { id: randomUUID(), versionId, fromCardId, toCardId, relation } })
}

export function listLinks(versionId: string) {
  return db().cardLink.findMany({ where: { versionId } })
}

export async function removeLink(versionId: string, id: string) {
  await assertWorking(versionId)
  const { count } = await db().cardLink.deleteMany({ where: { versionId, id } })
  if (!count) throw new NotFoundError(`Link ${id} not found`)
}
