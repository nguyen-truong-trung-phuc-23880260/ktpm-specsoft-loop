import type { NextRequest } from 'next/server'
import { connection } from 'next/server'
import { getProject } from '@/db/repo/projects'
import { diffVersions, getVersion } from '@/db/repo/versions'
import { ConflictError } from '@/db/repo/errors'
import { handle } from '@/lib/api'

/** GET .../versions/diff?from=<versionId>&to=<versionId> */
export async function GET(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/versions/diff'>) {
  await connection()
  const { id } = await ctx.params
  const from = req.nextUrl.searchParams.get('from')
  const to = req.nextUrl.searchParams.get('to')
  return handle(async () => {
    if (!from || !to) return Response.json({ error: 'from and to are required' }, { status: 400 })
    await getProject(id)
    const [a, b] = await Promise.all([getVersion(from), getVersion(to)])
    if (a.projectId !== id || b.projectId !== id) throw new ConflictError('Versions belong to a different project.')
    return Response.json(await diffVersions(from, to))
  })
}
