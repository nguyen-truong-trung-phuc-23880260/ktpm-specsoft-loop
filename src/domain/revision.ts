import { z } from 'zod'
import { CardData } from './card-data'
import { checkPatch, updatedCardData, type PatchOp, type PatchState, type SpecPatch } from './patch'
import { clusterFindings, JUDGE_NAMES, JUDGES, withoutSettled, type Cluster, type JudgeFinding, type JudgeResult, type Severity } from './judges'
import { story } from './requirement-checks'
import { CardType, LinkRelation, type Card, type DecisionAnswer, type DecisionRequest, type JudgeId } from './schemas'

/** S10, the revision loop (planning/04-pipeline.md): what to ask, what to change, what to check again. */

/** Points asked one by one in a round; the rest wait for the next one. */
export const MAX_QUESTIONS = 8
/** Rounds of one run of step 10. */
export const MAX_ROUNDS = 3

export type RevisionPoint = { id: string; cluster: Cluster }

const LEVEL: Record<Severity, number> = { SUGGESTION: 0, MINOR: 1, MAJOR: 2 }
const WORDS: Record<Severity, string> = { MAJOR: 'Major', MINOR: 'Minor', SUGGESTION: 'Suggestion' }

/**
 * The points of a round the user has not decided on yet. A point gets its own question when it is
 * major or two judges raised it: agreed ones first. The single minor ones share one question, and
 * single suggestions are not asked about.
 */
export function revisionPoints(reports: JudgeResult[], settled: JudgeFinding[]) {
  const clusters = withoutSettled(clusterFindings(reports), settled)
  const agreed = (c: Cluster) => c.judges.length >= 2 && c.severity !== 'SUGGESTION'
  const own = clusters
    .filter((c) => agreed(c) || c.severity === 'MAJOR')
    .sort((a, b) => Number(agreed(b)) - Number(agreed(a)) || LEVEL[b.severity] - LEVEL[a.severity] || b.judges.length - a.judges.length)
  const point = (cluster: Cluster, i: number): RevisionPoint => ({ id: `p${i + 1}`, cluster })
  return {
    asked: own.slice(0, MAX_QUESTIONS).map(point),
    minor: clusters.filter((c) => !agreed(c) && c.severity === 'MINOR').map(point),
    later: own.length - Math.min(own.length, MAX_QUESTIONS),
  }
}

/** What the revision planner writes for each point: the question and the ways to deal with it. */
export const RevisionPlanOutput = z.object({
  questions: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      options: z.array(z.object({ title: z.string(), explanation: z.string(), example: z.string(), recommended: z.boolean() })),
    }),
  ),
})
export type RevisionPlanOutput = z.infer<typeof RevisionPlanOutput>

export const KEEP_TITLE = 'Leave it as it is'
const names = (judges: string[]) => judges.map((j) => JUDGE_NAMES[j as JudgeId] ?? j).join(' and ')

/** The judges' own words, so the question never rests only on the planner's summary of them. */
function said(cluster: Cluster, keyOf: (id: string) => string | undefined): string {
  const lines = cluster.findings.map((f) => `${WORDS[f.severity]}, ${names([f.judge])} judge: ${f.issue} ${f.reason}`.trim())
  const keys = cluster.targetCardIds.flatMap((id) => keyOf(id) ?? [])
  return [...lines, ...(keys.length ? [`Cards: ${keys.join(', ')}`] : [])].join('\n')
}

const letters = <T>(options: T[]) => options.map((o, i) => ({ ...o, id: String.fromCharCode(65 + i) }))

