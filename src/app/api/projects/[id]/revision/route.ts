import type { NextRequest } from 'next/server'
import { getProject } from '@/db/repo/projects'
import { latestRevision } from '@/db/repo/versions'
import { handle } from '@/lib/api'

/** What the last revision round changed; `null` before step 10 has changed anything. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/revision'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await getProject(id)
    return Response.json(await latestRevision(id))
  })
}
