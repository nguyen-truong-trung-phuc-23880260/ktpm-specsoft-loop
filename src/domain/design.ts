import { z } from 'zod'
import { CardData } from './card-data'
import { checkDesign, type DesignFinding, type DesignState } from './design-checks'
import { MAX_OPTIONS } from './decompose'
import type { Card, DecisionAnswer, DecisionRequest } from './schemas'

/** S6, technical design (planning/04-pipeline.md, S6): what the advisor and the designer return. */

export const MAX_AREAS = 6

const ReasonDraft = z.object({
  text: z.string(),
  /** Ids of the research cells the reason rests on; empty for general knowledge. */
  cells: z.array(z.string()),
})

/** Output of the `tech-advisor` agent. */
export const TechAdviceOutput = z.object({
  areas: z.array(
    z.object({
      /** "App platform", "Backend", "Database", "Hosting" or the external service it is about. */
      area: z.string(),
      question: z.string(),
      uncertainty: z.number().min(0).max(1),
      /** The requirements the choice matters for. */
      affectedCardIds: z.array(z.string()),
      options: z.array(
        z.object({
          name: z.string(),
          explanation: z.string(),
          example: z.string(),
          recommended: z.boolean().default(false),
          /** Why someone who picks another option leaves this one. */
          whyNot: z.string(),
          reasons: z.array(ReasonDraft),
        }),
      ),
    }),
  ),
})
export type TechAdviceOutput = z.infer<typeof TechAdviceOutput>
export type TechArea = TechAdviceOutput['areas'][number]

/** Areas worth recording: named, not already decided, each with 1 to 4 lettered options and one recommended. */
export function tidyAreas(output: TechAdviceOutput, decided: string[]) {
  const taken = new Set(decided.map((a) => a.trim().toLowerCase()))
  return output.areas
    .flatMap((a) => {
      const key = a.area.trim().toLowerCase()
      const usable = a.options.filter((o) => o.name.trim()).slice(0, MAX_OPTIONS)
      if (!key || taken.has(key) || !usable.length) return []
      taken.add(key)
      const recommended = Math.max(0, usable.findIndex((o) => o.recommended))
      return [{ ...a, area: a.area.trim(), options: usable.map((o, i) => ({ ...o, name: o.name.trim(), id: String.fromCharCode(65 + i), recommended: i === recommended })) }]
    })
    .slice(0, MAX_AREAS)
}
export type TidyArea = ReturnType<typeof tidyAreas>[number]

export const techTitle = (area: string, chosen: string) => `${area}: ${chosen}`

export function techRequest(decisionId: string, area: TidyArea): DecisionRequest {
  return {
    decisionId,
    stage: 's6',
    question: area.question.trim() || `What should be used for ${area.area.toLowerCase()}?`,
    context: area.area,
    options: area.options.map(({ id, name, explanation, example, recommended }) => ({ id, title: name, explanation, example, recommended })),
    allowEdit: true,
    allowOther: true,
  }
}

const Item = { ref: z.string(), title: z.string(), body: z.string() }
const Traced = { implements: z.array(z.string()), uses: z.array(z.string()) }

/** Output of the `solution-designer` agent. `uses` names refs or ids of cards that are already there. */
export const DesignOutput = z.object({
  components: z.array(z.object({ ...Item, ...Traced, ...CardData.component.shape })),
  entities: z.array(z.object({ ...Item, ...CardData.entity.shape })),
  endpoints: z.array(z.object({ ...Item, ...Traced, ...CardData.endpoint.shape })),
  screens: z.array(z.object({ ...Item, ...Traced, ...CardData.screen.shape })),
  /** Requirements that a technology choice covers by itself. */
  techCoverage: z.array(z.object({ cardId: z.string(), implements: z.array(z.string()) })),
})
export type DesignOutput = z.infer<typeof DesignOutput>

type DesignType = 'component' | 'entity' | 'endpoint' | 'screen'
export type DesignDraft = { ref: string; type: DesignType; title: string; body: string; data: Record<string, unknown> }
export type DesignLink = { from: string; to: string; relation: 'implemented_by' | 'uses' }

/**
 * The designer's reply as card drafts and links. Cards may be named by id, ref or key; a name that
 * fits none of them is kept, so the checks report the link.
 */
