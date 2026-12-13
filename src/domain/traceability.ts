import { featurePriority, requirementData } from './requirement-checks'
import type { Priority } from './card-data'
import type { Card, CardType } from './schemas'

/** The traceability chain feature → requirement → design → task (planning/03-data-model.md). */

export type TraceState = { cards: Card[]; links: { fromCardId: string; toCardId: string; relation: string }[] }

export type TraceRow = {
  /** Null for a must-have feature that has no requirement. */
  requirement: Card | null
  /** The features or goals it refines. */
  sources: Card[]
  design: Card[]
  tasks: Card[]
  /** The priority of the requirement, or of the must-have feature that has none. Quality requirements have none. */
  priority: Priority | null
  must: boolean
  /** Only refines features that are left for later: it needs no design or task. */
  later: boolean
}

const keyNumber = (c: Card) => Number(/(\d+)$/.exec(c.key)?.[1] ?? 0)
const TYPE_ORDER: CardType[] = ['feature', 'goal', 'requirement', 'quality_requirement', 'component', 'endpoint', 'screen', 'tech_choice', 'task']
const sorted = (cards: Card[]) => [...cards].sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || keyNumber(a) - keyNumber(b) || a.id.localeCompare(b.id))

/** One row per requirement, functional ones first, then the must-have features that have none. */
export function traceRows({ cards, links }: TraceState): TraceRow[] {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const targets = (from: string, relation: string) =>
    sorted(links.flatMap((l) => (l.relation === relation && l.fromCardId === from ? (byId.get(l.toCardId) ?? []) : [])))

  const rows: TraceRow[] = sorted(cards.filter((c) => c.type === 'requirement' || c.type === 'quality_requirement')).map((requirement) => {
    const sources = targets(requirement.id, 'refines')
    const features = sources.filter((s) => s.type === 'feature')
    const priority = requirementData(requirement)?.priority ?? null
    return {
      requirement,
      sources,
      design: targets(requirement.id, 'implemented_by'),
      tasks: targets(requirement.id, 'delivered_by'),
      priority,
      must: priority === 'must',
      later: features.length > 0 && features.every((f) => featurePriority(f) === 'not_now'),
    }
  })

  const covered = new Set(rows.flatMap((r) => r.sources.map((s) => s.id)))
  const bare = sorted(cards.filter((c) => c.type === 'feature' && featurePriority(c) === 'must' && !covered.has(c.id)))
  return [...rows, ...bare.map((f) => ({ requirement: null, sources: [f], design: [], tasks: [], priority: 'must' as const, must: true, later: false }))]
}
