import type { NextRequest } from 'next/server'
import { deleteCard, getCard, updateCard } from '@/db/repo/cards'
import { UpdateCardInput } from '@/domain/schemas'
import { handle, parseBody, workingVersionId } from '@/lib/api'

type Ctx = RouteContext<'/api/projects/[id]/cards/[cardId]'>

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { id, cardId } = await ctx.params
  return handle(async () => Response.json(await getCard(await workingVersionId(id), cardId)))
}

/** A user edit keeps or sets the card CONFIRMED. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { id, cardId } = await ctx.params
  return handle(async () => {
    const versionId = await workingVersionId(id)
    return Response.json(await updateCard(versionId, cardId, await parseBody(req, UpdateCardInput), 'user'))
  })
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const { id, cardId } = await ctx.params
  return handle(async () => {
    await deleteCard(await workingVersionId(id), cardId)
    return new Response(null, { status: 204 })
  })
}
