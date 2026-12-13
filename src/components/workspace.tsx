'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { BatchDecisionForm } from '@/components/batch-decision-form'
import { CardBoard } from '@/components/card-board'
import { ChatPanel, type AnswerSuggestion } from '@/components/chat-panel'
import type { CardLinkView } from '@/components/card-graph'
import { DecisionForm } from '@/components/decision-form'
import { DesignView } from '@/components/design-view'
import { JudgePanel } from '@/components/judge-panel'
import { OpportunityView } from '@/components/opportunity-view'
import { PlanView } from '@/components/plan-view'
import { RephraseView } from '@/components/rephrase-view'
import { RequirementsTable } from '@/components/requirements-table'
import { ResearchMatrix } from '@/components/research-matrix'
import { RevisionView, type Revision } from '@/components/revision-view'
import { Button } from '@/components/ui/button'
import type { ChatFocus } from '@/db/repo/chat'
import type { CardCheckView } from '@/db/repo/evidence'
import type { JudgeRoundView } from '@/db/repo/judges'
import type { FeasibilityReport } from '@/domain/plan'
import { RephrasingRecord } from '@/domain/rephrase'
import type { AnyDecisionAnswer, Card, DecisionAnswer, DecisionMode, PendingRequest } from '@/domain/schemas'
import { isBatchRequest } from '@/domain/schemas'
import type { ResearchRowView } from '@/research/store'

type StageRun = { id: string; stage: string; runId: string; status: string; mode: string; error: string | null }
type Pending = { runId: string; stage: string; request: PendingRequest }

