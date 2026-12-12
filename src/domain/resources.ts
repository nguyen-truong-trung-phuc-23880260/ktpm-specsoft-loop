import type { ConstraintCategory } from './card-data'
import type { CardDraft } from './decompose'
import type { Resources } from './schemas'

/**
 * The user's resources as `constraint` cards (planning/03-data-model.md): what is filled in becomes a
 * CONFIRMED card when the project is created, what stays empty becomes a MISSING one in S2.
 */

export type ResourceConstraint = { title: string; body: string; category: ConstraintCategory }

const PLATFORM_LABEL = { web: 'Web', ios: 'iOS', android: 'Android', desktop: 'Desktop', other: 'Other' } as const

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`

/** One card per resource the user filled in. */
export function resourceConstraints(r: Resources): ResourceConstraint[] {
  const out: ResourceConstraint[] = []
  if (r.teamSize !== undefined) out.push({ category: 'team', title: 'Team size', body: `${count(r.teamSize, 'person').replace('persons', 'people')} will build the app.` })
  if (r.hoursPerWeekEach !== undefined) out.push({ category: 'team', title: 'Time per person', body: `${count(r.hoursPerWeekEach, 'hour')} a week for each person.` })
  if (r.deadlineWeeks !== undefined) out.push({ category: 'deadline', title: 'Deadline', body: `${count(r.deadlineWeeks, 'week')} to build the first version.` })
  if (r.monthlyBudgetUsd !== undefined) out.push({ category: 'budget', title: 'Monthly running budget', body: `At most $${r.monthlyBudgetUsd} a month to run the finished app.` })
  if (r.platforms?.length) out.push({ category: 'platform', title: 'Platforms', body: `The app runs on: ${r.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')}.` })
  return out
}

const RESOURCE_FIELDS: { category: ConstraintCategory; title: string; fields: (keyof Resources)[] }[] = [
  { category: 'team', title: 'Team and time', fields: ['teamSize', 'hoursPerWeekEach'] },
  { category: 'deadline', title: 'Deadline', fields: ['deadlineWeeks'] },
  { category: 'budget', title: 'Monthly running budget', fields: ['monthlyBudgetUsd'] },
  { category: 'platform', title: 'Platforms', fields: ['platforms'] },
]

/**
 * MISSING constraint cards for the resources the user left empty, one per category, unless a card
 * already covers it. A user who filled in nothing gets the single core-type placeholder instead.
 */
export function missingResourceDrafts(
  resources: Resources | null,
  drafts: CardDraft[],
  existing: { title: string; type: string; data?: unknown }[],
): CardDraft[] {
  if (!resources || !resourceConstraints(resources).length) return []
  const filled = (field: keyof Resources) => {
    const value = resources[field]
    return Array.isArray(value) ? value.length > 0 : value !== undefined
  }
  return RESOURCE_FIELDS.filter(({ category, title, fields }) => {
    if (fields.every(filled)) return false
    if (drafts.some((d) => d.type === 'constraint' && d.constraintCategory === category)) return false
    // The two team fields share a category, so for them a card only counts if it is this very question.
    return !existing.some(
      (c) => c.type === 'constraint' && (category === 'team' ? c.title === title : (c.data as { category?: string } | undefined)?.category === category),
    )
  }).map(({ category, title }) => ({
    ref: `missing-resource-${category}`,
    type: 'constraint' as const,
    title,
    body: 'Not stated when the project was created.',
    status: 'MISSING' as const,
    constraintCategory: category,
  }))
}
