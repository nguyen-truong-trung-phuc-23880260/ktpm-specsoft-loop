import type { NextRequest } from 'next/server'
import { handle, workingVersionId } from '@/lib/api'
import { research } from '@/research/store'

/** Removes a row from the table (its pages stay known to the project). */
export async function DELETE(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/research/[rowId]'>) {
  const { id, rowId } = await ctx.params
  return handle(async () => {
    await research().deleteRow(await workingVersionId(id), rowId)
    return new Response(null, { status: 204 })
  })
}
