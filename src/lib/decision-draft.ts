import type { DecisionAnswer, DecisionRequest } from '@/domain/schemas'

/** What the user has picked so far for one question. */
export type Choice = { kind: 'select' | 'edit'; optionId: string } | { kind: 'other' }
export type Draft = { choice: Choice; editText: string; otherText: string }

/** Text the Edit box starts with: the option's own prefill, else "title: explanation". */
export function editPrefill(request: DecisionRequest, optionId: string): string {
  const option = request.options.find((o) => o.id === optionId)
  if (!option) return ''
  return option.prefill ?? `${option.title}: ${option.explanation}`
}

/** The recommended option (or the first) is preselected, so a user who agrees only has to confirm. */
export function initialDraft(request: DecisionRequest): Draft {
  const optionId = (request.options.find((o) => o.recommended) ?? request.options[0]).id
  return { choice: { kind: 'select', optionId }, editText: '', otherText: '' }
}

/** A draft that shows an existing answer (used to let the user change an assumed answer). */
export function draftFromAnswer(request: DecisionRequest, answer: DecisionAnswer): Draft {
  if (answer.kind === 'select') return { choice: answer, editText: '', otherText: '' }
  if (answer.kind === 'edit') return { choice: { kind: 'edit', optionId: answer.optionId }, editText: answer.text, otherText: '' }
  return { choice: { kind: 'other' }, editText: '', otherText: answer.text }
}

export function pickOption(draft: Draft, optionId: string): Draft {
  return { ...draft, choice: { kind: 'select', optionId } }
}

export function startEdit(request: DecisionRequest, draft: Draft, optionId: string): Draft {
  return { ...draft, choice: { kind: 'edit', optionId }, editText: editPrefill(request, optionId) }
}

export function pickOther(draft: Draft): Draft {
  return { ...draft, choice: { kind: 'other' } }
}

/** Validates a draft before it is sent: an empty edit or "Other" is a mistake, not an answer. */
export function draftToAnswer(draft: Draft): { answer: DecisionAnswer } | { error: string } {
  const { choice } = draft
  if (choice.kind === 'select') return { answer: { kind: 'select', optionId: choice.optionId } }
  if (choice.kind === 'edit') {
    const text = draft.editText.trim()
    return text ? { answer: { kind: 'edit', optionId: choice.optionId, text } } : { error: 'Write your edited version, or pick the option as it is.' }
  }
  const text = draft.otherText.trim()
  return text ? { answer: { kind: 'other', text } } : { error: 'Describe your own answer, or pick one of the options.' }
}

/** Short description of an answer for the "assumed" list. */
export function describeAnswer(request: DecisionRequest, answer: DecisionAnswer): string {
  if (answer.kind === 'other') return answer.text
  const option = request.options.find((o) => o.id === answer.optionId)
  const title = option ? `${option.id}. ${option.title}` : answer.optionId
  return answer.kind === 'edit' ? `${title} (edited: ${answer.text})` : title
}
