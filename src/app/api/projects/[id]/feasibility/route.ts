import type { NextRequest } from 'next/server'
import { getFeasibility } from '@/db/repo/feasibility'
import { handle, workingVersionId } from '@/lib/api'

/** The latest estimate of the working version's plan; `null` before step 7 has run. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/feasibility'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await getFeasibility(await workingVersionId(id))))
}
