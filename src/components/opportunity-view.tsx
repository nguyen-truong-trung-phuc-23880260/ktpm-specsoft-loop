'use client'

import { CardData, type Priority, type Statement } from '@/domain/card-data'
import { featurePriority } from '@/domain/requirement-checks'
import type { Card } from '@/domain/schemas'
import { isCandidateSupported, isStatementShown } from '@/domain/scope'
import type { CardCheckView } from '@/db/repo/evidence'
import { STATUS_STYLE } from '@/lib/card-style'

const COLUMNS: { priority: Priority; title: string }[] = [
  { priority: 'must', title: 'Must have' },
  { priority: 'should', title: 'Should have' },
  { priority: 'could', title: 'Could have' },
  { priority: 'not_now', title: 'Not now' },
]

function Statements({ title, statements, checks }: { title: string; statements: Statement[]; checks: Map<string, CardCheckView> }) {
  if (!statements.length) return null
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      <ul className="flex flex-col gap-2">
        {statements.map((s, i) => {
          const own = s.checkIds.flatMap((id) => checks.get(id) ?? [])
          const shown = isStatementShown(s, checks)
          return (
            <li key={i} className="flex flex-col gap-1">
              <span className={shown ? '' : 'text-muted-foreground'}>
                {!shown && <span className="mr-1 rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-900">Not verified</span>}
                {s.text}
              </span>
              {own.map((c) => (
                <details key={c.id} className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">
                    Quote from{' '}
                    <a href={c.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
                      {c.domain}
                    </a>
                  </summary>
                  <blockquote className="mt-1 border-l-2 pl-3 italic">“{c.quote}”</blockquote>
                  <p className="mt-1">Check: {c.rationale}</p>
                  {c.pageKind === 'vendor_comparison' && <p className="mt-1 text-amber-900">Written by a competitor or to sell: not enough to support a direction.</p>}
                </details>
              ))}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** S4: each candidate direction with what exists, what is missing and its sources, then the scope. */
export function OpportunityView({ cards, checks }: { cards: Card[]; checks: CardCheckView[] }) {
  const byId = new Map(checks.map((c) => [c.id, c]))
  const candidates = cards.filter((c) => c.type === 'differentiator')
  const features = cards.filter((c) => c.type === 'feature')
  const scoped = features.some((f) => featurePriority(f) !== 'undecided')
  if (!candidates.length && !scoped) return null

  return (
    <section className="flex flex-col gap-3" aria-label="Opportunity and scope">
      <h2 className="text-lg font-semibold">Opportunity and scope</h2>

      {candidates.map((card) => {
        const data = CardData.differentiator.safeParse(card.data).data
        const claims = data ? data.existsToday.length + data.unmetNeed.length : 0
        return (
          <article key={card.id} className={`flex flex-col gap-3 rounded-lg border-2 p-3 text-sm ${STATUS_STYLE[card.status].card}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-medium">
                <span className="mr-2 font-mono text-xs text-muted-foreground">{card.key}</span>
                {card.title}
              </h3>
              <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[card.status].badge}`}>{STATUS_STYLE[card.status].label}</span>
            </div>
            <p>{card.body}</p>
            {claims === 0 ? (
              <p className="text-muted-foreground">No claim about other products is made for this direction.</p>
            ) : (
              <>
                <p className="text-muted-foreground">
                  {data && isCandidateSupported(data, byId) ? 'The research backs the unmet need.' : 'The research does not back the unmet need: test it before building.'}
                </p>
                <Statements title="What exists today" statements={data!.existsToday} checks={byId} />
                <Statements title="What stays unmet" statements={data!.unmetNeed} checks={byId} />
              </>
            )}
            {data && data.testableBy && (
              <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
                <dt className="font-medium">Why it matters</dt>
                <dd>{data.whyItMatters}</dd>
                <dt className="font-medium">For whom</dt>
                <dd>{data.forWhom}</dd>
                <dt className="font-medium">How to test it</dt>
                <dd>{data.testableBy}</dd>
              </dl>
            )}
          </article>
        )
      })}

      {scoped && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((column) => (
            <div key={column.priority} className="flex flex-col gap-2 rounded-lg border p-3">
              <h3 className="text-sm font-semibold">{column.title}</h3>
              <ul className="flex flex-col gap-2 text-sm">
                {features
                  .filter((f) => featurePriority(f) === column.priority)
                  .map((f) => {
                    const reason = CardData.feature.safeParse(f.data).data?.reason
                    return (
                      <li key={f.id} className="flex flex-col">
                        <a href={`#card-${f.key}`} className="underline-offset-2 hover:underline">
                          <span className="mr-1 font-mono text-xs text-muted-foreground">{f.key}</span>
                          {f.title}
                        </a>
                        {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
                      </li>
                    )
                  })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