export function draftDesign(output: DesignOutput, existing: Card[]): { drafts: DesignDraft[]; links: DesignLink[] } {
  const items = [
    ...output.components.map((c) => ({ type: 'component' as const, item: c })),
    ...output.entities.map((c) => ({ type: 'entity' as const, item: c })),
    ...output.endpoints.map((c) => ({ type: 'endpoint' as const, item: c })),
    ...output.screens.map((c) => ({ type: 'screen' as const, item: c })),
  ].filter(({ item }) => item.title.trim())

  const names = new Map(existing.flatMap((c) => [[c.id, c.id], [c.key.toLowerCase(), c.id]] as const))
  const refs = new Set<string>()
  const drafts: DesignDraft[] = []
  const wanted: { ref: string; implements: string[]; uses: string[] }[] = []
  for (const [i, { type, item }] of items.entries()) {
    let ref = item.ref.trim() || `${type}-${i + 1}`
    while (refs.has(ref) || names.has(ref)) ref = `${ref}-${i + 1}`
    refs.add(ref)
    if (!names.has(item.ref.trim())) names.set(item.ref.trim(), ref)
    const data = CardData[type].parse(item) as Record<string, unknown>
    drafts.push({ ref, type, title: item.title.trim(), body: item.body.trim(), data })
    wanted.push({ ref, implements: 'implements' in item ? item.implements : [], uses: 'uses' in item ? item.uses : [] })
  }

  const resolve = (name: string) => names.get(name.trim()) ?? names.get(name.trim().toLowerCase()) ?? name.trim()
  const links: DesignLink[] = []
  const seen = new Set<string>()
  const link = (from: string, to: string, relation: DesignLink['relation']) => {
    const signature = `${from} ${relation} ${to}`
    if (!from || !to || from === to || seen.has(signature)) return
    seen.add(signature)
    links.push({ from, to, relation })
  }
  for (const w of wanted) {
    for (const requirement of w.implements) link(resolve(requirement), w.ref, 'implemented_by')
    for (const used of w.uses) link(w.ref, resolve(used), 'uses')
  }
  for (const t of output.techCoverage) {
    for (const requirement of t.implements) link(resolve(requirement), resolve(t.cardId), 'implemented_by')
  }
  return { drafts, links }
}

/** What the spec would look like with the drafts, so they can be checked before they are saved. */
export function draftState(existing: DesignState, design: { drafts: DesignDraft[]; links: DesignLink[] }): DesignState {
  const cards: Card[] = design.drafts.map((d) => ({
    id: d.ref,
    key: d.ref,
    type: d.type,
    title: d.title,
    body: d.body,
    data: d.data,
    status: 'PROPOSED',
    stale: false,
    sourceIds: [],
  }))
  return {
    cards: [...existing.cards, ...cards],
    links: [...existing.links, ...design.links.map((l) => ({ fromCardId: l.from, toCardId: l.to, relation: l.relation }))],
  }
}

export const checkDraft = (existing: DesignState, design: { drafts: DesignDraft[]; links: DesignLink[] }) => checkDesign(draftState(existing, design))

/** What an option of a violation question does to the card. */
export type FixAction =
  | { type: 'keep' }
  | { type: 'remove' }
  | { type: 'lower' }
  | { type: 'set'; field: 'retention' | 'auth'; value: string }

type Fix = { title: string; explanation: string; action: FixAction; recommended?: boolean }

const KEEP: Fix = { title: 'Keep it as an open item', explanation: 'The design stays as it is, and the problem stays on the list until it is solved.', action: { type: 'keep' } }
const REMOVE: Fix = { title: 'Remove it from the design', explanation: 'Deletes this card and its links.', action: { type: 'remove' } }

function fixes(finding: DesignFinding, card: Card): Fix[] {
  const removable = card.status !== 'CONFIRMED'
  switch (finding.code) {
    case 'no_design':
      return [
        { ...KEEP, recommended: true },
        { title: 'Make it a should-have', explanation: 'The first version can be released without it.', action: { type: 'lower' } },
      ]
    case 'no_retention':
      return [
        { title: 'Delete it with the account', explanation: 'The data goes when the person it is about is removed.', action: { type: 'set', field: 'retention', value: 'Deleted when the account it belongs to is deleted.' }, recommended: true },
        { title: 'Delete it 12 months after last use', explanation: 'Old data is removed even if nobody asks.', action: { type: 'set', field: 'retention', value: 'Deleted 12 months after it was last used.' } },
        KEEP,
      ]
    case 'no_auth':
      return [
        { title: 'Require a signed-in user', explanation: 'Only signed-in users who may see the data can call it.', action: { type: 'set', field: 'auth', value: 'Signed-in user who is allowed to see this data.' }, recommended: true },
        KEEP,
      ]
    case 'unused_entity':
    case 'duplicate_endpoint':
    case 'not_now_only':
      return removable ? [{ ...REMOVE, recommended: true }, KEEP] : []
    default:
      return removable ? [{ ...KEEP, recommended: true }, REMOVE] : []
  }
}

export const violationId = (finding: Pick<DesignFinding, 'code' | 'cardId'>) => `s6:${finding.code}:${finding.cardId}`

/** The question about what the repair round could not fix; null when there is nothing to choose. */
export function violationQuestion(finding: DesignFinding, card: Card) {
  const options = fixes(finding, card)
  if (options.length < 2) return null
  const lettered = options.map((o, i) => ({ ...o, id: String.fromCharCode(65 + i) }))
  const request: DecisionRequest = {
    decisionId: violationId(finding),
    stage: 's6',
    question: finding.description,
    context: `${card.key}: ${card.title}`,
    options: lettered.map(({ id, title, explanation, recommended }) => ({ id, title, explanation, example: '', recommended: !!recommended })),
    allowEdit: true,
    allowOther: true,
  }
  return { request, actions: Object.fromEntries(lettered.map((o) => [o.id, o.action])) }
}

/** The action an answer stands for. An edited value replaces the offered one; free text only adds a note. */
export function fixFor(actions: Record<string, FixAction>, answer: DecisionAnswer): FixAction {
  if (answer.kind === 'other') return { type: 'keep' }
  const action = actions[answer.optionId] ?? { type: 'keep' }
  return answer.kind === 'edit' && action.type === 'set' ? { ...action, value: answer.text } : action
}
