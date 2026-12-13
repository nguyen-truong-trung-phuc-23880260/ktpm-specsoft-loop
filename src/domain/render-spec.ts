import { CardData, type Priority } from './card-data'
import { estimateSummary, type FeasibilityReport } from './plan'
import { CELL_KEYS, CELL_LABELS, isShownAsFact, type CellKey, type CellStatus } from './research'
import type { Card, CardType, DecisionAnswer, DecisionRequest, LinkRelation } from './schemas'
import type { SubjectKind } from './web-page'

/** One row of the comparison table, as the renderer and the differ see it. */
export type ResearchData = {
  id: string
  name: string
  kind: SubjectKind
  url: string
  cells: Record<CellKey, { text: string; quote: string; status: CellStatus; url?: string; warnings: string[] }>
}

/** One decision the project has taken, as the history section shows it. */
export type DecisionData = {
  id: string
  stage: string
  request: DecisionRequest
  answer: DecisionAnswer
  decidedBy: string
  createdAt: string
}

/** A change proposal the user decided on. */
export type ProposalData = { id: string; origin: string; summary: string; status: 'accepted' | 'rejected'; decidedAt: string }

/** Everything the renderer needs. */
export type SpecData = {
  cards: Card[]
  links: { id: string; fromCardId: string; toCardId: string; relation: string }[]
  research?: ResearchData[]
  feasibility?: FeasibilityReport | null
  rephrasing?: { plainLanguage: string; confirmed: boolean; glossary: { term: string; definition: string }[] } | null
  issues?: { id: string; description: string; status: string }[]
  decisions?: DecisionData[]
  proposals?: ProposalData[]
}

export type RenderedSection = { title: string; markdown: string }

const PENDING = '_Not yet generated._'

const keyNumber = (c: Card) => Number(/(\d+)$/.exec(c.key)?.[1] ?? 0)

/** Cards of the given types, grouped in that order, then by key. */
function ofTypes(cards: Card[], ...types: CardType[]): Card[] {
  return cards
    .filter((c) => types.includes(c.type))
    .sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type) || keyNumber(a) - keyNumber(b) || a.id.localeCompare(b.id))
}

function cardLine(c: Card, note = ''): string {
  return `- **${c.key} ${c.title}** (${c.status}${c.stale ? ', stale' : ''}${note ? `, ${note}` : ''})${c.body ? `: ${c.body}` : ''}`
}

function cardList(cards: Card[]): string {
  return cards.length ? cards.map((c) => cardLine(c)).join('\n') : PENDING
}

const PRIORITY_ORDER: Priority[] = ['must', 'should', 'could', 'not_now', 'undecided']

/** The chosen differentiator, the features by priority, and what is left out on purpose. */
function scopeSection(cards: Card[], links: SpecData['links']): string {
  const priorityOf = (c: Card) => CardData.feature.safeParse(c.data).data?.priority ?? 'undecided'
  // A feature with an out-of-scope card of its own is listed there.
  const excluded = new Set(ofTypes(cards, 'out_of_scope').map((c) => c.id))
  const leftOut = new Set(links.flatMap((l) => (l.relation === 'depends_on' && excluded.has(l.fromCardId) ? [l.toCardId] : [])))
  const features = ofTypes(cards, 'feature').filter((c) => !leftOut.has(c.id)).sort((a, b) => PRIORITY_ORDER.indexOf(priorityOf(a)) - PRIORITY_ORDER.indexOf(priorityOf(b)))
  const lines = [
    ...ofTypes(cards, 'differentiator').map((c) => cardLine(c)),
    ...features.map((c) => cardLine(c, `priority: ${priorityOf(c).replace('_', ' ')}`)),
    ...ofTypes(cards, 'out_of_scope').map((c) => cardLine(c, 'out of scope')),
  ]
  return lines.length ? lines.join('\n') : PENDING
}

function summarySection(rephrasing: SpecData['rephrasing']): string {
  if (!rephrasing) return PENDING
  const parts = [rephrasing.plainLanguage]
  if (!rephrasing.confirmed) parts.push('_This reading has not been confirmed._')
  if (rephrasing.glossary.length) parts.push(`Glossary:\n${rephrasing.glossary.map((g) => `- **${g.term}**: ${g.definition}`).join('\n')}`)
  return parts.join('\n\n')
}

