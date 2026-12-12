'use client'

import { useCallback, useEffect, useState } from 'react'
import { BatchDecisionForm } from '@/components/batch-decision-form'
import { CardBoard } from '@/components/card-board'
import type { CardLinkView } from '@/components/card-graph'
import { DecisionForm } from '@/components/decision-form'
import { RephraseView } from '@/components/rephrase-view'
import { ResearchMatrix } from '@/components/research-matrix'
import { Button } from '@/components/ui/button'
import { RephrasingRecord } from '@/domain/rephrase'
import type { AnyDecisionAnswer, Card, DecisionMode, PendingRequest } from '@/domain/schemas'
import { isBatchRequest } from '@/domain/schemas'
import type { ResearchRowView } from '@/research/store'

type StageRun = { id: string; stage: string; runId: string; status: string; mode: string; error: string | null }
type Pending = { runId: string; stage: string; request: PendingRequest }

const STEPS = [
  { id: 's1', title: '1. Rephrase', blurb: 'Say your app idea back in plain language until you confirm it.' },
  { id: 's2', title: '2. Decompose', blurb: 'Split the idea into problem, users, goals and features, and ask what is unclear.' },
  { id: 's3', title: '3. Market research', blurb: 'Find existing products and technologies, and check every statement against a quote from their pages.' },
] as const

const EVENTS = ['stage-started', 'progress', 'decision-pending', 'decision-answered', 'stage-finished', 'stage-failed', 'data-changed']

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
  return body as T
}

function stepState(runs: StageRun[], stage: string): { label: string; tone: string; error?: string } {
  const latest = [...runs].reverse().find((r) => r.stage === stage)
  if (!latest) return { label: 'Not started', tone: 'text-muted-foreground' }
  if (latest.status === 'suspended') return { label: 'Waiting for you', tone: 'text-amber-700' }
  if (latest.status === 'running') return { label: 'Running…', tone: 'text-blue-700' }
  if (latest.status === 'success') return { label: 'Done', tone: 'text-green-700' }
  return { label: 'Failed', tone: 'text-destructive', error: latest.error ?? undefined }
}

