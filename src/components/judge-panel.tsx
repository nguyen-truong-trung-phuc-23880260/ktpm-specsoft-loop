'use client'

import type { JudgeRoundView } from '@/db/repo/judges'
import { CRITERIA, JUDGE_NAMES, SEVERITIES, type Cluster, type Severity } from '@/domain/judges'
import type { Card, JudgeId } from '@/domain/schemas'

const SEVERITY: Record<Severity, { label: string; badge: string }> = {
  MAJOR: { label: 'Major', badge: 'bg-red-100 text-red-900' },
  MINOR: { label: 'Minor', badge: 'bg-amber-100 text-amber-900' },
  SUGGESTION: { label: 'Suggestion', badge: 'bg-muted text-muted-foreground' },
}

const name = (judge: string) => JUDGE_NAMES[judge as JudgeId] ?? judge

type Cards = { byId: Map<string, Card>; changed: Set<string> }

function Badge({ severity }: { severity: Severity }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs ${SEVERITY[severity].badge}`}>{SEVERITY[severity].label}</span>
}

/** The cards a finding is about, with a note on those changed or removed since they were judged. */
function Targets({ ids, cards }: { ids: string[]; cards: Cards }) {
  if (!ids.length) return null
  return (
    <span className="flex flex-wrap gap-1">
      {ids.map((id) => {
        const card = cards.byId.get(id)
        if (!card) return <span key={id} className="text-xs text-muted-foreground">(removed card)</span>
        return (
          <a key={id} href={`#card-${card.key}`} title={card.title} className="font-mono text-xs underline underline-offset-2">
            {card.key}
            {cards.changed.has(id) && <span className="ml-1 font-sans text-amber-700">changed since</span>}
          </a>
        )
      })}
    </span>
  )
}

/** One point several judges, or one alone, raised: each with their own words. */
function Point({ cluster, cards, note }: { cluster: Cluster; cards: Cards; note: string }) {
  const [first] = cluster.findings
  return (
    <li className="flex flex-col gap-1 rounded-md border p-2">
      <span className="flex flex-wrap items-center gap-2">
        <Badge severity={cluster.severity} />
        <span className="font-medium">{first.issue}</span>
        <Targets ids={cluster.targetCardIds} cards={cards} />
      </span>
      <span className="text-xs text-muted-foreground">{note}</span>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Arguments</summary>
        <ul className="mt-1 flex flex-col gap-2">
          {cluster.findings.map((f, i) => (
            <li key={i}>
              <span className="font-medium">
                {name(f.judge)} ({SEVERITY[f.severity].label.toLowerCase()}):
              </span>{' '}
              {f.issue} {f.reason}
              {f.suggestion && <span className="block">Suggestion: {f.suggestion}</span>}
            </li>
          ))}
        </ul>
      </details>
    </li>
  )
}

/** S9: what the judges agree and disagree on, then what each one said on its own. */
export function JudgePanel({ round, cards }: { round: JudgeRoundView | null; cards: Card[] }) {
  if (!round) return null
  const lookup: Cards = { byId: new Map(cards.map((c) => [c.id, c])), changed: new Set(round.changedCardIds) }

  return (
    <section className="flex flex-col gap-3" aria-label="Independent judges">
      <h2 className="text-lg font-semibold">Independent judges</h2>
      <p className="text-sm text-muted-foreground">
        Round {round.round}, on version {round.versionNumber} of the specification. Each judge read it without seeing the others.
      </p>
      {round.outdated && <p className="text-sm text-amber-700">The spec changed since this version was judged. Run steps 8 and 9 again to judge it as it is now.</p>}

      <div className="flex flex-col gap-2 text-sm">
        <h3 className="font-semibold">Agreed by two or more judges</h3>
        {round.consensus.length === 0 ? (
          <p className="text-muted-foreground">No point was raised by two judges.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {round.consensus.map((c) => (
              <Point key={c.id} cluster={c} cards={lookup} note={`Raised by ${c.judges.map(name).join(' and ')}`} />
            ))}
          </ul>
        )}
      </div>

      {round.disagreements.length > 0 && (
        <div className="flex flex-col gap-2 text-sm">
          <h3 className="font-semibold">Judges disagree</h3>
          <ul className="flex flex-col gap-2">
            {round.disagreements.map((d, i) => {
              if (d.kind === 'score_spread') {
                return (
                  <li key={i} className="rounded-md border p-2">
                    <span className="font-medium">{d.criterion}</span> is scored far apart:{' '}
                    {Object.entries(d.scores)
                      .map(([judge, score]) => `${name(judge)} ${score}`)
                      .join(', ')}
                  </li>
                )
              }
              const note = d.kind === 'only_major' ? `Only the ${name(d.cluster.judges[0])} judge raised this` : `${d.cluster.judges.map(name).join(' and ')} rate it two levels apart`
              return <Point key={i} cluster={d.cluster} cards={lookup} note={note} />
            })}
          </ul>
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {round.reports.map((r) => (
          <article key={r.judge} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm">
            <h3 className="font-semibold">{JUDGE_NAMES[r.judge]}</h3>
            <span className="break-all font-mono text-xs text-muted-foreground">{r.model}</span>
            {r.carriedFrom && <span className="text-xs text-muted-foreground">Kept from round {r.carriedFrom}: nothing in this judge&apos;s area changed.</span>}
            {r.error ? (
              <p className="text-destructive">No report: {r.error}</p>
            ) : (
              <>
                <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {CRITERIA[r.judge].map((criterion) => (
                    <div key={criterion} className="flex gap-1">
                      <dt className="text-muted-foreground">{criterion}</dt>
                      <dd className="font-medium">{r.scores[criterion] ?? '?'}/10</dd>
                    </div>
                  ))}
                </dl>
                {r.findings.length === 0 && <p className="text-muted-foreground">No findings.</p>}
                <ul className="flex flex-col gap-2">
                  {[...r.findings]
                    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
                    .map((f, i) => (
                      <li key={i} className="flex flex-col gap-1 border-t pt-2">
                        <span className="flex flex-wrap items-center gap-2">
                          <Badge severity={f.severity} />
                          <Targets ids={f.targetCardIds} cards={lookup} />
                        </span>
                        <span>{f.issue}</span>
                        <span className="text-xs text-muted-foreground">{f.reason}</span>
                        {f.suggestion && <span className="text-xs">Suggestion: {f.suggestion}</span>}
                      </li>
                    ))}
                </ul>
              </>
            )}
          </article>
        ))}
      </div>
    </section>
  )
}
