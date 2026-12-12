import type { NextRequest } from 'next/server'
import { NotFoundError } from '@/db/repo/errors'
import { AnyDecisionAnswer } from '@/domain/schemas'
import { handle, parseBody } from '@/lib/api'
import { answerDecision, getPendingDecision } from '@/orchestrator/stages'

/** The decision this run is waiting for: `{ request, path, kind }` (kind: single or batch). 404 when it is not waiting. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/decisions/[runId]'>) {
  const { id, runId } = await ctx.params
  return handle(async () => {
    const pending = await getPendingDecision(id, runId)
    if (!pending) throw new NotFoundError('The run is not waiting for a decision.')
    return Response.json(pending)
  })
}

/** Answers the pending decision and resumes the run; 202 because the rest of the stage keeps running. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/decisions/[runId]'>) {
  const { id, runId } = await ctx.params
  return handle(async () => {
    const answer = await parseBody(req, AnyDecisionAnswer)
    await answerDecision(id, runId, answer)
    return Response.json({ accepted: true }, { status: 202 })
  })
}