/** `needs` is the step that must be done first. */
const STEPS = [
  { id: 's1', needs: null, title: '1. Rephrase', blurb: 'Say your app idea back in plain language until you confirm it.' },
  { id: 's2', needs: 's1', title: '2. Decompose', blurb: 'Split the idea into problem, users, goals and features, and ask what is unclear.' },
  { id: 's3', needs: 's2', title: '3. Market research', blurb: 'Find existing products and technologies, and check every statement against a quote from their pages.' },
  { id: 's4', needs: 's2', title: '4. Opportunity and scope', blurb: 'Choose a reason to build it, and what goes into the first version. Step 3 first gives it something to rest on.' },
  { id: 's5', needs: 's4', title: '5. Requirements', blurb: 'Turn each feature in scope into requirements that can be tested.' },
  { id: 's6', needs: 's5', title: '6. Design', blurb: 'Choose the technology, then design the parts, data, interfaces and screens.' },
  { id: 's7', needs: 's6', title: '7. Plan and feasibility', blurb: 'Plan the work, and check it against your time and budget.' },
  { id: 's8', needs: 's7', title: '8. Specification', blurb: 'Put everything into one specification and save it as a version.' },
  { id: 's9', needs: 's8', title: '9. Independent judges', blurb: 'Five judges review the saved version, each on its own.' },
  { id: 's10', needs: 's9', title: '10. Revise and confirm', blurb: 'Decide what to change, see what changed, and confirm the final version.' },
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

/** The project workspace: the chat beside stage steps, the pending decision, the rephrasing, the cards, and a live activity log. */
export function Workspace({ projectId }: { projectId: string }) {
  const [runs, setRuns] = useState<StageRun[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [rephrasing, setRephrasing] = useState<RephrasingRecord | null>(null)
  const [cards, setCards] = useState<Card[]>([])
  const [links, setLinks] = useState<CardLinkView[]>([])
  const [researchRows, setResearchRows] = useState<ResearchRowView[]>([])
  const [checks, setChecks] = useState<CardCheckView[]>([])
  const [feasibility, setFeasibility] = useState<FeasibilityReport | null>(null)
  const [judgeRound, setJudgeRound] = useState<JudgeRoundView | null>(null)
  const [revision, setRevision] = useState<Revision | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<DecisionMode>('human')
  const dev = process.env.NODE_ENV !== 'production'
  const [refreshKey, setRefreshKey] = useState(0)
  const [chatOpen, setChatOpen] = useState(false) // narrow screens only
  const [focus, setFocus] = useState<ChatFocus | null>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  const [suggested, setSuggested] = useState<{ runId: string; answers: Record<string, DecisionAnswer> }>({ runId: '', answers: {} })

  const refresh = useCallback(async () => {
    setRefreshKey((k) => k + 1)
    try {
      const [list, project, cardList, linkList, rows, checkList, report, judged, revised] = await Promise.all([
        call<StageRun[]>(`/api/projects/${projectId}/stages`),
        call<{ rephrasing: unknown; status: string }>(`/api/projects/${projectId}`),
        call<Card[]>(`/api/projects/${projectId}/cards`),
        call<CardLinkView[]>(`/api/projects/${projectId}/links`),
        call<ResearchRowView[]>(`/api/projects/${projectId}/research`),
        call<CardCheckView[]>(`/api/projects/${projectId}/checks`),
        call<FeasibilityReport | null>(`/api/projects/${projectId}/feasibility`),
        call<JudgeRoundView | null>(`/api/projects/${projectId}/judges`),
        call<Revision | null>(`/api/projects/${projectId}/revision`),
      ])
      setRuns(list)
      const parsed = RephrasingRecord.safeParse(project.rephrasing)
      setRephrasing(parsed.success ? parsed.data : null)
      setCards(cardList)
      setLinks(linkList)
      setResearchRows(rows)
      setChecks(checkList)
      setFeasibility(report)
      setJudgeRound(judged)
      setRevision(revised)
      setConfirmed(project.status === 'confirmed')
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

  function ask(about: ChatFocus) {
    setFocus(about)
    setChatOpen(true)
    setFocusRequest((n) => n + 1)
  }

  function suggest({ runId, decisionId, answer }: AnswerSuggestion) {
    setSuggested((s) => ({ runId, answers: { ...(s.runId === runId ? s.answers : {}), [decisionId]: answer } }))
  }

  const suggestions = pending && suggested.runId === pending.runId ? suggested.answers : undefined
  const blocked = runs.some((r) => r.status === 'suspended')
    ? 'Answer the open question first.'
    : runs.some((r) => r.status === 'running')
      ? 'Wait until the running step is finished.'
      : null
  const succeeded = (stage: string) => runs.some((r) => r.stage === stage && r.status === 'success')
  const active = runs.some((r) => r.status === 'running' || r.status === 'suspended')

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-8">
      <div className="flex min-w-0 flex-col gap-8">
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
        {confirmed && (
          <p role="status" className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-900">
            The specification is confirmed as final. It can be read and exported, and no longer changed.
          </p>
        )}
        <ol className="flex flex-col gap-2">
          {STEPS.map((step) => {
            const state = stepState(runs, step.id)
            const blocked = step.needs !== null && !succeeded(step.needs)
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
                  <Button type="button" size="sm" variant="outline" disabled={blocked || active || confirmed} title={blocked ? `Finish step ${step.needs?.slice(1)} first` : undefined} onClick={() => void start(step.id, mode)}>
                    {state.label === 'Not started' ? 'Start' : 'Run again'}
                  </Button>
                </div>
              </li>
            )
          })}
        </ol>
        <nav aria-label="Project pages" className="flex flex-wrap gap-4 text-sm font-medium">
          {succeeded('s8') && (
            <Link href={`/projects/${projectId}/spec`} className="underline underline-offset-2">
              Read and export the specification
            </Link>
          )}
          {succeeded('s8') && (
            <Link href={`/projects/${projectId}/versions`} className="underline underline-offset-2">
              Versions
            </Link>
          )}
          {runs.length > 0 && (
            <Link href={`/projects/${projectId}/decisions`} className="underline underline-offset-2">
              Decisions
            </Link>
          )}
        </nav>
      </section>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {pending &&
        (isBatchRequest(pending.request) ? (
          <BatchDecisionForm
            key={pending.runId + pending.request.decisionId}
            request={pending.request}
            onSubmit={(a) => answer(pending.runId, a)}
            suggestions={suggestions}
            onDiscuss={(decisionId) => ask({ decisionId })}
          />
        ) : (
          <DecisionForm
            key={pending.runId + pending.request.decisionId}
            request={pending.request}
            onSubmit={(a) => answer(pending.runId, a)}
            suggestion={suggestions?.[pending.request.decisionId]}
            onDiscuss={() => ask({ decisionId: pending.request.decisionId })}
          />
        ))}

      <RevisionView projectId={projectId} revision={revision} cards={cards} />

      {rephrasing && <RephraseView rephrasing={rephrasing} />}

      {(researchRows.length > 0 || succeeded('s2')) && <ResearchMatrix projectId={projectId} rows={researchRows} onChange={() => void refresh()} readOnly={confirmed} />}

      <OpportunityView cards={cards} checks={checks} />

      <RequirementsTable cards={cards} links={links} pending={pending?.request ?? null} />

      <DesignView cards={cards} links={links} checks={checks} />

      <PlanView cards={cards} links={links} report={feasibility} />

      <JudgePanel round={judgeRound} cards={cards} />

      <CardBoard projectId={projectId} cards={cards} links={links} onChange={() => void refresh()} onAsk={(cardId) => ask({ cardId })} readOnly={confirmed} />

      {dev && !confirmed && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Dummy stage (framework check)</h2>
          <div className="flex flex-wrap gap-2">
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

      {/* One panel, so the conversation survives: a column when wide, a drawer when narrow. */}
      <aside className={`${chatOpen ? 'fixed inset-y-0 right-0 z-20 w-full max-w-md bg-background p-3 pb-16' : 'hidden'} lg:sticky lg:inset-auto lg:top-4 lg:z-auto lg:block lg:h-[calc(100vh-9rem)] lg:w-auto lg:max-w-none lg:p-0`}>
        <ChatPanel
          projectId={projectId}
          refreshKey={refreshKey}
          cards={cards}
          focus={focus}
          focusRequest={focusRequest}
          onClearFocus={() => setFocus(null)}
          blocked={blocked}
          questionPending={pending !== null}
          onSuggestion={suggest}
        />
      </aside>
      <Button type="button" className="fixed right-4 bottom-4 z-30 shadow-lg lg:hidden" onClick={() => setChatOpen((open) => !open)}>
        {chatOpen ? 'Close chat' : 'Chat'}
      </Button>
    </div>
  )
}
