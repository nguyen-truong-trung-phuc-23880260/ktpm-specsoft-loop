'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { CELL_KEYS, CELL_LABELS, isShownAsFact, type CellKey, type CellRecord, type CellStatus } from '@/domain/research'
import { cellWarnings, type SubjectKind } from '@/domain/web-page'
import type { ResearchRowView, SourceView } from '@/research/store'

const STATUS_TEXT: Record<CellStatus, { label: string; tone: string }> = {
  VERIFIED: { label: 'Quote found and supports the statement', tone: 'bg-green-100 text-green-900' },
  PARTIAL: { label: 'Quote found, supports part of the statement', tone: 'bg-amber-100 text-amber-900' },
  QUOTE_ONLY: { label: 'Quote found, support not checked', tone: 'bg-slate-100 text-slate-800' },
  UNSUPPORTED: { label: 'Not verified', tone: 'bg-red-100 text-red-900' },
  NONE: { label: '', tone: '' },
}

const GROUPS: { kind: SubjectKind; title: string }[] = [
  { kind: 'product', title: 'Products' },
  { kind: 'technology', title: 'Technologies' },
]

function SourceLink({ source }: { source: SourceView }) {
  return (
    <a href={source.url} target="_blank" rel="noreferrer noopener" title={source.title} className="underline underline-offset-2">
      {source.domain}
    </a>
  )
}

function Cell({ label, cell, source, warnings }: { label: string; cell: CellRecord; source?: SourceView; warnings: string[] }) {
  const status = STATUS_TEXT[cell.status]
  return (
    <div className="flex flex-col items-start gap-1.5 text-sm" data-cell={label} data-status={cell.status}>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</h4>
      {cell.status === 'NONE' && <p className="text-muted-foreground">The pages do not say.</p>}
      {isShownAsFact(cell.status) && (
        <>
          <p>{cell.text}</p>
          {source && (
            <p className="text-xs text-muted-foreground">
              Source: <SourceLink source={source} />
            </p>
          )}
          <details className="group">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1" title={cell.quote}>
              <span className={`rounded-full px-2 py-0.5 text-xs ${status.tone}`}>{status.label}</span>
              <span className="text-xs text-muted-foreground underline-offset-2 group-open:hidden hover:underline">Show quote</span>
            </summary>
            <blockquote className="mt-1.5 border-l-2 pl-3 text-xs italic text-muted-foreground">“{cell.quote}”</blockquote>
            {cell.rationale && <p className="mt-1 text-xs text-muted-foreground">Check: {cell.rationale}</p>}
          </details>
          {warnings.length > 0 && (
            <ul className="flex flex-wrap gap-1">
              {warnings.map((w) => (
                <li key={w} className="rounded-md bg-amber-50 px-2 py-0.5 text-xs text-amber-900">
                  {w}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {cell.status === 'UNSUPPORTED' && (
        <>
          <p className="text-muted-foreground">This could not be confirmed from the page, so it is not shown as a fact.</p>
          <details>
            <summary className="inline-flex cursor-pointer list-none items-center gap-1">
              <span className={`rounded-full px-2 py-0.5 text-xs ${status.tone}`}>{status.label}</span>
              <span className="text-xs text-muted-foreground underline-offset-2 hover:underline">Why?</span>
            </summary>
            <div className="mt-1.5 flex flex-col gap-1 text-xs text-muted-foreground">
              <p>The model said: {cell.text}</p>
              <p>{cell.found ? (cell.rationale ?? 'The quote does not back this statement.') : (cell.problem ?? 'The quote was not found on the page.')}</p>
              {source && (
                <p>
                  Page: <SourceLink source={source} />
                </p>
              )}
            </div>
          </details>
        </>
      )}
    </div>
  )
}

function SubjectRow({ row, onRemove }: { row: ResearchRowView; onRemove?: () => void }) {
  const sources = new Map(row.sources.map((s) => [s.id, s]))
  const primary = sources.get(row.primarySourceId)
  const now = new Date()
  const warnings = (key: CellKey) => {
    const source = sources.get(row.cells[key].sourceId ?? '')
    return source ? cellWarnings(key, row.subjectKind, source, now) : []
  }
  return (
    <li className="flex flex-col gap-3 rounded-xl border p-4" data-subject={row.subjectName}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h4 className="font-medium leading-snug">{row.subjectName}</h4>
          <p className="text-xs text-muted-foreground">
            {primary && <SourceLink source={primary} />}
            {row.addedBy === 'user' ? ' · added by you' : ''}
          </p>
        </div>
        {onRemove && (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${row.subjectName}`}>
            Remove
          </Button>
        )}
      </header>
      <div className="grid gap-4 sm:grid-cols-2">
        {CELL_KEYS.map((k) => (
          <Cell key={k} label={CELL_LABELS[row.subjectKind][k]} cell={row.cells[k]} source={sources.get(row.cells[k].sourceId ?? '')} warnings={warnings(k)} />
        ))}
      </div>
    </li>
  )
}

/** S3: the comparison table. Every statement is backed by a quote from a web page, or marked as not verified. */
export function ResearchMatrix({ projectId, rows, onChange, readOnly = false }: { projectId: string; rows: ResearchRowView[]; onChange: () => void; readOnly?: boolean }) {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (!url.trim()) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/research`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url, name: name.trim() || undefined }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
      setMessage({ kind: 'ok', text: body.note ? `Added "${body.row.subjectName}". ${body.note}` : `Added "${body.row.subjectName}".` })
      setUrl('')
      setName('')
      onChange()
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  async function remove(rowId: string) {
    await fetch(`/api/projects/${projectId}/research/${rowId}`, { method: 'DELETE' })
    onChange()
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="research-heading">
      <header className="flex flex-col gap-1">
        <h2 id="research-heading" className="text-lg font-semibold">
          Market and technology research
        </h2>
        <p className="text-sm text-muted-foreground">
          Existing products and the technologies your features need. Each statement carries a quote from a web page; if the quote could not be found, the statement is marked as not verified.
        </p>
        {rows.some((r) => r.stale) && (
          <p className="text-sm text-orange-900">The problem or the target users changed since this research. Run step 3 again to check it.</p>
        )}
      </header>

      {!readOnly && (
        <form onSubmit={add} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex flex-[2] flex-col gap-1 text-sm">
            Add a product or technology you know
            <input className="rounded-md border bg-background px-3 py-1.5" placeholder="Link to its page" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            Name (optional)
            <input className="rounded-md border bg-background px-3 py-1.5" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} disabled={busy} />
          </label>
          <Button type="submit" variant="outline" disabled={busy || !url.trim()}>
            {busy ? 'Reading the page…' : 'Add'}
          </Button>
        </form>
      )}
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-destructive' : 'text-green-800'}`}>
          {message.text}
        </p>
      )}

      {rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing in the table yet. Run step 3, or add one by its link.</p>}
      {GROUPS.map(({ kind, title }) => {
        const group = rows.filter((r) => r.subjectKind === kind)
        if (group.length === 0) return null
        return (
          <div key={kind} className="flex flex-col gap-3">
            <h3 className="font-semibold">{title}</h3>
            <ul className="flex flex-col gap-3">
              {group.map((r) => (
                <SubjectRow key={r.id} row={r} onRemove={readOnly ? undefined : () => void remove(r.id)} />
              ))}
            </ul>
          </div>
        )
      })}
    </section>
  )
}
