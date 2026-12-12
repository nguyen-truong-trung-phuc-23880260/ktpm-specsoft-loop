import type { CardStatus, CardType } from '@/domain/schemas'

/** Order and names of card groups on the board: the order of the spec sections. */
export const CARD_TYPE_ORDER: { type: CardType; label: string }[] = [
  { type: 'problem', label: 'Problem' },
  { type: 'goal', label: 'Goals' },
  { type: 'metric', label: 'Success metrics' },
  { type: 'target_user', label: 'Target users' },
  { type: 'differentiator', label: 'Differentiators' },
  { type: 'feature', label: 'Features' },
  { type: 'out_of_scope', label: 'Out of scope' },
  { type: 'requirement', label: 'Requirements' },
  { type: 'quality_requirement', label: 'Quality requirements' },
  { type: 'component', label: 'Components' },
  { type: 'tech_choice', label: 'Technology choices' },
  { type: 'entity', label: 'Data model' },
  { type: 'endpoint', label: 'Interfaces' },
  { type: 'screen', label: 'Screens' },
  { type: 'milestone', label: 'Milestones' },
  { type: 'task', label: 'Tasks' },
  { type: 'risk', label: 'Risks' },
  { type: 'assumption', label: 'Assumptions' },
  { type: 'constraint', label: 'Constraints' },
  { type: 'open_question', label: 'Open questions' },
]

/** Status colours from planning/07-ui.md: CONFIRMED green, PROPOSED gray, MISSING outline, AMBIGUOUS amber, UNSUPPORTED red, CONFLICT purple. */
export const STATUS_STYLE: Record<CardStatus, { label: string; badge: string; card: string; color: string; dashed: boolean }> = {
  CONFIRMED: { label: 'Confirmed', badge: 'bg-green-100 text-green-900', card: 'border-green-500', color: '#22c55e', dashed: false },
  PROPOSED: { label: 'Proposed', badge: 'bg-muted text-muted-foreground', card: 'border-border', color: '#9ca3af', dashed: false },
  MISSING: { label: 'Missing', badge: 'border border-dashed text-muted-foreground', card: 'border-dashed border-muted-foreground', color: '#6b7280', dashed: true },
  AMBIGUOUS: { label: 'Ambiguous', badge: 'bg-amber-100 text-amber-900', card: 'border-amber-500', color: '#f59e0b', dashed: false },
  UNSUPPORTED: { label: 'Unsupported', badge: 'bg-red-100 text-red-900', card: 'border-red-500', color: '#ef4444', dashed: false },
  CONFLICT: { label: 'Conflict', badge: 'bg-purple-100 text-purple-900', card: 'border-purple-500', color: '#a855f7', dashed: false },
}
