import type { NextRequest } from 'next/server'
import { listCardChecks } from '@/db/repo/evidence'
import { handle, workingVersionId } from '@/lib/api'

/** The evidence checks behind the statements on cards of the working version, each with its page. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/checks'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await listCardChecks(await workingVersionId(id))))
}
