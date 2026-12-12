'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { shortCitation } from '@/domain/paper'
import { CELL_KEYS, CELL_LABELS, isShownAsFact, type CellRecord, type CellStatus } from '@/domain/related-work'
import type { MatrixRow } from '@/related-work/store'

const STATUS_TEXT: Record<CellStatus, { label: string; tone: string }> = {
  VERIFIED: { label: 'Quote found and supports the statement', tone: 'bg-green-100 text-green-900' },
  PARTIAL: { label: 'Quote found, supports part of the statement', tone: 'bg-amber-100 text-amber-900' },
  QUOTE_ONLY: { label: 'Quote found, support not checked', tone: 'bg-slate-100 text-slate-800' },
  UNSUPPORTED: { label: 'Not verified', tone: 'bg-red-100 text-red-900' },
  NONE: { label: '', tone: '' },
}

const LEVEL_TONE = { high: 'bg-green-100 text-green-900', medium: 'bg-amber-100 text-amber-900', low: 'bg-red-100 text-red-900' } as const

function Cell({ label, cell }: { label: string; cell: CellRecord }) {
  const status = STATUS_TEXT[cell.status]
  return (
    <div className="flex flex-col gap-1.5 text-sm" data-cell={label} data-status={cell.status}>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</h4>
      {cell.status === 'NONE' && <p className="text-muted-foreground">The paper does not say.</p>}
      {isShownAsFact(cell.status) && (
        <>
          <p>{cell.text}</p>
          <details className="group">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1" title={cell.quote}>
              <span className={`rounded-full px-2 py-0.5 text-xs ${status.tone}`}>{status.label}</span>
              <span className="text-xs text-muted-foreground underline-offset-2 group-open:hidden hover:underline">Show quote</span>
            </summary>
            <blockquote className="mt-1.5 border-l-2 pl-3 text-xs italic text-muted-foreground">“{cell.quote}”</blockquote>
            {cell.rationale && <p className="mt-1 text-xs text-muted-foreground">Check: {cell.rationale}</p>}
          </details>
        </>
      )}
      {cell.status === 'UNSUPPORTED' && (
        <>
          <p className="text-muted-foreground">This could not be confirmed from the paper, so it is not shown as a fact.</p>
          <details>
            <summary className="inline-flex cursor-pointer list-none items-center gap-1">
              <span className={`rounded-full px-2 py-0.5 text-xs ${status.tone}`}>{status.label}</span>
              <span className="text-xs text-muted-foreground underline-offset-2 hover:underline">Why?</span>
            </summary>
            <div className="mt-1.5 flex flex-col gap-1 text-xs text-muted-foreground">
              <p>The model said: {cell.text}</p>
              <p>{cell.found ? (cell.rationale ?? 'The quote does not back this statement.') : (cell.problem ?? 'The quote was not found in the paper.')}</p>
            </div>
          </details>
        </>
      )}
    </div>
  )
}

function PaperRow({ row, onRemove }: { row: MatrixRow; onRemove: () => void }) {
  const { source } = row
  const link = source.externalIds.doi && !source.externalIds.arxiv ? `https://doi.org/${source.externalIds.doi}` : source.externalIds.arxiv ? `https://arxiv.org/abs/${source.externalIds.arxiv}` : null
  const level = source.credibility?.level
  return (
    <li className="flex flex-col gap-3 rounded-xl border p-4" data-paper={source.title}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="font-medium leading-snug">
            {link ? (
              <a href={link} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                {source.title}
              </a>
            ) : (
              source.title
            )}
          </h3>
          <p className="text-xs text-muted-foreground">
            {shortCitation(source)}
            {source.venue ? ` · ${source.venue}` : ''}
            {source.citationCount != null ? ` · ${source.citationCount.toLocaleString()} citations` : ''}
            {row.addedBy === 'user' ? ' · added by you' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {level && <span className={`rounded-full px-2 py-0.5 text-xs ${LEVEL_TONE[level]}`}>Credibility: {level}</span>}
          <Button type="button" variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${source.title}`}>
            Remove
          </Button>
        </div>
      </header>
      {source.credibility && source.credibility.warnings.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {source.credibility.warnings.map((w) => (
            <li key={w} className="rounded-md bg-amber-50 px-2 py-0.5 text-xs text-amber-900">
              {w}
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        {CELL_KEYS.map((k) => (
          <Cell key={k} label={CELL_LABELS[k]} cell={row.cells[k]} />
        ))}
      </div>
    </li>
  )
}

/** S3: the related-work matrix. Every statement is backed by a quote from the paper, or marked as not verified. */
export function RelatedWorkMatrix({ projectId, rows, onChange }: { projectId: string; rows: MatrixRow[]; onChange: () => void }) {
  const [identifier, setIdentifier] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (!identifier.trim()) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/related-work`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
      setMessage({ kind: 'ok', text: body.note ? `Added "${body.row.source.title}". ${body.note}` : `Added "${body.row.source.title}".` })
      setIdentifier('')
      onChange()
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  async function remove(rowId: string) {
    await fetch(`/api/projects/${projectId}/related-work/${rowId}`, { method: 'DELETE' })
    onChange()
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="related-work-heading">
      <header className="flex flex-col gap-1">
        <h2 id="related-work-heading" className="text-lg font-semibold">
          Related work
        </h2>
        <p className="text-sm text-muted-foreground">
          Papers found for your idea. Each statement carries a quote from the paper; if the quote could not be found, the statement is marked as not verified.
        </p>
      </header>

      <form onSubmit={add} className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Add a paper you know
          <input
            className="rounded-md border bg-background px-3 py-1.5"
            placeholder="DOI, arXiv id or link, e.g. 2309.03409"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={busy}
          />
        </label>
        <Button type="submit" variant="outline" disabled={busy || !identifier.trim()} className="sm:mt-6">
          {busy ? 'Checking the reference…' : 'Add'}
        </Button>
      </form>
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-destructive' : 'text-green-800'}`}>
          {message.text}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No papers yet. Run step 3, or add one by its DOI.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <PaperRow key={r.id} row={r} onRemove={() => void remove(r.id)} />
          ))}
        </ul>
      )}
    </section>
  )
}
