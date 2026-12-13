import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { ConflictError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { getVersion, listVersions, loadSpecData } from '@/db/repo/versions'
import { renderSections, renderSpec } from '@/domain/render-spec'
import { handle } from '@/lib/api'
import { htmlToPdf } from '@/lib/pdf'
import { specHtml } from '@/lib/spec-html'

const Format = z.enum(['md', 'json', 'pdf'])
const DRAFT = 'Draft: this version is not confirmed as final.'

const TYPES = { md: 'text/markdown; charset=utf-8', json: 'application/json; charset=utf-8', pdf: 'application/pdf' } as const

/**
 * GET .../export?format=md|json|pdf&version=<versionId>: one saved version as a file. Without
 * `version` it is the final one, else the newest saved one.
 */
export async function GET(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/export'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const format = Format.parse(req.nextUrl.searchParams.get('format') ?? 'md')
    const project = await getProject(id)
    const wanted = req.nextUrl.searchParams.get('version')
    const saved = (await listVersions(id)).filter((v) => v.kind !== 'working')
    const version = wanted ? await getVersion(wanted) : (saved.findLast((v) => v.kind === 'final') ?? saved.at(-1))
    if (!version) throw new ConflictError('There is no saved version to export. Step 8 saves one.')
    if (version.projectId !== id) throw new ConflictError('Version belongs to a different project.')

    const data = await loadSpecData(version.id)
    const note = version.kind === 'final' ? undefined : DRAFT
    let body: BodyInit
    if (format === 'json') {
      const about = { number: version.number, kind: version.kind, summary: version.summary, createdAt: version.createdAt }
      body = `${JSON.stringify({ project: { id, title: project.title, idea: project.ideaText }, version: about, spec: data }, null, 2)}\n`
    } else if (format === 'md') {
      const markdown = renderSpec(project.title, data)
      body = note ? markdown.replace(/^(.*\n)/, `$1\n_${note}_\n`) : markdown
    } else {
      body = new Uint8Array(await htmlToPdf(specHtml(project.title, renderSections(data), note)))
    }

    const slug = project.title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'spec'
    const name = `${slug}-v${version.number}${version.kind === 'final' ? '-final' : ''}.${format}`
    return new Response(body, { headers: { 'content-type': TYPES[format], 'content-disposition': `attachment; filename="${name}"` } })
  })
}