/** Milestones in order, each with its tasks and their hours. */
function planLines(data: SpecData): string[] {
  const byId = new Map(data.cards.map((c) => [c.id, c]))
  const milestoneOf = new Map(data.links.flatMap((l) => (l.relation === 'part_of' && byId.has(l.toCardId) ? [[l.fromCardId, l.toCardId] as const] : [])))
  const taskLine = (t: Card) => {
    const task = CardData.task.safeParse(t.data).data
    const note = task ? `, ${task.hours.low} / ${task.hours.likely} / ${task.hours.high} h` : ''
    return `${cardLine(t, note.slice(2))}${task?.doneWhen ? ` Done when: ${task.doneWhen}` : ''}`
  }
  const order = (c: Card) => CardData.milestone.safeParse(c.data).data?.order ?? Number.MAX_SAFE_INTEGER
  const milestones = ofTypes(data.cards, 'milestone').sort((a, b) => order(a) - order(b))
  const tasks = ofTypes(data.cards, 'task')
  const lines = milestones.flatMap((m) => [cardLine(m), ...tasks.filter((t) => milestoneOf.get(t.id) === m.id).map((t) => `  ${taskLine(t)}`)])
  return [...lines, ...tasks.filter((t) => !milestones.some((m) => m.id === milestoneOf.get(t.id))).map(taskLine)]
}

function estimateLines({ inputs, estimate, stale }: FeasibilityReport): string {
  const costs = inputs.costs.map(
    (c) => `  - ${inline(c.name)}: ${c.unitsPerMonth} × $${c.unitPriceUsd} (${c.source === 'research' ? `quoted: "${inline(c.quote ?? '')}", ${c.url}` : `assumed price per ${c.unit}`})`,
  )
  return [
    `Estimate${stale ? ' (out of date: the plan or a constraint changed since)' : ''}:`,
    `- ${estimateSummary(estimate, inputs.limits)}`,
    `- ${Math.round(estimate.effortHours)} expected hours, ${Math.round(estimate.cautiousHours)} with a safety margin. Task hours are estimates by the model.`,
    `- Assumptions: ${inputs.constants.confidenceZ} standard deviations of margin, ${Math.round((inputs.constants.unlistedWork - 1) * 100)}% added for unlisted work, ${Math.round(inputs.constants.focus * 100)}% of the hours spent on the tasks.`,
    ...(costs.length ? ['- Running costs a month:', ...costs] : []),
    ...(inputs.note ? [`- Your note: ${inline(inputs.note)}`] : []),
  ].join('\n')
}

function planSection(data: SpecData): string {
  const parts = [planLines(data).join('\n'), data.feasibility ? estimateLines(data.feasibility) : '']
  return parts.filter(Boolean).join('\n\n') || PENDING
}

const TRACE_RELATIONS: LinkRelation[] = ['refines', 'implemented_by', 'delivered_by']

function traceabilitySection(data: SpecData): string {
  const key = new Map(data.cards.map((c) => [c.id, c.key]))
  const lines = data.links
    .filter((l) => (TRACE_RELATIONS as string[]).includes(l.relation) && key.has(l.fromCardId) && key.has(l.toCardId))
    .map((l) => `- ${key.get(l.fromCardId)} ${l.relation.replace('_', ' ')} ${key.get(l.toCardId)}`)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  return lines.length ? lines.join('\n') : PENDING
}

function risksSection(data: SpecData): string {
  const cards = ofTypes(data.cards, 'risk', 'assumption', 'constraint', 'open_question')
  const issues = (data.issues ?? []).filter((i) => i.status === 'open').sort((a, b) => a.description.localeCompare(b.description))
  const parts = []
  if (cards.length) parts.push(cardList(cards))
  if (issues.length) parts.push(`Open issues:\n${issues.map((i) => `- ${i.description}`).join('\n')}`)
  return parts.length ? parts.join('\n\n') : PENDING
}

