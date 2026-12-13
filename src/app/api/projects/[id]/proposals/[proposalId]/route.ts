import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { acceptProposal, rejectProposal } from '@/chat/proposals'
import { handle, parseBody } from '@/lib/api'

const Body = z.object({ action: z.enum(['accept', 'reject']) })

/** The user decides on a proposed change. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/proposals/[proposalId]'>) {
  const { id, proposalId } = await ctx.params
  return handle(async () => {
    const { action } = await parseBody(req, Body)
    return Response.json(action === 'accept' ? await acceptProposal(id, proposalId) : await rejectProposal(id, proposalId))
  })
}
