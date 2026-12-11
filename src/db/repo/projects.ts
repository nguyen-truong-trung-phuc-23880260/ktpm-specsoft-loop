import { db } from '../client'
import type { CreateProjectInput, UpdateProjectInput } from '@/domain/schemas'
import { NotFoundError } from './errors'

/** Creates the project together with its first working version, atomically. */
export async function createProject(userId: string, input: CreateProjectInput) {
  return db().$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        userId,
        title: input.title,
        ideaText: input.ideaText,
        budgetTokens: input.budgetTokens,
        budgetUsd: input.budgetUsd,
      },
    })
    const version = await tx.specVersion.create({
      data: { projectId: project.id, number: 1, kind: 'working', createdBy: 'system', summary: 'Initial working version' },
    })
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
  await getProject(id)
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
