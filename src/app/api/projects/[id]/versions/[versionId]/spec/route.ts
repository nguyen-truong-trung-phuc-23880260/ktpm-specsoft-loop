import type { NextRequest } from 'next/server'
import { ConflictError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { getVersion, loadSpecData } from '@/db/repo/versions'
import { renderSpec } from '@/domain/render-spec'
import { handle } from '@/lib/api'

/** The rendered Markdown of one version (skeleton renderer until M7). */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/versions/[versionId]/spec'>) {
  const { id, versionId } = await ctx.params
  return handle(async () => {
    const project = await getProject(id)
    const version = await getVersion(versionId)
    if (version.projectId !== id) throw new ConflictError('Version belongs to a different project.')
    const markdown = renderSpec(project.title, await loadSpecData(versionId))
    return new Response(markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
  })
}
