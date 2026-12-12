import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { Workspace as ProjectWorkspace } from '@/components/workspace'
import { NotFoundError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'

export default function ProjectPage(props: PageProps<'/projects/[id]'>) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Workspace params={props.params} />
      </Suspense>
    </main>
  )
}

async function Workspace({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const project = await getProject(id).catch((e) => {
    if (e instanceof NotFoundError) notFound()
    throw e
  })
  return (
    <>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{project.title}</h1>
        <p className="text-sm text-muted-foreground">{project.ideaText}</p>
      </header>
      <ProjectWorkspace projectId={project.id} />
    </>
  )
}
