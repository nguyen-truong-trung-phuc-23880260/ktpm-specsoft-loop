import type { NextRequest } from 'next/server'
import { latestJudgeRound } from '@/db/repo/judges'
import { getProject } from '@/db/repo/projects'
import { handle } from '@/lib/api'

/** The newest round of judge reports; `null` before step 9 has run. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/judges'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await getProject(id)
    return Response.json(await latestJudgeRound(id))
  })
}
