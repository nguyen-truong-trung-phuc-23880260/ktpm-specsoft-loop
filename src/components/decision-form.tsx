'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DecisionAnswer, DecisionRequest } from '@/domain/schemas'
import { draftFromAnswer, draftToAnswer, initialDraft, pickOption, pickOther, startEdit, type Draft } from '@/lib/decision-draft'

/**
 * One question: context, option cards (explanation, example, "recommended" badge), an Edit box
 * pre-filled from the chosen option, and an Other box. Controlled, so a batch can hold many.
 */
export function DecisionFields({
  request,
  draft,
  onChange,
  heading = 'legend',
}: {
  request: DecisionRequest
  draft: Draft
  onChange: (draft: Draft) => void
  heading?: 'legend' | 'h3'
}) {
  const { choice } = draft
  const selectedId = choice.kind === 'other' ? null : choice.optionId
  const name = `decision-${request.decisionId}`
  const Title = heading === 'legend' ? 'legend' : 'h3'

  return (
    <div className="flex flex-col gap-3">
      <Title className={heading === 'legend' ? 'mb-1 text-lg font-semibold' : 'text-base font-semibold'}>{request.question}</Title>
      {request.context && <p className="whitespace-pre-line text-sm text-muted-foreground">{request.context}</p>}

      {request.options.map((o) => {
        const selected = selectedId === o.id
        return (
          <div key={o.id} className={`rounded-lg border p-3 ${selected ? 'border-primary ring-1 ring-primary' : ''}`}>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="radio" name={name} className="mt-1" checked={selected} onChange={() => onChange(pickOption(draft, o.id))} />
              <span className="flex flex-col gap-1">
                <span className="font-medium">
                  {o.id}. {o.title}
                  {o.recommended && (
                    <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">recommended</span>
                  )}
                </span>
                <span className="text-sm">{o.explanation}</span>
                {o.example && <span className="text-sm italic text-muted-foreground">Example: {o.example}</span>}
              </span>
            </label>
            {selected && request.allowEdit && (
              <div className="mt-2 pl-6">
                {choice.kind === 'edit' ? (
                  <textarea
                    className="min-h-20 w-full rounded-md border bg-background p-2 text-sm"
                    aria-label={`Edit option ${o.id}`}
                    value={draft.editText}
                    onChange={(e) => onChange({ ...draft, editText: e.target.value })}
                  />
                ) : (
                  <Button type="button" variant="ghost" size="sm" onClick={() => onChange(startEdit(request, draft, o.id))}>
                    Edit this option
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      })}

      {request.allowOther && (
        <div className={`rounded-lg border p-3 ${choice.kind === 'other' ? 'border-primary ring-1 ring-primary' : ''}`}>
          <label className="flex cursor-pointer items-start gap-3">
            <input type="radio" name={name} className="mt-1" checked={choice.kind === 'other'} onChange={() => onChange(pickOther(draft))} />
            <span className="font-medium">Other: write your own</span>
          </label>
          {choice.kind === 'other' && (
            <textarea
              className="mt-2 min-h-20 w-full rounded-md border bg-background p-2 text-sm"
              aria-label="Your own answer"
              value={draft.otherText}
              onChange={(e) => onChange({ ...draft, otherText: e.target.value })}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** Says that the form holds the assistant's draft, until the user changes or submits it. */
export function SuggestedNote({ draft, suggestion }: { draft: Draft; suggestion?: DecisionAnswer }) {
  const current = draftToAnswer(draft)
  if (!suggestion || !('answer' in current) || JSON.stringify(current.answer) !== JSON.stringify(suggestion)) return null
  return <p className="text-sm text-amber-700">Suggested by the assistant. It counts only when you confirm it.</p>
}

/** A single decision: the fields plus a Confirm button that validates before sending. */
export function DecisionForm({
  request,
  onSubmit,
  disabled = false,
  suggestion,
  onDiscuss,
}: {
  request: DecisionRequest
  onSubmit: (answer: DecisionAnswer) => void | Promise<void>
  disabled?: boolean
  /** A draft from the chat; it fills the form and nothing more. */
  suggestion?: DecisionAnswer
  onDiscuss?: () => void
}) {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(request))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [applied, setApplied] = useState<DecisionAnswer>()
  if (suggestion && suggestion !== applied) {
    setApplied(suggestion)
    setDraft(draftFromAnswer(request, suggestion))
  }

  async function submit() {
    const result = draftToAnswer(draft)
    if ('error' in result) return setError(result.error)
    setError(null)
    setBusy(true)
    try {
      await onSubmit(result.answer)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the answer.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-5 text-card-foreground"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <fieldset className="flex flex-col gap-3" disabled={disabled || busy}>
        <DecisionFields
          request={request}
          draft={draft}
          onChange={(d) => {
            setError(null)
            setDraft(d)
          }}
        />
      </fieldset>
      <SuggestedNote draft={draft} suggestion={applied} />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={disabled || busy}>
          {busy ? 'Sending…' : 'Confirm answer'}
        </Button>
        {onDiscuss && (
          <Button type="button" variant="ghost" onClick={onDiscuss}>
            Discuss in chat
          </Button>
        )}
      </div>
    </form>
  )
}
