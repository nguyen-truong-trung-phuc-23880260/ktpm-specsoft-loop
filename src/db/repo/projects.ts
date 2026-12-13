import { randomUUID } from 'node:crypto'
import { db } from '../client'
import { historyEntry, initialStatus } from '@/domain/card-rules'
import { resourceConstraints } from '@/domain/resources'
import type { CreateProjectInput, UpdateProjectInput } from '@/domain/schemas'
import { nextKeys } from './cards'
import { ConflictError, NotFoundError } from './errors'

/**
 * Creates the project together with its first working version, atomically. Each resource the user
 * typed in becomes a `constraint` card of theirs, so it is CONFIRMED and no stage replaces it.
 */
export async function createProject(userId: string, input: CreateProjectInput) {
  return db().$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        userId,
        title: input.title,
        ideaText: input.ideaText,
        resources: input.resources,
        budgetTokens: input.budgetTokens,
        budgetUsd: input.budgetUsd,
      },
    })
    const version = await tx.specVersion.create({
      data: { projectId: project.id, number: 1, kind: 'working', createdBy: 'system', summary: 'Initial working version' },
    })
    const constraints = resourceConstraints(input.resources ?? {})
    if (constraints.length) {
      const keys = await nextKeys(tx, project.id, constraints.map(() => 'constraint'))
      await tx.card.createMany({
        data: constraints.map((c, i) => ({
          id: randomUUID(),
          versionId: version.id,
          key: keys[i],
          type: 'constraint',
          title: c.title,
          body: c.body,
          data: { category: c.category },
          status: initialStatus('user'),
          history: [historyEntry('user', 'created', {})],
          createdAt: new Date(Date.now() + i), // keeps them in the order of the form
        })),
      })
    }
    return tx.project.update({ where: { id: project.id }, data: { currentVersionId: version.id } })
  })
}

export async function getProject(id: string) {
  const project = await db().project.findUnique({ where: { id } })
  if (!project) throw new NotFoundError(`Project ${id} not found`)
  return project
}

export function listProjects(userId: string) {
  return db().project.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } })
}

export async function updateProject(id: string, input: UpdateProjectInput) {
  const project = await getProject(id)
  if (project.status === 'confirmed' && (input.title !== undefined || input.ideaText !== undefined || input.status !== undefined)) {
    throw new ConflictError('The specification is final and read-only.')
  }
  return db().project.update({ where: { id }, data: input })
}

export async function deleteProject(id: string) {
  await getProject(id)
  // currentVersionId points at a version row, so clear it before the cascade removes versions.
  await db().$transaction([
    db().project.update({ where: { id }, data: { currentVersionId: null } }),
    db().project.delete({ where: { id } }),
  ])
}
