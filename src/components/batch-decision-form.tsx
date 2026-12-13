'use client'

import { useState } from 'react'
import { DecisionFields, SuggestedNote } from '@/components/decision-form'
import { Button } from '@/components/ui/button'
import type { BatchDecisionAnswer, BatchDecisionRequest, DecisionAnswer } from '@/domain/schemas'
import { describeAnswer, draftFromAnswer, draftToAnswer, initialDraft, type Draft } from '@/lib/decision-draft'

function without<T>(all: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([k]) => k !== key))
}

/**
 * Several questions on one screen, then one submit. Low-impact questions the system already
 * answered are listed as "assumed": each has a Change link and never blocks the user.
 */
export function BatchDecisionForm({
  request,
  onSubmit,
  disabled = false,
  suggestions,
  onDiscuss,
}: {
  request: BatchDecisionRequest
  onSubmit: (answer: BatchDecisionAnswer) => void | Promise<void>
  disabled?: boolean
  /** Drafts from the chat by question id; they fill the form and nothing more. */
  suggestions?: Record<string, DecisionAnswer>
  onDiscuss?: (decisionId: string) => void
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(request.items.map((item) => [item.decisionId, initialDraft(item)])),
  )
  // Assumed answers the user chose to change. Only these are sent back.
  const [changed, setChanged] = useState<Record<string, Draft>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [applied, setApplied] = useState<Record<string, DecisionAnswer>>({})

  const fresh = Object.entries(suggestions ?? {}).filter(([id, answer]) => applied[id] !== answer)
  if (fresh.length) {
    setApplied((all) => ({ ...all, ...Object.fromEntries(fresh) }))
    for (const [id, answer] of fresh) {
      const item = request.items.find((q) => q.decisionId === id)
      const assumed = request.assumed.find((a) => a.request.decisionId === id)
      if (item) setDrafts((all) => ({ ...all, [id]: draftFromAnswer(item, answer) }))
      else if (assumed) setChanged((all) => ({ ...all, [id]: draftFromAnswer(assumed.request, answer) }))
    }
  }

  async function submit() {
    const found: Record<string, string> = {}
    const answers: BatchDecisionAnswer['answers'] = []
    for (const item of request.items) {
      const result = draftToAnswer(drafts[item.decisionId])
      if ('error' in result) found[item.decisionId] = result.error
      else answers.push({ decisionId: item.decisionId, answer: result.answer })
    }
    for (const { request: q, answer: assumed } of request.assumed) {
      if (!changed[q.decisionId]) continue
      const result = draftToAnswer(changed[q.decisionId])
      if ('error' in result) found[q.decisionId] = result.error
      // Opening "Change" and agreeing is not a decision: only a different answer overrides the assumed one.
      else if (JSON.stringify(result.answer) !== JSON.stringify(assumed)) answers.push({ decisionId: q.decisionId, answer: result.answer })
    }
    setErrors(found)
    if (Object.keys(found).length) return setFormError('Some answers are incomplete.')
    setFormError(null)
    setBusy(true)
    try {
      await onSubmit({ answers })
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not send the answers.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-5 rounded-xl border bg-card p-5 text-card-foreground"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <header className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{request.title}</h2>
        {request.context && <p className="text-sm text-muted-foreground">{request.context}</p>}
        <p className="text-sm text-muted-foreground">
          {request.items.length} {request.items.length === 1 ? 'question needs' : 'questions need'} your answer.
        </p>
      </header>

      <fieldset className="flex flex-col gap-6" disabled={disabled || busy}>
        {request.items.map((item, i) => (
          <section key={item.decisionId} className="flex flex-col gap-2 border-t pt-4 first:border-t-0 first:pt-0">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Question {i + 1} of {request.items.length}
            </p>
            <DecisionFields
              heading="h3"
              request={item}
              draft={drafts[item.decisionId]}
              onChange={(d) => setDrafts((all) => ({ ...all, [item.decisionId]: d }))}
            />
            <SuggestedNote draft={drafts[item.decisionId]} suggestion={applied[item.decisionId]} />
            {onDiscuss && (
              <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => onDiscuss(item.decisionId)}>
                Discuss in chat
              </Button>
            )}
            {errors[item.decisionId] && (
              <p role="alert" className="text-sm text-destructive">
                {errors[item.decisionId]}
              </p>
            )}
          </section>
        ))}
      </fieldset>

      {request.assumed.length > 0 && (
        <section className="flex flex-col gap-2 border-t pt-4">
          <h3 className="text-base font-semibold">Assumed answers ({request.assumed.length})</h3>
          <p className="text-sm text-muted-foreground">
            These matter less, so I picked the most likely answer. They will not be marked as confirmed by you. Change any that is wrong.
          </p>
          <ul className="flex flex-col gap-2">
            {request.assumed.map(({ request: q, answer }) => {
              const draft = changed[q.decisionId]
              return (
                <li key={q.decisionId} className="rounded-lg border p-3 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium">{q.question}</span>
                      <span className="text-muted-foreground">Assumed: {describeAnswer(q, answer)}</span>
                    </div>
                    {!draft && (
                      <Button type="button" variant="ghost" size="sm" disabled={disabled || busy} onClick={() => setChanged((all) => ({ ...all, [q.decisionId]: draftFromAnswer(q, answer) }))}>
                        Change
                      </Button>
                    )}
                  </div>
                  {draft && (
                    <fieldset className="mt-3" disabled={disabled || busy}>
                      <DecisionFields heading="h3" request={q} draft={draft} onChange={(d) => setChanged((all) => ({ ...all, [q.decisionId]: d }))} />
                      <SuggestedNote draft={draft} suggestion={applied[q.decisionId]} />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="mt-2"
                        onClick={() => {
                          setChanged((all) => without(all, q.decisionId))
                          setErrors((all) => without(all, q.decisionId))
                        }}
                      >
                        Keep the assumed answer
                      </Button>
                      {errors[q.decisionId] && (
                        <p role="alert" className="text-sm text-destructive">
                          {errors[q.decisionId]}
                        </p>
                      )}
                    </fieldset>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      <div>
        <Button type="submit" disabled={disabled || busy}>
          {busy ? 'Sending…' : 'Confirm answers'}
        </Button>
      </div>
    </form>
  )
}