/** The question about one point. The last option always leaves the spec as it is. */
export function pointRequest(point: RevisionPoint, written: RevisionPlanOutput['questions'][number] | undefined, round: number, cards: Card[]): DecisionRequest {
  const key = new Map(cards.map((c) => [c.id, c.key]))
  const [first] = point.cluster.findings
  let options = (written?.options ?? []).filter((o) => o.title.trim() && o.title.trim() !== KEEP_TITLE).slice(0, 3)
  if (!options.length) {
    options = [{ title: 'Make the suggested change', explanation: first.suggestion || 'Change the specification so that this point no longer applies.', example: '', recommended: true }]
  }
  const recommended = Math.max(options.findIndex((o) => o.recommended), 0)
  return {
    decisionId: `s10-r${round}-${point.id}`,
    stage: 's10',
    question: written?.question.trim() || first.issue,
    context: said(point.cluster, (id) => key.get(id)),
    options: letters([
      ...options.map((o, i) => ({ ...o, recommended: i === recommended })),
      { title: KEEP_TITLE, explanation: 'The specification stays unchanged on this point.', example: '', recommended: false },
    ]),
    allowEdit: true,
    allowOther: true,
  }
}

/** One question for all the single minor points. */
export function minorRequest(points: RevisionPoint[], round: number, cards: Card[]): DecisionRequest {
  const key = new Map(cards.map((c) => [c.id, c.key]))
  const lines = points.map((p) => {
    const [f] = p.cluster.findings
    const keys = p.cluster.targetCardIds.flatMap((id) => key.get(id) ?? [])
    return `- ${f.issue}${keys.length ? ` (${keys.join(', ')})` : ''}`
  })
  return {
    decisionId: `s10-r${round}-minor`,
    stage: 's10',
    question: points.length === 1 ? 'Fix the smaller point?' : `Fix the ${points.length} smaller points?`,
    context: lines.join('\n'),
    options: letters([
      { title: 'Fix them', explanation: 'Each one is corrected with as small a change as possible.', example: '', recommended: true },
      { title: 'Leave them', explanation: 'The specification stays unchanged on these points.', example: '', recommended: false },
    ]),
    allowEdit: true,
    allowOther: true,
  }
}

/** One change the user asked for by answering. */
export type ChangeRequest = {
  decisionId: string
  /** What the change is about, for the proposal and the history. */
  title: string
  findings: { issue: string; reason: string; suggestion: string }[]
  instruction: string
  targetCardIds: string[]
}

/** What an answer asks for; null when the user keeps the spec as it is. */
export function changeRequest(request: DecisionRequest, answer: DecisionAnswer, points: RevisionPoint[]): ChangeRequest | null {
  const keep = request.options.at(-1)!.id
  if (answer.kind === 'select' && answer.optionId === keep) return null
  const option = answer.kind === 'other' ? undefined : request.options.find((o) => o.id === answer.optionId)
  const instruction = answer.kind === 'select' ? `${option?.title}. ${option?.explanation}` : answer.text
  const findings = points.flatMap((p) => p.cluster.findings)
  return {
    decisionId: request.decisionId,
    title: request.question,
    findings: findings.map(({ issue, reason, suggestion }) => ({ issue, reason, suggestion })),
    instruction: instruction.trim(),
    targetCardIds: [...new Set(points.flatMap((p) => p.cluster.targetCardIds))],
  }
}

/* The patcher */

const Data = z.record(z.string(), z.unknown())
const Edge = z.object({ from: z.string(), to: z.string(), relation: LinkRelation })

/** What the patcher replies with. Flat lists, with cards named by key and links by their ends. */
export const PatcherOutput = z.object({
  summary: z.string(),
  add: z.array(z.object({ ref: z.string(), type: CardType, title: z.string(), body: z.string(), data: Data.optional() })),
  update: z.array(z.object({ card: z.string(), title: z.string().optional(), body: z.string().optional(), data: Data.optional() })),
  remove: z.array(z.string()),
  link: z.array(Edge),
  unlink: z.array(Edge),
})
export type PatcherOutput = z.infer<typeof PatcherOutput>

/** How many cards the patcher is shown in full. */
const MAX_SHOWN = 40
/** Shown when a point names no card. */
const GENERAL: CardType[] = ['problem', 'goal', 'metric', 'feature', 'constraint', 'out_of_scope', 'requirement', 'quality_requirement']

