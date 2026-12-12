import type { NextRequest } from 'next/server'
import { getProject } from '@/db/repo/projects'
import { listStageRuns } from '@/db/repo/runs'
import { handle } from '@/lib/api'

/** Stage runs of the project, oldest first. A `suspended` run is waiting for a decision. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/stages'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await getProject(id)
    return Response.json(await listStageRuns(id))
  })
}