/** The project workspace: stage steps, the pending decision, the rephrasing, the cards, and a live activity log. */
export function Workspace({ projectId }: { projectId: string }) {
  const [runs, setRuns] = useState<StageRun[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [rephrasing, setRephrasing] = useState<RephrasingRecord | null>(null)
  const [cards, setCards] = useState<Card[]>([])
  const [links, setLinks] = useState<CardLinkView[]>([])
  const [researchRows, setResearchRows] = useState<ResearchRowView[]>([])
  const [log, setLog] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<DecisionMode>('human')
  const dev = process.env.NODE_ENV !== 'production'

  const refresh = useCallback(async () => {
    try {
      const [list, project, cardList, linkList, rows] = await Promise.all([
        call<StageRun[]>(`/api/projects/${projectId}/stages`),
        call<{ rephrasing: unknown }>(`/api/projects/${projectId}`),
        call<Card[]>(`/api/projects/${projectId}/cards`),
        call<CardLinkView[]>(`/api/projects/${projectId}/links`),
        call<ResearchRowView[]>(`/api/projects/${projectId}/research`),
      ])
      setRuns(list)
      const parsed = RephrasingRecord.safeParse(project.rephrasing)
      setRephrasing(parsed.success ? parsed.data : null)
      setCards(cardList)
      setLinks(linkList)
      setResearchRows(rows)
      const waiting = list.find((r) => r.status === 'suspended')
      if (!waiting) return setPending(null)
      const { request } = await call<{ request: PendingRequest }>(`/api/projects/${projectId}/decisions/${waiting.runId}`)
      setPending({ runId: waiting.runId, stage: waiting.stage, request })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [projectId])

  useEffect(() => {
    // Load once, then follow the server's events; reloading the page restores the same view from the database.
    const first = setTimeout(() => void refresh(), 0)
    const source = new EventSource(`/api/projects/${projectId}/events`)
    const onEvent = (e: MessageEvent<string>) => {
      const event = JSON.parse(e.data) as { type: string; stage?: string; message?: string }
      setLog((l) => [...l.slice(-49), event.message ? `${event.stage}: ${event.message}` : `${event.stage ?? ''} ${event.type}`.trim()])
      if (event.type !== 'progress') void refresh()
    }
    for (const name of EVENTS) source.addEventListener(name, onEvent as EventListener)
    return () => {
      clearTimeout(first)
      source.close()
    }
  }, [projectId, refresh])

  async function start(stage: string, startMode: DecisionMode) {
    setError(null)
    try {
      await call(`/api/projects/${projectId}/stages/${stage}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: startMode }),
      })
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function answer(runId: string, a: AnyDecisionAnswer) {
    await call(`/api/projects/${projectId}/decisions/${runId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(a),
    })
    setPending(null)
  }

  const succeeded = (stage: string) => runs.some((r) => r.stage === stage && r.status === 'success')
  const active = runs.some((r) => r.status === 'running' || r.status === 'suspended')

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Steps</h2>
          <label className="flex items-center gap-2 text-sm">
            How should questions be answered?
            <select className="rounded-md border bg-background px-2 py-1" value={mode} onChange={(e) => setMode(e.target.value as DecisionMode)}>
              <option value="human">I will answer them</option>
              <option value="auto">Quick run: take the recommended answers</option>
              {dev && <option value="simulated">Simulated user (testing)</option>}
            </select>
          </label>
        </div>
        <ol className="flex flex-col gap-2">
          {STEPS.map((step) => {
            const state = stepState(runs, step.id)
            const needs = step.id === 's2' ? 's1' : step.id === 's3' ? 's2' : null
            const blocked = needs !== null && !succeeded(needs)
            return (
              <li key={step.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div className="flex flex-col">
                  <span className="font-medium">{step.title}</span>
                  <span className="text-sm text-muted-foreground">{step.blurb}</span>
                  {state.error && (
                    <span role="alert" className="mt-1 text-sm text-destructive">
                      {state.error}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className={`text-sm ${state.tone}`}>{state.label}</span>
                  <Button type="button" size="sm" variant="outline" disabled={blocked || active} title={blocked ? `Finish step ${needs?.slice(1)} first` : undefined} onClick={() => void start(step.id, mode)}>
                    {state.label === 'Not started' ? 'Start' : 'Run again'}
                  </Button>
                </div>
              </li>
            )
          })}
        </ol>
      </section>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {pending &&
        (isBatchRequest(pending.request) ? (
          <BatchDecisionForm key={pending.runId + pending.request.decisionId} request={pending.request} onSubmit={(a) => answer(pending.runId, a)} />
        ) : (
          <DecisionForm key={pending.runId + pending.request.decisionId} request={pending.request} onSubmit={(a) => answer(pending.runId, a)} />
        ))}

      {rephrasing && <RephraseView rephrasing={rephrasing} />}

      {(researchRows.length > 0 || succeeded('s2')) && <ResearchMatrix projectId={projectId} rows={researchRows} onChange={() => void refresh()} />}

      <CardBoard projectId={projectId} cards={cards} links={links} onChange={() => void refresh()} />

      {dev && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Dummy stage (framework check)</h2>
          <div className="flex gap-2">
            {(['human', 'auto', 'simulated'] as const).map((m) => (
              <Button key={m} variant="outline" disabled={active} onClick={() => void start('dummy', m)}>
                Run in {m} mode
              </Button>
            ))}
          </div>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Stage runs</h2>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing has run yet.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {runs.map((r) => (
              <li key={r.id}>
                <span className="font-medium">{r.stage}</span> · {r.mode} · {r.status === 'suspended' ? 'waiting for you' : r.status}
                {r.error && <span className="text-destructive"> · {r.error}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Activity</h2>
        <ul className="font-mono text-xs text-muted-foreground">{log.length === 0 ? <li>No activity yet.</li> : log.map((line, i) => <li key={i}>{line}</li>)}</ul>
      </section>
    </div>
  )
}
