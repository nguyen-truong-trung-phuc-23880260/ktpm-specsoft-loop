import type { NextRequest } from 'next/server'
import { confirmCard } from '@/db/repo/cards'
import { handle, workingVersionId } from '@/lib/api'

/** The user accepts a card as it is. */
export async function POST(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/cards/[cardId]/confirm'>) {
  const { id, cardId } = await ctx.params
  return handle(async () => Response.json(await confirmCard(await workingVersionId(id), cardId)))
}
