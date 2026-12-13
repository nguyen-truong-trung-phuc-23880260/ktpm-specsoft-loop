'use client'

import { useState } from 'react'
import { CardGraph, type CardLinkView } from '@/components/card-graph'
import { Button } from '@/components/ui/button'
import type { Card } from '@/domain/schemas'
import { CARD_TYPE_ORDER, STATUS_STYLE } from '@/lib/card-style'

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`)
}

/**
 * The cards of the working version, grouped by type and coloured by status, with inline edit and
 * a Confirm button (only the user can confirm). A toggle switches to the graph view.
 */
export function CardBoard({
  projectId,
  cards,
  links,
  onChange,
  onAsk,
  readOnly = false,
}: {
  projectId: string
  cards: Card[]
  links: CardLinkView[]
  onChange: () => void
  onAsk: (cardId: string) => void
  /** The specification is final: nothing can be confirmed or edited. */
  readOnly?: boolean
}) {
  const [view, setView] = useState<'list' | 'graph'>('list')
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState({ title: '', body: '' })
  const [error, setError] = useState<string | null>(null)

  async function act(fn: () => Promise<void>) {
    setError(null)
    try {
      await fn()
      onChange()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  if (cards.length === 0) return null
  const counts = cards.reduce<Record<string, number>>((n, c) => ({ ...n, [c.status]: (n[c.status] ?? 0) + 1 }), {})

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <h2 className="text-lg font-semibold">Cards ({cards.length})</h2>
          <p className="text-xs text-muted-foreground">
            {Object.entries(counts)
              .map(([status, n]) => `${n} ${STATUS_STYLE[status as Card['status']].label.toLowerCase()}`)
              .join(' · ')}
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="View">
          <Button type="button" size="sm" variant={view === 'list' ? 'default' : 'outline'} onClick={() => setView('list')}>
            List
          </Button>
          <Button type="button" size="sm" variant={view === 'graph' ? 'default' : 'outline'} onClick={() => setView('graph')}>
            Graph
          </Button>
        </div>
      </header>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {view === 'graph' ? (
        <CardGraph cards={cards} links={links} />
      ) : (
        CARD_TYPE_ORDER.map(({ type, label }) => {
          const group = cards.filter((c) => c.type === type)
          if (group.length === 0) return null
          return (
            <div key={type} className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-muted-foreground">{label}</h3>
              {group.map((card) => {
                const style = STATUS_STYLE[card.status]
                const isEditing = editing === card.id
                return (
                  <article key={card.id} id={`card-${card.key}`} className={`flex scroll-mt-4 flex-col gap-2 rounded-lg border-2 p-3 target:ring-2 target:ring-primary ${style.card}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {isEditing ? (
                        <input
                          className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm font-medium"
                          aria-label="Card title"
                          value={draft.title}
                          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                        />
                      ) : (
                        <h4 className="font-medium">
                          <span className="mr-2 font-mono text-xs text-muted-foreground">{card.key}</span>
                          {card.title}
                        </h4>
                      )}
                      <span className="flex items-center gap-1">
                        {card.stale && <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-900">stale</span>}
                        <span className={`rounded-full px-2 py-0.5 text-xs ${style.badge}`}>{style.label}</span>
                      </span>
                    </div>
                    {isEditing ? (
                      <textarea
                        className="min-h-20 w-full rounded-md border bg-background p-2 text-sm"
                        aria-label="Card text"
                        value={draft.body}
                        onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground">{card.body || <em>Nothing here yet.</em>}</p>
                    )}
                    <div className="flex gap-1">
                      {isEditing ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            disabled={!draft.title.trim()}
                            onClick={() =>
                              void act(async () => {
                                await send(`/api/projects/${projectId}/cards/${card.id}`, 'PATCH', { title: draft.title, body: draft.body })
                                setEditing(null)
                              })
                            }
                          >
                            Save (confirms the card)
                          </Button>
                          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <>
                          {!readOnly && (card.status !== 'CONFIRMED' || card.stale) && (
                            <Button type="button" size="sm" variant="outline" onClick={() => void act(() => send(`/api/projects/${projectId}/cards/${card.id}/confirm`, 'POST'))}>
                              {card.status === 'CONFIRMED' ? 'Still correct' : 'Confirm'}
                            </Button>
                          )}
                          {!readOnly && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setDraft({ title: card.title, body: card.body })
                                setEditing(card.id)
                              }}
                            >
                              Edit
                            </Button>
                          )}
                          <Button type="button" size="sm" variant="ghost" onClick={() => onAsk(card.id)}>
                            Ask about this
                          </Button>
                        </>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          )
        })
      )}
    </section>
  )
}
