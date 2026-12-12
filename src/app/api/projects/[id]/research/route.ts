import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { getProject } from '@/db/repo/projects'
import { handle, parseBody, workingVersionId } from '@/lib/api'
import { addByLink } from '@/research/add'
import { research } from '@/research/store'

/** The comparison table of the working version. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/research'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await research().listRows(await workingVersionId(id))))
}

const AddInput = z.object({ url: z.string().trim().min(3).max(2000), name: z.string().trim().max(80).optional() })

/** Adds a product or technology by link. 422 when the page can't be read, 503 when the provider is down. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/research'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const input = await parseBody(req, AddInput)
    const project = await getProject(id)
    const result = await addByLink({ id, ideaText: project.ideaText }, await workingVersionId(id), input, { signal: req.signal })
    return Response.json(result, { status: 201 })
  })
}