function answerText(request: DecisionRequest, answer: DecisionAnswer): string {
  if (answer.kind === 'other') return answer.text
  const title = request.options.find((o) => o.id === answer.optionId)?.title ?? answer.optionId
  return answer.kind === 'select' ? title : `${title} (edited: ${answer.text})`
}

/** Answered decisions and decided change proposals, oldest first. */
function historySection(decisions: DecisionData[] = [], proposals: ProposalData[] = []): string {
  const entries = [
    ...decisions.map((d) => ({
      at: d.createdAt,
      id: d.id,
      line: `- ${d.stage.toUpperCase()}: ${d.request.question} → ${answerText(d.request, d.answer)} (${d.decidedBy})`,
    })),
    ...proposals.map((p) => ({
      at: p.decidedAt,
      id: p.id,
      line: `- ${p.origin.toUpperCase()}: proposed change "${inline(p.summary)}" → ${p.status} (user)`,
    })),
  ]
  if (!entries.length) return PENDING
  return entries
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .map((e) => e.line)
    .join('\n')
}

/** Text from models and web pages: one line, no raw HTML, no images that would load from elsewhere. */
function inline(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/</g, '&lt;').replace(/!\[/g, '!\\[').trim()
}

function subjectLines(row: ResearchData): string[] {
  const cells = CELL_KEYS.flatMap((key) => {
    const c = row.cells[key]
    if (c.status === 'NONE') return []
    const label = CELL_LABELS[row.kind][key]
    if (!isShownAsFact(c.status)) return [`  - ${label}: not verified against its page`]
    const source = c.url ? `, source: ${c.url}` : ''
    const warnings = c.warnings.length ? ` Warnings: ${c.warnings.join('; ')}.` : ''
    return [`  - ${label}: ${inline(c.text)} (quote: "${inline(c.quote)}"${source})${warnings}`]
  })
  return [`- **${inline(row.name)}** (${row.url})`, ...cells]
}

/**
 * The comparison table as Markdown. Only cells whose quote was found on its page are written as
 * facts; the others are listed as "not verified", never as a claim about the subject.
 */
function researchSection(rows: ResearchData[] | undefined): string {
  if (!rows?.length) return PENDING
  const group = (kind: SubjectKind, title: string) => {
    const list = rows.filter((r) => r.kind === kind).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    return list.length ? `${title}:\n${list.flatMap(subjectLines).join('\n')}` : ''
  }
  return [group('product', 'Products'), group('technology', 'Technologies')].filter(Boolean).join('\n\n')
}

/**
 * The 15 spec sections (planning/03-data-model.md, "Spec sections"). Sections of stages that have not
 * run are placeholders. Deterministic: the same data always renders the same Markdown.
 */
export function renderSections(data: SpecData): RenderedSection[] {
  const list = (...types: CardType[]) => cardList(ofTypes(data.cards, ...types))

  return [
    { title: 'Summary', markdown: summarySection(data.rephrasing) },
    { title: 'Problem, goals and success metrics', markdown: list('problem', 'goal', 'metric') },
    { title: 'Target users', markdown: list('target_user') },
    { title: 'Market and technology research', markdown: researchSection(data.research) },
    { title: 'Positioning and scope', markdown: scopeSection(data.cards, data.links) },
    { title: 'Functional requirements', markdown: list('requirement') },
    { title: 'Quality requirements', markdown: list('quality_requirement') },
    { title: 'Architecture and technology choices', markdown: list('component', 'tech_choice') },
    { title: 'Data model', markdown: list('entity') },
    { title: 'API and other interfaces', markdown: list('endpoint') },
    { title: 'Screens and flows', markdown: list('screen') },
    { title: 'Build plan and estimate', markdown: planSection(data) },
    { title: 'Traceability matrix', markdown: traceabilitySection(data) },
    { title: 'Risks, assumptions and open issues', markdown: risksSection(data) },
    { title: 'Decision history', markdown: historySection(data.decisions, data.proposals) },
  ]
}

export function renderSpec(title: string, data: SpecData): string {
  const body = renderSections(data).map((s, i) => `## ${i + 1}. ${s.title}\n\n${s.markdown}`)
  return `# ${title}\n\n${body.join('\n\n')}\n`
}