/** The cards a change may touch: those the point names and their neighbours in the links. */
export function changeableCards(state: PatchState, targetCardIds: string[]): Card[] {
  const targets = new Set(targetCardIds.filter((id) => state.cards.some((c) => c.id === id)))
  if (!targets.size) return state.cards.filter((c) => GENERAL.includes(c.type)).slice(0, MAX_SHOWN)
  const near = new Set(targets)
  for (const l of state.links) {
    if (targets.has(l.fromCardId)) near.add(l.toCardId)
    if (targets.has(l.toCardId)) near.add(l.fromCardId)
  }
  // The named cards first, so that the limit never drops one of them.
  return [...state.cards.filter((c) => targets.has(c.id)), ...state.cards.filter((c) => near.has(c.id) && !targets.has(c.id))].slice(0, MAX_SHOWN)
}

/** A body that only repeats a field of `data` follows that field. */
function mirroredBody(card: Card, data: Record<string, unknown>): string | undefined {
  if (card.type === 'requirement' && data.story) {
    const next = CardData.requirement.safeParse({ ...(card.data as object | undefined), ...data }).data
    return next && story(next.story)
  }
  const field = card.type === 'quality_requirement' ? 'target' : card.type === 'screen' ? 'purpose' : null
  if (!field || typeof data[field] !== 'string') return undefined
  return (card.data as Record<string, unknown> | undefined)?.[field] === card.body ? (data[field] as string) : undefined
}

/**
 * The patcher's reply as a patch, with the reasons it cannot be applied. `changeable` limits which
 * existing cards it may rewrite or remove: only the ones it was shown.
 */
export function toPatch(state: PatchState, output: PatcherOutput, changeable: Set<string>): { patch: SpecPatch; problems: string[] } {
  const byKey = new Map(state.cards.map((c) => [c.key.toUpperCase(), c]))
  const refs = new Set(output.add.map((a) => a.ref))
  const problems: string[] = []
  const ops: PatchOp[] = []

  for (const a of output.add) {
    const body = !a.body.trim() && a.type === 'requirement' && CardData.requirement.safeParse(a.data).success ? story(CardData.requirement.parse(a.data).story) : a.body
    ops.push({ op: 'add_card', ref: a.ref, type: a.type, title: a.title.trim() || a.ref, body, data: a.data })
  }

  const existing = (key: string): Card | undefined => {
    const card = byKey.get(key.trim().toUpperCase())
    if (!card) problems.push(`There is no card "${key}".`)
    else if (!changeable.has(card.id)) problems.push(`${card.key} was not among the cards to change; leave it as it is.`)
    else return card
    return undefined
  }
  for (const u of output.update) {
    const card = existing(u.card)
    if (!card) continue
    const title = u.title?.trim() || undefined
    const data = u.data && Object.keys(u.data).length ? u.data : undefined
    let body = u.body
    if (data && (body === undefined || body === card.body)) {
      try {
        updatedCardData(card, data) // only data that fits can give a body
        body = mirroredBody(card, data) ?? body
      } catch {
        // checkPatch reports what is wrong with the data
      }
    }
    if (title === undefined && body === undefined && data === undefined) continue
    ops.push({ op: 'update_card', cardId: card.id, title, body, data })
  }
  const removed = new Set<string>()
  for (const key of output.remove) {
    const card = existing(key)
    if (!card || removed.has(card.id)) continue
    removed.add(card.id)
    ops.push({ op: 'remove_card', cardId: card.id })
  }

  const end = (ref: string) => (refs.has(ref) ? ref : (byKey.get(ref.trim().toUpperCase())?.id ?? ref))
  const linked = new Map(state.links.map((l) => [`${l.fromCardId} ${l.relation} ${l.toCardId}`, l.id]))
  for (const edge of output.unlink) {
    // A link that is not there needs no removing.
    const id = linked.get(`${end(edge.from)} ${edge.relation} ${end(edge.to)}`)
    if (id && !ops.some((o) => o.op === 'remove_link' && o.linkId === id)) ops.push({ op: 'remove_link', linkId: id })
  }
  const added = new Set<string>()
  for (const edge of output.link) {
    const [from, to] = [end(edge.from), end(edge.to)]
    const signature = `${from} ${edge.relation} ${to}`
    if (linked.has(signature) || added.has(signature) || removed.has(from) || removed.has(to)) continue
    added.add(signature)
    ops.push({ op: 'add_link', from, to, relation: edge.relation })
  }

  if (ops.length > 20) problems.push(`That is ${ops.length} changes; make at most 20.`)
  const patch = { ops }
  if (ops.length && !problems.length) problems.push(...checkPatch(state, patch))
  return { patch, problems }
}

