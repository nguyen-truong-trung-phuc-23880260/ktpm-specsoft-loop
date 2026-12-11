import type { NextRequest } from 'next/server'
import { createCard, listCards } from '@/db/repo/cards'
import { CreateCardInput } from '@/domain/schemas'
import { handle, parseBody, workingVersionId } from '@/lib/api'

/** Cards of the working version. A card added through the API is user-authored, so CONFIRMED. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/cards'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await listCards(await workingVersionId(id))))
}

export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/cards'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const versionId = await workingVersionId(id)
    const card = await createCard(versionId, await parseBody(req, CreateCardInput), 'user')
    return Response.json(card, { status: 201 })
  })
}
