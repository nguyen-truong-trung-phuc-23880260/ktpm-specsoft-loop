import type { NextRequest } from 'next/server'
import { deleteProject, getProject, updateProject } from '@/db/repo/projects'
import { UpdateProjectInput } from '@/domain/schemas'
import { handle, parseBody } from '@/lib/api'

export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await getProject(id)))
}

export async function PATCH(req: NextRequest, ctx: RouteContext<'/api/projects/[id]'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await updateProject(id, await parseBody(req, UpdateProjectInput))))
}

export async function DELETE(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await deleteProject(id)
    return new Response(null, { status: 204 })
  })
}
