import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { getProject } from '@/db/repo/projects'
import { handle, parseBody, workingVersionId } from '@/lib/api'
import { addPaperByIdentifier } from '@/related-work/add'
import { relatedWork } from '@/related-work/store'

/** The related-work matrix of the working version. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/related-work'>) {
  const { id } = await ctx.params
  return handle(async () => Response.json(await relatedWork().listRows(await workingVersionId(id))))
}

const AddInput = z.object({ identifier: z.string().trim().min(3).max(300) })

/** Adds a paper by DOI, arXiv id or link. 422 when no registry knows the reference. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/related-work'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const { identifier } = await parseBody(req, AddInput)
    const project = await getProject(id)
    const result = await addPaperByIdentifier({ id, ideaText: project.ideaText }, await workingVersionId(id), identifier, { signal: req.signal })
    return Response.json(result, { status: 201 })
  })
}
