'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DecisionAnswer, DecisionRequest } from '@/domain/schemas'

type Choice = { kind: 'select' | 'edit'; optionId: string } | { kind: 'other' }

/**
 * Renders a DecisionRequest: question, context, option cards (explanation, example,
 * "recommended" badge), an Edit box pre-filled from the chosen option, and an Other box.
 * Calls `onSubmit` with a validated DecisionAnswer.
 */
export function DecisionForm({
  request,
  onSubmit,
  disabled = false,
}: {
  request: DecisionRequest
  onSubmit: (answer: DecisionAnswer) => void | Promise<void>
  disabled?: boolean
}) {
  const initial = request.options.find((o) => o.recommended)?.id ?? request.options[0]?.id
  const [choice, setChoice] = useState<Choice>({ kind: 'select', optionId: initial })
  const [editText, setEditText] = useState('')
  const [otherText, setOtherText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const optionText = (id: string) => {
    const o = request.options.find((x) => x.id === id)
    return o ? `${o.title}: ${o.explanation}` : ''
  }

  function pick(optionId: string) {
    setError(null)
    setChoice({ kind: 'select', optionId })
  }

  function startEdit(optionId: string) {
    setError(null)
    setEditText(optionText(optionId))
    setChoice({ kind: 'edit', optionId })
  }

  async function submit() {
    let answer: DecisionAnswer
    if (choice.kind === 'select') {
      answer = { kind: 'select', optionId: choice.optionId }
    } else if (choice.kind === 'edit') {
      if (!editText.trim()) return setError('Write your edited version, or pick the option as it is.')
      answer = { kind: 'edit', optionId: choice.optionId, text: editText.trim() }
    } else {
      if (!otherText.trim()) return setError('Describe your own answer, or pick one of the options.')
      answer = { kind: 'other', text: otherText.trim() }
    }
    setError(null)
    setBusy(true)
    try {
      await onSubmit(answer)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the answer.')
    } finally {
      setBusy(false)
    }
  }

  const selectedId = choice.kind === 'other' ? null : choice.optionId

  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-5 text-card-foreground"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <fieldset className="flex flex-col gap-3" disabled={disabled || busy}>
        <legend className="mb-1 text-lg font-semibold">{request.question}</legend>
        {request.context && <p className="text-sm text-muted-foreground">{request.context}</p>}

        {request.options.map((o) => {
          const selected = selectedId === o.id
          return (
            <div key={o.id} className={`rounded-lg border p-3 ${selected ? 'border-primary ring-1 ring-primary' : ''}`}>
              <label className="flex cursor-pointer gap-3">
                <input
                  type="radio"
                  name={`decision-${request.decisionId}`}
                  className="mt-1"
                  checked={selected}
                  onChange={() => pick(o.id)}
                />
                <span className="flex flex-col gap-1">
                  <span className="font-medium">
                    {o.id}. {o.title}
                    {o.recommended && (
                      <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                        recommended
                      </span>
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
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                    />
                  ) : (
                    <Button type="button" variant="ghost" size="sm" onClick={() => startEdit(o.id)}>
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
            <label className="flex cursor-pointer gap-3">
              <input
                type="radio"
                name={`decision-${request.decisionId}`}
                className="mt-1"
                checked={choice.kind === 'other'}
                onChange={() => {
                  setError(null)
                  setChoice({ kind: 'other' })
                }}
              />
              <span className="font-medium">Other: write your own</span>
            </label>
            {choice.kind === 'other' && (
              <textarea
                className="mt-2 min-h-20 w-full rounded-md border bg-background p-2 text-sm"
                aria-label="Your own answer"
                value={otherText}
                onChange={(e) => setOtherText(e.target.value)}
              />
            )}
          </div>
        )}
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" disabled={disabled || busy}>
          {busy ? 'Sending…' : 'Confirm answer'}
        </Button>
      </div>
    </form>
  )
}
