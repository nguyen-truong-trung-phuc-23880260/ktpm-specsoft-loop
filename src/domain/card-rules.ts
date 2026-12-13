import { isDeepStrictEqual } from 'node:util'
import type { Actor, CardStatus } from './schemas'

/** Thrown when a rule from planning/03-data-model.md "Card status rules" is violated. */
export class CardRuleError extends Error {}

export type HistoryEntry = {
  at: string
  actor: Actor
  action: 'created' | 'edited' | 'status' | 'stale'
  changes: Record<string, { from: string | number | boolean | null; to: string | number | boolean | null }>
  /** The accepted change proposal this entry came from. */
  proposalId?: string
}

/** User-authored cards are CONFIRMED; system suggestions start PROPOSED. */
export function initialStatus(actor: Actor): CardStatus {
  return actor === 'user' ? 'CONFIRMED' : 'PROPOSED'
}

/** The system never sets CONFIRMED (only a user select/edit/other answer does). */
export function assertStatusChange(actor: Actor, from: CardStatus, to: CardStatus): void {
  if (actor === 'system' && to === 'CONFIRMED') {
    throw new CardRuleError('The system cannot set a card to CONFIRMED; only the user can.')
  }
  if (actor === 'system' && from === 'CONFIRMED' && to !== 'CONFIRMED') {
    // A failing verifier must open an issue and let the user decide, not rewrite the card.
    throw new CardRuleError('The system cannot change the status of a CONFIRMED card; open an issue instead.')
  }
}

/** Status after an edit: a user edit confirms the card; a system edit never touches a CONFIRMED card. */
export function statusAfterEdit(actor: Actor, current: CardStatus): CardStatus {
  if (actor === 'user') return 'CONFIRMED'
  if (current === 'CONFIRMED') {
    throw new CardRuleError('The system cannot edit a CONFIRMED card.')
  }
  return current
}

export function historyEntry(
  actor: Actor,
  action: HistoryEntry['action'],
  changes: HistoryEntry['changes'],
  proposalId?: string,
): HistoryEntry {
  return { at: new Date().toISOString(), actor, action, changes, ...(proposalId && { proposalId }) }
}

/** What an edit changes in a card's content, for its history. `data` must be parsed already. */
export function contentChanges(
  current: { title: string; body: string; data?: unknown },
  next: { title?: string; body?: string; data?: unknown },
): HistoryEntry['changes'] {
  const changes: HistoryEntry['changes'] = {}
  for (const field of ['title', 'body'] as const) {
    const value = next[field]
    if (value !== undefined && value !== current[field]) changes[field] = { from: current[field], to: value }
  }
  if (next.data !== undefined && !isDeepStrictEqual(next.data, current.data)) {
    changes.data = { from: current.data == null ? null : JSON.stringify(current.data), to: JSON.stringify(next.data) }
  }
  return changes
}
