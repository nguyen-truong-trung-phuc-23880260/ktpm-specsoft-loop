'use client'

import { useCallback, useEffect, useState } from 'react'
import { DecisionForm } from '@/components/decision-form'
import { Button } from '@/components/ui/button'
import type { DecisionAnswer, DecisionMode, DecisionRequest } from '@/domain/schemas'

type StageRun = { id: string; stage: string; runId: string; status: string; mode: string; error: string | null }
type Pending = { runId: string; request: DecisionRequest }

const EVENTS = ['stage-started', 'progress', 'decision-pending', 'decision-answered', 'stage-finished', 'stage-failed', 'data-changed']

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
  return body as T
}

/** Stage runs of a project with live updates, and the form for the decision a run is waiting on. */
export function StagePanel({ projectId }: { projectId: string }) {
  const [runs, setRuns] = useState<StageRun[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const list = await call<StageRun[]>(`/api/projects/${projectId}/stages`)
      setRuns(list)
      const waiting = list.find((r) => r.status === 'suspended')
      if (!waiting) return setPending(null)
      const { request } = await call<{ request: DecisionRequest }>(`/api/projects/${projectId}/decisions/${waiting.runId}`)
      setPending({ runId: waiting.runId, request })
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

  async function start(mode: DecisionMode) {
    setError(null)
    try {
      await call(`/api/projects/${projectId}/stages/dummy/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      })
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function answer(runId: string, a: DecisionAnswer) {
    await call(`/api/projects/${projectId}/decisions/${runId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(a),
    })
    setPending(null)
  }

  return (
    <div className="flex flex-col gap-6">
      {process.env.NODE_ENV !== 'production' && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Dummy stage (framework check)</h2>
          <div className="flex gap-2">
            {(['human', 'auto', 'simulated'] as const).map((mode) => (
              <Button key={mode} variant="outline" onClick={() => void start(mode)}>
                Run in {mode} mode
              </Button>
            ))}
          </div>
        </section>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {pending && <DecisionForm key={pending.request.decisionId + pending.runId} request={pending.request} onSubmit={(a) => answer(pending.runId, a)} />}

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Stage runs</h2>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing has run yet.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {runs.map((r) => (
              <li key={r.id}>
                <span className="font-medium">{r.stage}</span> · {r.mode} ·{' '}
                {r.status === 'suspended' ? 'waiting for you' : r.status}
                {r.error && <span className="text-destructive"> · {r.error}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Activity</h2>
        <ul className="font-mono text-xs text-muted-foreground">
          {log.length === 0 ? <li>No activity yet.</li> : log.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </section>
    </div>
  )
}
