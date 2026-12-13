import { CardData } from './card-data'
import { featurePriority, qualityData, requirementData } from './requirement-checks'
import type { Card, CardType, IssueKind } from './schemas'

/**
 * S6 checks that need no model (planning/04-pipeline.md, S6 step 4). They run after the design is
 * written, and again whenever the user changes the spec.
 */

export const DESIGN_TYPES: readonly CardType[] = ['tech_choice', 'component', 'entity', 'endpoint', 'screen']

/** What a requirement may be implemented by, and what covers a quality requirement. */
const IMPLEMENTERS: readonly CardType[] = ['component', 'endpoint', 'screen', 'tech_choice']
const COVERS_QUALITY: readonly CardType[] = ['component', 'tech_choice']

export type DesignFindingCode =
  | 'no_design'
  | 'no_coverage'
  | 'dangling'
  | 'uses_nothing'
  | 'duplicate_endpoint'
  | 'unused_entity'
  | 'no_retention'
  | 'no_auth'
  | 'not_now_only'

export type DesignFinding = {
  code: DesignFindingCode
  kind: Extract<IssueKind, 'uncovered' | 'conflict'>
  cardId: string
  description: string
  impact: number
}

export type DesignState = {
  /** All cards of the version. */
  cards: Card[]
  links: { fromCardId: string; toCardId: string; relation: string }[]
}

export const hasDesign = (cards: Pick<Card, 'type'>[]) => cards.some((c) => DESIGN_TYPES.includes(c.type))

const NO_VALUE = /^\s*(?:none|no|n\/a|not (?:set|defined|decided)|unknown|-)?\s*\.?\s*$/i
const OPEN_ACCESS = /^\s*(?:$|-|none\b|no\b|public\b|anonymous\b|n\/a\b|unknown\b|open\b)/i

/** `GET /visits/:id` and `get /visits/{visitId}/` are the same interface. */
function signature(method: string, path: string): string {
  const flat = path.trim().toLowerCase().replace(/\{[^}]*\}|:[a-z0-9_]+/g, '*').replace(/\/+$/, '')
  return `${method.trim().toUpperCase()} ${flat}`
}

/** The requirements each feature that is left for later has; they need no design. */
export function postponedRequirements({ cards, links }: DesignState): Set<string> {
  const later = new Set(cards.filter((c) => c.type === 'feature' && featurePriority(c) === 'not_now').map((c) => c.id))
  return new Set(links.flatMap((l) => (l.relation === 'refines' && later.has(l.toCardId) ? [l.fromCardId] : [])))
}

export function checkDesign(state: DesignState): DesignFinding[] {
  const { cards, links } = state
  const byId = new Map(cards.map((c) => [c.id, c]))
  const findings: DesignFinding[] = []
  const add = (code: DesignFindingCode, card: Card, description: string, impact = 2) =>
    findings.push({ code, kind: code === 'no_design' || code === 'no_coverage' ? 'uncovered' : 'conflict', cardId: card.id, description, impact })
  const name = (c: Card) => `${c.key} "${c.title}"`

  const postponed = postponedRequirements(state)
  const inScope = cards.filter((c) => c.status !== 'MISSING' && !postponed.has(c.id))
  const implementers = (id: string) =>
    links.flatMap((l) => (l.relation === 'implemented_by' && l.fromCardId === id ? (byId.get(l.toCardId) ?? []) : []))

  for (const card of inScope) {
    if (card.type === 'requirement' && requirementData(card)?.priority === 'must') {
      if (!implementers(card.id).some((c) => IMPLEMENTERS.includes(c.type))) add('no_design', card, `Nothing in the design implements the must-have requirement ${name(card)}.`, 3)
    }
    if (card.type === 'quality_requirement' && qualityData(card)) {
      if (!implementers(card.id).some((c) => COVERS_QUALITY.includes(c.type))) add('no_coverage', card, `No component or technology choice covers the quality requirement ${name(card)}.`)
    }
  }

  // Links of the design that lead nowhere.
  for (const l of links) {
    if (l.relation !== 'implemented_by' && l.relation !== 'uses') continue
    const from = byId.get(l.fromCardId)
    const to = byId.get(l.toCardId)
    const present = from ?? to
    if (present && !(from && to)) add('dangling', present, `${name(present)} is linked to a card that does not exist.`)
  }

  const uses = links.filter((l) => l.relation === 'uses')
  const usedBy = (id: string) => uses.flatMap((l) => (l.toCardId === id ? (byId.get(l.fromCardId) ?? []) : []))
  const seen = new Map<string, Card>()
  for (const card of cards) {
    if (card.type === 'endpoint' || card.type === 'screen') {
      if (!uses.some((l) => l.fromCardId === card.id && byId.has(l.toCardId))) add('uses_nothing', card, `${name(card)} uses nothing that exists in the design.`)
    }
    const endpoint = card.type === 'endpoint' ? CardData.endpoint.safeParse(card.data).data : undefined
    if (endpoint && endpoint.path.trim()) {
      const key = signature(endpoint.method, endpoint.path)
      const first = seen.get(key)
      if (first) add('duplicate_endpoint', card, `${name(card)} has the same method and path as ${name(first)}.`)
      else seen.set(key, card)
    }
    const entity = card.type === 'entity' ? CardData.entity.safeParse(card.data).data : undefined
    if (entity) {
      const users = usedBy(card.id)
      if (!users.length) add('unused_entity', card, `Nothing uses the data ${name(card)}.`)
      if (entity.personalData && NO_VALUE.test(entity.retention)) add('no_retention', card, `${name(card)} holds personal data, but nothing says how long it is kept.`, 3)
      if (entity.personalData) {
        for (const user of users) {
          const data = user.type === 'endpoint' ? CardData.endpoint.safeParse(user.data).data : undefined
          if (data && OPEN_ACCESS.test(data.auth)) add('no_auth', user, `${name(user)} uses the personal data of ${name(card)} without saying who may call it.`, 3)
        }
      }
    }
  }

  // Design that only serves what was left for later.
  for (const card of cards.filter((c) => DESIGN_TYPES.includes(c.type))) {
    const served = links.filter((l) => l.relation === 'implemented_by' && l.toCardId === card.id && byId.has(l.fromCardId))
    if (served.length && served.every((l) => postponed.has(l.fromCardId))) add('not_now_only', card, `${name(card)} only serves features that were left for later.`)
  }

  return findings
}

/** The cards whose open design issues a new check replaces. */
export function designIssueScope(cards: Pick<Card, 'id' | 'type'>[]): { uncovered: string[]; conflict: string[] } {
  const of = (types: readonly CardType[]) => cards.filter((c) => types.includes(c.type)).map((c) => c.id)
  return { uncovered: of(['requirement', 'quality_requirement', ...DESIGN_TYPES]), conflict: of(DESIGN_TYPES) }
}
