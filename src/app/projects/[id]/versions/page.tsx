import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { DiffView, keysOf } from '@/components/diff-view'
import { NotFoundError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { diffVersions, listVersions, loadSpecData } from '@/db/repo/versions'

export default function VersionsPage(props: PageProps<'/projects/[id]/versions'>) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Versions params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  )
}

type Props = Pick<PageProps<'/projects/[id]/versions'>, 'params' | 'searchParams'>

/** The versions of a project and what differs between two of them. */
async function Versions({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const project = await getProject(id).catch((e) => {
    if (e instanceof NotFoundError) notFound()
    throw e
  })
  const versions = await listVersions(id)
  const saved = versions.filter((v) => v.kind !== 'working')
  const to = versions.find((v) => v.id === query.to) ?? saved.at(-1)
  const from = versions.find((v) => v.id === query.from) ?? versions.findLast((v) => v.kind !== 'working' && to && v.number < to.number)
  const diff = from && to ? await diffVersions(from.id, to.id) : null
  const name = (v: (typeof versions)[number]) => (v.kind === 'working' ? 'Current state' : `Version ${v.number}`)

  return (
    <>
      <header className="flex flex-col gap-2">
        <Link href={`/projects/${id}`} className="text-sm underline underline-offset-2">
          Back to the steps
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{project.title}: versions</h1>
      </header>

      <ul className="flex flex-col gap-1 text-sm">
        {[...versions].reverse().map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-2">
            <Link href={`/projects/${id}/spec?version=${v.id}`} className="font-medium underline underline-offset-2">
              {name(v)}
            </Link>
            {v.kind === 'final' && <span className="rounded-full bg-green-100 px-2 text-xs text-green-900">final</span>}
            <span className="text-muted-foreground">
              {v.summary}
              {v.kind !== 'working' && ` · ${v.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`}
            </span>
          </li>
        ))}
      </ul>

      <form method="get" className="flex flex-wrap items-end gap-3 text-sm">
        {(['from', 'to'] as const).map((side) => (
          <label key={side} className="flex flex-col gap-1">
            {side === 'from' ? 'Compare' : 'with'}
            <select name={side} defaultValue={(side === 'from' ? from : to)?.id} className="rounded-md border bg-background px-2 py-1">
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {name(v)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button type="submit" className="rounded-md border px-3 py-1 font-medium">
          Show the difference
        </button>
      </form>

      {diff && from && to ? (
        <section className="flex flex-col gap-2" aria-label="Difference">
          <h2 className="text-lg font-semibold">
            From {name(from).toLowerCase()} to {name(to).toLowerCase()}
          </h2>
          <DiffView diff={diff} keys={keysOf(diff, (await loadSpecData(to.id)).cards)} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">There are not two versions to compare yet. Step 8 saves the first one.</p>
      )}
    </>
  )
}
