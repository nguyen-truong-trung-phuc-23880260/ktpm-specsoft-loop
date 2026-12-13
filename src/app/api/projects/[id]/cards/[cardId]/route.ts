import type { NextRequest } from 'next/server'
import { getCard } from '@/db/repo/cards'
import { UpdateCardInput } from '@/domain/schemas'
import { handle, parseBody, workingVersionId } from '@/lib/api'
import { applyUserChange } from '@/orchestrator/stages'

type Ctx = RouteContext<'/api/projects/[id]/cards/[cardId]'>

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { id, cardId } = await ctx.params
  return handle(async () => Response.json(await getCard(await workingVersionId(id), cardId)))
}

/** A user edit keeps or sets the card CONFIRMED, and marks the cards that depend on it stale. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { id, cardId } = await ctx.params
  return handle(async () => {
    const versionId = await workingVersionId(id)
    const input = await parseBody(req, UpdateCardInput)
    await getCard(versionId, cardId) // 404 before anything is written
    await applyUserChange(id, { ops: [{ op: 'update_card', cardId, ...input }] })
    return Response.json(await getCard(versionId, cardId))
  })
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const { id, cardId } = await ctx.params
  return handle(async () => {
    await getCard(await workingVersionId(id), cardId)
    await applyUserChange(id, { ops: [{ op: 'remove_card', cardId }] })
    return new Response(null, { status: 204 })
  })
}
