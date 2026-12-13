'use client'

import type { CardLinkView } from '@/components/card-graph'
import { CardData } from '@/domain/card-data'
import type { Estimate, Verdict } from '@/domain/estimate'
import { estimateOf, estimateSummary, type FeasibilityReport } from '@/domain/plan'
import type { Card } from '@/domain/schemas'
import { STATUS_STYLE } from '@/lib/card-style'

const VERDICT: Record<Verdict | 'unknown', { label: string; badge: string; bar: string }> = {
  fits: { label: 'Fits', badge: 'bg-green-100 text-green-900', bar: 'bg-green-500' },
  tight: { label: 'Tight', badge: 'bg-amber-100 text-amber-900', bar: 'bg-amber-500' },
  exceeds: { label: 'Exceeds your limits', badge: 'bg-red-100 text-red-900', bar: 'bg-red-500' },
  unknown: { label: 'No limit to compare with', badge: 'bg-muted text-muted-foreground', bar: 'bg-muted-foreground' },
}

/** How much of a limit is used. */
function Bar({ label, text, limit }: { label: string; text: string; limit: Estimate['time'] }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span>
          {text}
          {limit && ` · ${VERDICT[limit.verdict].label.toLowerCase()}`}
        </span>
      </div>
      {limit && (
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${label}: ${limit.ratio === null ? 'over' : `${Math.round(limit.ratio * 100)}%`} of the limit`}>
          <div className={`h-full ${VERDICT[limit.verdict].bar}`} style={{ width: `${Math.min(100, (limit.ratio ?? 1) * 100)}%` }} />
        </div>
      )}
    </div>
  )
}

/**
 * S7: the milestones and tasks, the time and money against the user's limits, the assumptions
 * behind them, and the smaller plans that were offered. The bars follow the cards as they are now.
 */
export function PlanView({ cards, links, report }: { cards: Card[]; links: CardLinkView[]; report: FeasibilityReport | null }) {
  const tasks = cards.filter((c) => c.type === 'task')
  if (!report || !tasks.length) return null
  const { limits, costs, constants, note } = report.inputs
  const estimate = estimateOf({ cards, links, limits, costs })

  const milestoneOf = new Map(links.flatMap((l) => (l.relation === 'part_of' ? [[l.fromCardId, l.toCardId] as const] : [])))
  const order = (c: Card) => CardData.milestone.safeParse(c.data).data?.order ?? Number.MAX_SAFE_INTEGER
  const milestones = cards.filter((c) => c.type === 'milestone').sort((a, b) => order(a) - order(b))
  const groups = [
    ...milestones.map((m) => ({ id: m.id, title: `${m.key} ${m.title}`, outcome: m.body, items: tasks.filter((t) => milestoneOf.get(t.id) === m.id) })),
    { id: 'other', title: 'Not in a milestone', outcome: '', items: tasks.filter((t) => !milestones.some((m) => m.id === milestoneOf.get(t.id))) },
  ].filter((g) => g.items.length)

  return (
    <section className="flex flex-col gap-3" aria-label="Plan and feasibility">
      <h2 className="text-lg font-semibold">Plan and feasibility</h2>

      <div className="flex flex-col gap-3 rounded-lg border p-3">
        <span className={`self-start rounded-full px-2 py-0.5 text-sm ${VERDICT[estimate.verdict].badge}`}>{VERDICT[estimate.verdict].label}</span>
        <Bar
          label="Time"
          limit={estimate.time}
          text={
            estimate.weeks === null
              ? `about ${Math.round(estimate.cautiousHours)} hours of work; say your team size and hours a week to get weeks`
              : `about ${estimate.weeks.toFixed(1)} weeks${limits.deadlineWeeks ? ` of ${limits.deadlineWeeks}` : ', no deadline given'}`
          }
        />
        <Bar label="Running cost" limit={estimate.money} text={`$${estimate.monthlyCostUsd.toFixed(2)} a month${limits.monthlyBudgetUsd === undefined ? ', no budget given' : ` of $${limits.monthlyBudgetUsd}`}`} />
        <p className="text-xs text-muted-foreground">
          {Math.round(estimate.effortHours)} expected hours, {Math.round(estimate.cautiousHours)} with a safety margin of {constants.confidenceZ} standard deviations and{' '}
          {Math.round((constants.unlistedWork - 1) * 100)}% for unlisted work; {Math.round(constants.focus * 100)}% of the team’s hours go to the tasks. The longest chain of
          dependent tasks takes {Math.round(estimate.criticalPathHours)} hours. Task hours are estimates by the model.
        </p>
        {costs.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm">
            {costs.map((c, i) => (
              <li key={i}>
                {c.name}: {c.unitsPerMonth} × ${c.unitPriceUsd}
                {c.source === 'research' ? (
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    · “{c.quote}”{' '}
                    <a href={c.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
                      source
                    </a>
                  </span>
                ) : (
                  <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-xs">assumed price per {c.unit}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {report.stale && <p className="text-sm text-amber-700">The plan or a constraint changed since step 7 ran. The bars follow the cards; run it again to renew the smaller plans.</p>}
        {note && <p className="text-sm">Your note: {note}</p>}
      </div>

      {groups.map((g) => (
        <div key={g.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
          <h3 className="font-semibold">{g.title}</h3>
          {g.outcome && <p className="text-muted-foreground">{g.outcome}</p>}
          <ul className="flex flex-col gap-2">
            {g.items.map((t) => {
              const data = CardData.task.safeParse(t.data).data
              return (
                <li key={t.id} className={`flex flex-col gap-1 rounded-md border-l-4 pl-3 ${STATUS_STYLE[t.status].card}`}>
                  <div className="flex flex-wrap justify-between gap-2">
                    <a href={`#card-${t.key}`} className="underline-offset-2 hover:underline">
                      <span className="mr-1 font-mono text-xs text-muted-foreground">{t.key}</span>
                      {t.title}
                    </a>
                    {data && (
                      <span className="text-muted-foreground">
                        {data.hours.low}–{data.hours.high} h, likely {data.hours.likely}
                      </span>
                    )}
                  </div>
                  {data?.doneWhen && <span className="text-xs text-muted-foreground">Done when: {data.doneWhen}</span>}
                </li>
              )
            })}
          </ul>
        </div>
      ))}

      {report.suggestions.length > 0 && (
        <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Ways to shrink the plan that were offered</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {report.suggestions.map((s, i) => (
              <li key={i}>
                <span className="font-medium">{s.title}</span>
                {s.postponed.length > 0 && <span className="text-muted-foreground"> (postpones {s.postponed.join(', ')})</span>}
                <br />
                {estimateSummary(s.estimate, limits)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
