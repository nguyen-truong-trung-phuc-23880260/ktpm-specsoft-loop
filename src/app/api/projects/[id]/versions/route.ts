import type { NextRequest } from 'next/server'
import { createSnapshot, listVersions } from '@/db/repo/versions'
import { getProject } from '@/db/repo/projects'
import { CreateSnapshotInput } from '@/domain/schemas'
import { handle, parseBody } from '@/lib/api'

export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/versions'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await getProject(id)
    return Response.json(await listVersions(id))
  })
}

/** Takes a snapshot of the working version; `kind: "final"` also confirms the project. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/versions'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const input = await parseBody(req, CreateSnapshotInput)
    return Response.json(await createSnapshot(id, input, 'user'), { status: 201 })
  })
}
