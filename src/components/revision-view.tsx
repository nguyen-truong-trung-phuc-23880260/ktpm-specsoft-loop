'use client'

import Link from 'next/link'
import { DiffView, keysOf } from '@/components/diff-view'
import type { SpecDiff } from '@/domain/diff'
import type { Card } from '@/domain/schemas'

export type Revision = { before: { id: string; number: number }; after: { id: string; number: number }; diff: SpecDiff }

/** S10: what the last round of revisions changed. */
export function RevisionView({ projectId, revision, cards }: { projectId: string; revision: Revision | null; cards: Card[] }) {
  if (!revision) return null
  const { before, after, diff } = revision
  return (
    <section className="flex flex-col gap-2" aria-label="What changed">
      <h2 className="text-lg font-semibold">What the last revision changed</h2>
      <p className="text-sm text-muted-foreground">
        From version {before.number} to version {after.number}.{' '}
        <Link href={`/projects/${projectId}/versions?from=${before.id}&to=${after.id}`} className="underline underline-offset-2">
          Open on its own page
        </Link>
      </p>
      <DiffView diff={diff} keys={keysOf(diff, cards)} />
    </section>
  )
}
