import type { NextRequest } from 'next/server'
import { handle, workingVersionId } from '@/lib/api'
import { relatedWork } from '@/related-work/store'

/** Removes a paper from the matrix (the source stays known, so a later search does not lose it). */
export async function DELETE(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/related-work/[rowId]'>) {
  const { id, rowId } = await ctx.params
  return handle(async () => {
    await relatedWork().deleteRow(await workingVersionId(id), rowId)
    return new Response(null, { status: 204 })
  })
}
