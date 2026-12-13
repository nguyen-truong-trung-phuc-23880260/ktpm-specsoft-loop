import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { SpecMarkdown } from '@/components/spec-markdown'
import { NotFoundError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { listVersions, loadSpecData } from '@/db/repo/versions'
import { renderSections } from '@/domain/render-spec'

export default function SpecPage(props: PageProps<'/projects/[id]/spec'>) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Spec params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  )
}

type Props = Pick<PageProps<'/projects/[id]/spec'>, 'params' | 'searchParams'>

/** One version of the spec in its 15 sections: the newest saved one unless another is chosen. */
async function Spec({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const project = await getProject(id).catch((e) => {
    if (e instanceof NotFoundError) notFound()
    throw e
  })
  const versions = [...(await listVersions(id))].reverse()
  const version = versions.find((v) => v.id === query.version) ?? versions.find((v) => v.kind !== 'working') ?? versions[0]
  if (!version) notFound()
  const sections = renderSections(await loadSpecData(version.id))
  const label = (v: (typeof versions)[number]) => (v.kind === 'working' ? 'Current state' : `Version ${v.number}${v.kind === 'final' ? ' (final)' : ''}`)

  return (
    <>
      <header className="flex flex-col gap-2">
        <Link href={`/projects/${id}`} className="text-sm underline underline-offset-2">
          Back to the steps
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{project.title}</h1>
        <nav aria-label="Versions" className="flex flex-wrap items-center gap-2 text-sm">
          {versions.map((v) => (
            <Link
              key={v.id}
              href={`/projects/${id}/spec?version=${v.id}`}
              aria-current={v.id === version.id ? 'page' : undefined}
              className={`rounded-md border px-2 py-1 ${v.id === version.id ? 'bg-muted font-medium' : ''}`}
              title={v.summary || undefined}
            >
              {label(v)}
            </Link>
          ))}
          {version.kind === 'working' ? (
            <a href={`/api/projects/${id}/versions/${version.id}/spec`} className="ml-auto underline underline-offset-2">
              Open as Markdown
            </a>
          ) : (
            <span className="ml-auto flex items-center gap-3">
              Export:
              {(['md', 'json', 'pdf'] as const).map((format) => (
                <a key={format} href={`/api/projects/${id}/export?format=${format}&version=${version.id}`} className="underline underline-offset-2">
                  {format === 'md' ? 'Markdown' : format.toUpperCase()}
                </a>
              ))}
            </span>
          )}
        </nav>
        {!versions.some((v) => v.kind !== 'working') && <p className="text-sm text-muted-foreground">Step 8 saves a version of the specification. This is how it stands now.</p>}
      </header>
      {sections.map((s, i) => (
        <section key={s.title} className="flex flex-col gap-2">
          <h2 className="border-b pb-1 text-lg font-semibold">
            {i + 1}. {s.title}
          </h2>
          <SpecMarkdown markdown={s.markdown} />
        </section>
      ))}
    </>
  )
}
