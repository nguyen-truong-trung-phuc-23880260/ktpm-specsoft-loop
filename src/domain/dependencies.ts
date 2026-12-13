import type { CardType, LinkRelation } from './schemas'

/**
 * Staleness (planning/03-data-model.md, "Links, traceability and staleness"): when a card changes,
 * the cards that depend on it directly are marked stale. Refreshing them decides whether the
 * change spreads further.
 */

export type DependencyLink = { fromCardId: string; toCardId: string; relation: string }

/** Which end is stale when the other changes: 'from' = a change of `to` makes `from` stale. */
const STALE_END: Record<LinkRelation, 'from' | 'to' | null> = {
  addresses: 'from',
  serves: 'from',
  measured_by: 'to',
  refines: 'from',
  implemented_by: 'to',
  uses: 'from',
  delivered_by: 'to',
  depends_on: 'from',
  part_of: null,
  conflicts_with: null,
}

function dependentsOf(links: DependencyLink[], id: string): string[] {
  return links.flatMap((l) => {
    const end = STALE_END[l.relation as LinkRelation]
    if (end === 'from' && l.toCardId === id) return [l.fromCardId]
    if (end === 'to' && l.fromCardId === id) return [l.toCardId]
    return []
  })
}

/** The cards to mark stale (`direct`), and how many more may be affected further downstream. */
export function dependentsOfChange(links: DependencyLink[], changed: string[]): { direct: string[]; further: number } {
  const seen = new Set(changed)
  const direct: string[] = []
  for (const id of changed) {
    for (const d of dependentsOf(links, id)) {
      if (!seen.has(d)) {
        seen.add(d)
        direct.push(d)
      }
    }
  }
  let further = 0
  const queue = [...direct]
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    for (const d of dependentsOf(links, id)) {
      if (!seen.has(d)) {
        seen.add(d)
        queue.push(d)
        further++
      }
    }
  }
  return { direct, further }
}

/** Results that are not cards go stale with the cards they were made from. */
export const makesResearchStale = (types: CardType[]) => types.some((t) => t === 'problem' || t === 'target_user')
export const makesFeasibilityStale = (types: CardType[]) => types.some((t) => t === 'task' || t === 'constraint')
