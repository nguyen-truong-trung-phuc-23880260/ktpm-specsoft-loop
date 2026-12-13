'use client'

import type { CardLinkView } from '@/components/card-graph'
import { qualityData, requirementData, vagueFindings } from '@/domain/requirement-checks'
import { questionId } from '@/domain/requirements'
import { isBatchRequest, type Card, type PendingRequest } from '@/domain/schemas'
import { STATUS_STYLE } from '@/lib/card-style'

/** The text with the given words marked. */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g')
  return (
    <>
      {text.split(pattern).map((part, i) =>
        words.includes(part) ? (
          <mark key={i} className="rounded bg-amber-200 px-0.5" title="Can't be checked as written">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}

function Requirement({ card, pending }: { card: Card; pending: PendingRequest | null }) {
  const requirement = card.type === 'requirement' ? requirementData(card) : undefined
  const quality = card.type === 'quality_requirement' ? qualityData(card) : undefined
  const words = [...new Set(card.status === 'MISSING' ? [] : vagueFindings(card).flatMap((f) => f.words))]
  const question = pending && isBatchRequest(pending) ? pending.items.find((q) => q.decisionId === questionId(card.id)) : undefined

  return (
    <article className={`flex flex-col gap-2 rounded-lg border-2 p-3 text-sm ${STATUS_STYLE[card.status].card}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">
          <span className="mr-2 font-mono text-xs text-muted-foreground">{card.key}</span>
          <Marked text={card.title} words={words} />
        </h4>
        <span className="flex items-center gap-1">
          {requirement && <span className="rounded-full border px-2 py-0.5 text-xs">{requirement.priority}</span>}
          {quality && <span className="rounded-full border px-2 py-0.5 text-xs">{quality.category}</span>}
          {card.stale && <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-900">stale</span>}
          <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[card.status].badge}`}>{STATUS_STYLE[card.status].label}</span>
        </span>
      </div>
      {card.body && (
        <p>
          <Marked text={card.body} words={words} />
        </p>
      )}
      {requirement && (
        <>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {requirement.acceptanceCriteria.map((c, i) => (
              <li key={i}>
                <strong>Given</strong> {c.given}, <strong>when</strong> {c.when}, <strong>then</strong> <Marked text={c.then} words={words} />
              </li>
            ))}
          </ul>
          {requirement.edgeCases.length > 0 && (
            <div className="text-muted-foreground">
              Edge cases:
              <ul className="flex list-disc flex-col gap-1 pl-5">
                {requirement.edgeCases.map((e, i) => (
                  <li key={i}>
                    <Marked text={e} words={words} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {quality && (
        <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Target</dt>
          <dd>
            <Marked text={quality.target} words={words} />
          </dd>
          <dt className="font-medium">How it is checked</dt>
          <dd>{quality.howVerified}</dd>
        </dl>
      )}
      {question && (
        <p className="text-amber-700">
          Suggested wordings (answer the question above): {question.options.map((o) => o.prefill).filter(Boolean).join(' · ')}
        </p>
      )}
    </article>
  )
}

/** S5: requirements grouped by the feature they refine, then the quality requirements. */
export function RequirementsTable({ cards, links, pending }: { cards: Card[]; links: CardLinkView[]; pending: PendingRequest | null }) {
  const requirements = cards.filter((c) => c.type === 'requirement')
  const quality = cards.filter((c) => c.type === 'quality_requirement')
  if (!requirements.length && !quality.length) return null

  const refines = new Map(links.filter((l) => l.relation === 'refines').map((l) => [l.fromCardId, l.toCardId]))
  const features = cards.filter((c) => c.type === 'feature')
  const groups = [
    ...features.map((f) => ({ id: f.id, title: `${f.key} ${f.title}`, items: requirements.filter((r) => refines.get(r.id) === f.id) })),
    { id: 'other', title: 'Not linked to a feature', items: requirements.filter((r) => !features.some((f) => f.id === refines.get(r.id))) },
    { id: 'quality', title: 'Quality requirements', items: quality },
  ].filter((g) => g.items.length)

  return (
    <section className="flex flex-col gap-3" aria-label="Requirements">
      <h2 className="text-lg font-semibold">Requirements</h2>
      {groups.map((g) => (
        <div key={g.id} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-muted-foreground">{g.title}</h3>
          {g.items.map((card) => (
            <Requirement key={card.id} card={card} pending={pending} />
          ))}
        </div>
      ))}
    </section>
  )
}
