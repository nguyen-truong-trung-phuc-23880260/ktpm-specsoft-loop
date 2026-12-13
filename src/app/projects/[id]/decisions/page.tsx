import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { listProposals } from '@/chat/proposals'
import { listDecisions } from '@/db/repo/decisions'
import { NotFoundError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { DecisionAnswer, DecisionRequest } from '@/domain/schemas'

export default function DecisionsPage(props: PageProps<'/projects/[id]/decisions'>) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <History params={props.params} />
      </Suspense>
    </main>
  )
}

const WHO: Record<string, string> = { user: 'you', auto: 'recommended answer', 'simulated-user': 'simulated user' }

/** Every answered question and every proposed change, oldest first. */
async function History({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const project = await getProject(id).catch((e) => {
    if (e instanceof NotFoundError) notFound()
    throw e
  })
  const [decisions, proposals] = await Promise.all([listDecisions(id), listProposals(id)])

  const answers = decisions.flatMap((d) => {
    const request = DecisionRequest.safeParse(d.request)
    const answer = DecisionAnswer.safeParse(d.answer)
    if (!request.success || !answer.success || !d.answeredAt) return []
    const a = answer.data
    const option = a.kind === 'other' ? undefined : request.data.options.find((o) => o.id === a.optionId)
    const said = a.kind === 'select' ? (option?.title ?? a.optionId) : a.text
    return [{ id: d.id, at: d.answeredAt.toISOString(), step: d.stage, what: request.data.question, result: said, by: WHO[d.decidedBy ?? 'user'] ?? d.decidedBy }]
  })
  const changes = proposals.map((p) => ({ id: p.id, at: p.createdAt, step: p.origin, what: `Proposed change: ${p.summary}`, result: p.status, by: p.reason }))
  const entries = [...answers, ...changes].sort((a, b) => a.at.localeCompare(b.at))

  return (
    <>
      <header className="flex flex-col gap-2">
        <Link href={`/projects/${id}`} className="text-sm underline underline-offset-2">
          Back to the steps
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{project.title}: decisions</h1>
      </header>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing has been decided yet.</p>
      ) : (
        <ol className="flex flex-col gap-2 text-sm">
          {entries.map((e) => (
            <li key={e.id} className="rounded-md border p-3">
              <span className="text-xs text-muted-foreground">
                {e.step.toUpperCase()} · {e.at.slice(0, 16).replace('T', ' ')} UTC
              </span>
              <p className="font-medium">{e.what}</p>
              <p className="whitespace-pre-line">→ {e.result}</p>
              <p className="text-xs text-muted-foreground">{e.by}</p>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}