/** Leaves out what the system may not do: rewrite or remove a card the user confirmed. */
export function withoutConfirmed(patch: SpecPatch, cards: Card[]): { patch: SpecPatch; left: string[] } {
  const confirmed = new Map(cards.filter((c) => c.status === 'CONFIRMED').map((c) => [c.id, c.key]))
  const left: string[] = []
  const ops = patch.ops.filter((o) => {
    const key = o.op === 'update_card' || o.op === 'remove_card' ? confirmed.get(o.cardId) : undefined
    if (key) left.push(key)
    return !key
  })
  return { patch: { ops }, left }
}

/* Judging again */

/** Which judges look at which cards (planning/05-agents-tools-judges.md). Build readiness looks at all. */
const AREA: Record<Exclude<JudgeId, 'readiness'>, CardType[]> = {
  scope: ['problem', 'target_user', 'goal', 'metric', 'feature', 'differentiator', 'out_of_scope'],
  requirements: ['requirement', 'quality_requirement', 'feature'],
  design: ['requirement', 'quality_requirement', 'tech_choice', 'component', 'entity', 'endpoint', 'screen'],
  evidence: ['differentiator', 'tech_choice'],
}
/** Links whose change alters what a judge reads about both ends; plan links only matter to readiness. */
const SPEC_LINKS = new Set<string>(['addresses', 'serves', 'measured_by', 'refines', 'implemented_by', 'uses', 'conflicts_with'])

type Side = { cards: Card[]; links: { id: string; fromCardId: string; toCardId: string; relation: string }[] }

/** The types of the cards whose content changed between two states, and whether anything did. */
export function changedTypes(before: Side, after: Side): { types: Set<CardType>; changed: boolean } {
  const content = (c: Card) => JSON.stringify([c.type, c.title, c.body, c.data ?? null])
  const old = new Map(before.cards.map((c) => [c.id, c]))
  const now = new Map(after.cards.map((c) => [c.id, c]))
  const types = new Set<CardType>()
  let changed = false
  for (const [id, card] of [...old, ...now]) {
    const other = old.get(id) && now.get(id)
    if (other && content(old.get(id)!) === content(now.get(id)!)) continue
    types.add(card.type)
    changed = true
  }
  const edge = (l: Side['links'][number]) => `${l.fromCardId} ${l.relation} ${l.toCardId}`
  const edges = (side: Side) => new Map(side.links.map((l) => [edge(l), l]))
  const [a, b] = [edges(before), edges(after)]
  for (const [signature, link] of [...a, ...b]) {
    if (a.has(signature) && b.has(signature)) continue
    changed = true
    if (!SPEC_LINKS.has(link.relation)) continue
    for (const id of [link.fromCardId, link.toCardId]) {
      const card = now.get(id) ?? old.get(id)
      if (card) types.add(card.type)
    }
  }
  return { types, changed }
}

/** Only the judges whose area changed, plus Build Readiness. Nothing changed: nobody. */
export function judgesToRerun({ types, changed }: { types: Set<CardType>; changed: boolean }): JudgeId[] {
  if (!changed) return []
  return JUDGES.filter((judge) => judge === 'readiness' || AREA[judge].some((t) => types.has(t)))
}
