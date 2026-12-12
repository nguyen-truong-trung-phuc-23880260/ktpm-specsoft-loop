import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { DecisionMode } from '@/domain/schemas'
import { handle, parseBody } from '@/lib/api'
import { startStage } from '@/orchestrator/stages'

const StartStageInput = z.object({
  mode: DecisionMode.default('human'),
  userProfile: z.string().optional(),
})

/** Starts a stage and returns its run id; progress and decisions arrive over the events stream. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/stages/[stage]/start'>) {
  const { id, stage } = await ctx.params
  return handle(async () => {
    const { mode, userProfile } = await parseBody(req, StartStageInput)
    const { runId, stageRunId } = await startStage(id, stage, mode, { userProfile })
    return Response.json({ runId, stageRunId }, { status: 202 })
  })
}
