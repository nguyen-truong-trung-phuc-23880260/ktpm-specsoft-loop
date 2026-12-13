'use client'

import { useMemo, useState, type ReactNode } from 'react'
import type { CardLinkView } from '@/components/card-graph'
import { Diagram } from '@/components/diagram'
import { Button } from '@/components/ui/button'
import type { CardCheckView } from '@/db/repo/evidence'
import { CardData } from '@/domain/card-data'
import { checkDesign, hasDesign } from '@/domain/design-checks'
import type { Card, CardType } from '@/domain/schemas'
import { isStatementShown } from '@/domain/scope'
import { STATUS_STYLE } from '@/lib/card-style'

const TABS = ['Technology', 'Components', 'Data model', 'API', 'Screens'] as const
type Tab = (typeof TABS)[number]

function Item({ card, children }: { card: Card; children?: ReactNode }) {
  return (
    <article className={`flex flex-col gap-2 rounded-lg border-2 p-3 text-sm ${STATUS_STYLE[card.status].card}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">
          <a href={`#card-${card.key}`} className="underline-offset-2 hover:underline">
            <span className="mr-2 font-mono text-xs text-muted-foreground">{card.key}</span>
            {card.title}
          </a>
        </h3>
        <span className="flex items-center gap-1">
          {card.stale && <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-900">stale</span>}
          <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[card.status].badge}`}>{STATUS_STYLE[card.status].label}</span>
        </span>
      </div>
      {card.body && <p className="text-muted-foreground">{card.body}</p>}
      {children}
    </article>
  )
}

/** The chosen technology, what was not taken, and each reason with its quote or as not checked. */
function TechChoice({ card, checks }: { card: Card; checks: Map<string, CardCheckView> }) {
  const data = CardData.tech_choice.safeParse(card.data).data
  return (
    <Item card={card}>
      {data && data.reasons.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {data.reasons.map((reason, i) => {
            const own = reason.checkIds.flatMap((id) => checks.get(id) ?? [])
            const shown = isStatementShown(reason, checks)
            return (
              <li key={i}>
                <span className={shown ? '' : 'text-muted-foreground'}>{reason.text}</span>
                {!shown && <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-xs">{own.length ? 'not verified' : 'general knowledge, not checked'}</span>}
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
                  </details>
                ))}
              </li>
            )
          })}
        </ul>
      )}
      {data && data.alternatives.length > 0 && (
        <p className="text-xs text-muted-foreground">Not taken: {data.alternatives.map((a) => (a.whyNot ? `${a.name} (${a.whyNot})` : a.name)).join(' · ')}</p>
      )}
    </Item>
  )
}

function Endpoint({ card }: { card: Card }) {
  const data = CardData.endpoint.safeParse(card.data).data
  return (
    <Item card={card}>
      {data && (
        <>
          <code className="rounded bg-muted px-2 py-1 text-xs">
            {data.kind} {data.method} {data.path}
          </code>
          <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
            <dt className="font-medium">Who may call it</dt>
            <dd>{data.auth || 'not said'}</dd>
            <dt className="font-medium">Request</dt>
            <dd>{data.request || '-'}</dd>
            <dt className="font-medium">Response</dt>
            <dd>{data.response || '-'}</dd>
            {data.errors.length > 0 && (
              <>
                <dt className="font-medium">Errors</dt>
                <dd>{data.errors.join(' · ')}</dd>
              </>
            )}
          </dl>
        </>
      )}
    </Item>
  )
}

function Screen({ card }: { card: Card }) {
  const data = CardData.screen.safeParse(card.data).data
  return (
    <Item card={card}>
      {data && (
        <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Purpose</dt>
          <dd>{data.purpose}</dd>
          <dt className="font-medium">Shows</dt>
          <dd>{data.elements.join(' · ')}</dd>
          <dt className="font-medium">States</dt>
          <dd>{data.states.join(' · ')}</dd>
        </dl>
      )}
    </Item>
  )
}

/** S6: the technology, the parts, the data, the interfaces and the screens, and what lacks a design. */
export function DesignView({ cards, links, checks }: { cards: Card[]; links: CardLinkView[]; checks: CardCheckView[] }) {
  const [tab, setTab] = useState<Tab>('Technology')
  const byId = useMemo(() => new Map(checks.map((c) => [c.id, c])), [checks])
  const of = (type: CardType) => cards.filter((c) => c.type === type)

  const diagrams = useMemo(() => {
    const items = (type: CardType) => cards.filter((c) => c.type === type)
    const arrows = links.flatMap((l) => (l.relation === 'uses' ? [{ from: l.fromCardId, to: l.toCardId }] : []))
    const components = items('component').map((c) => ({ id: c.id, label: `${c.key}\n${c.title}`, title: c.body }))
    const entities = items('entity').map((c) => {
      const data = CardData.entity.safeParse(c.data).data
      return { id: c.id, label: [`${c.key} ${c.title}`, ...(data?.fields.map((f) => f.name) ?? [])].join('\n'), title: c.body }
    })
    return { components, entities, arrows }
  }, [cards, links])

  if (!hasDesign(cards)) return null
  const gaps = checkDesign({ cards, links }).filter((f) => f.code === 'no_design' || f.code === 'no_coverage')

  return (
    <section className="flex flex-col gap-3" aria-label="Design">
      <h2 className="text-lg font-semibold">Design</h2>

      <div className="rounded-lg border p-3 text-sm">
        <h3 className="font-semibold">Coverage</h3>
        {gaps.length === 0 ? (
          <p className="text-muted-foreground">Every must-have and quality requirement has a design.</p>
        ) : (
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
            {gaps.map((g) => (
              <li key={`${g.code}-${g.cardId}`}>
                <span className="mr-1 rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-900">Uncovered</span>
                {g.description}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="Part of the design">
        {TABS.map((t) => (
          <Button key={t} type="button" size="sm" variant={tab === t ? 'default' : 'outline'} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </Button>
        ))}
      </div>

      {tab === 'Technology' && of('tech_choice').map((c) => <TechChoice key={c.id} card={c} checks={byId} />)}
      {tab === 'Components' && (
        <>
          {diagrams.components.length > 0 && <Diagram key="components" label="Component diagram" items={diagrams.components} arrows={diagrams.arrows} />}
          {of('component').map((c) => (
            <Item key={c.id} card={c}>
              <p className="text-xs">{CardData.component.safeParse(c.data).data?.responsibilities.join(' · ')}</p>
            </Item>
          ))}
        </>
      )}
      {tab === 'Data model' && (
        <>
          {diagrams.entities.length > 0 && <Diagram key="entities" label="Entity diagram" items={diagrams.entities} arrows={diagrams.arrows} />}
          {of('entity').map((c) => {
            const data = CardData.entity.safeParse(c.data).data
            return (
              <Item key={c.id} card={c}>
                {data && (
                  <>
                    <ul className="flex list-disc flex-col gap-1 pl-5">
                      {data.fields.map((f) => (
                        <li key={f.name}>
                          <code>{f.name}</code> {f.type}
                          {f.required ? ', required' : ''}
                          {f.notes && <span className="text-muted-foreground"> · {f.notes}</span>}
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                      {data.personalData ? 'Personal data. ' : ''}
                      Kept: {data.retention || 'not said'}
                    </p>
                  </>
                )}
              </Item>
            )
          })}
        </>
      )}
      {tab === 'API' && of('endpoint').map((c) => <Endpoint key={c.id} card={c} />)}
      {tab === 'Screens' && of('screen').map((c) => <Screen key={c.id} card={c} />)}
    </section>
  )
}
