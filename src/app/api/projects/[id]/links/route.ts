import type { NextRequest } from 'next/server'
import { listLinks } from '@/db/repo/links'
import { handle, workingVersionId } from '@/lib/api'

/** Links between cards of the working version (the card graph view). */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/links'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const links = await listLinks(await workingVersionId(id))
    return Response.json(links.map(({ id, fromCardId, toCardId, relation }) => ({ id, fromCardId, toCardId, relation })))
  })
}
