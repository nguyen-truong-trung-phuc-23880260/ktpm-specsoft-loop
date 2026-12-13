import { CardData, type Priority, type Statement } from './card-data'
import { estimateSummary, type FeasibilityReport } from './plan'
import { applyProse, type ProseEdit } from './prose'
import { CELL_KEYS, CELL_LABELS, isShownAsFact, type CellKey, type CellStatus } from './research'
import type { Card, CardType, DecisionAnswer, DecisionRequest, EvidenceVerdict } from './schemas'
import { isStatementShown } from './scope'
import { traceRows } from './traceability'
import type { PageKind, SubjectKind } from './web-page'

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

/** One checked statement: of a card (`cardId`) or of a cell of the comparison table (`rowId`). */
export type SpecCheck = {
  id: string
  cardId: string | null
  rowId: string | null
  field: string | null
  statement: string
  quote: string
  quoteFound: boolean
  verdict: EvidenceVerdict
  url: string
  pageKind: PageKind
}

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
  checks?: SpecCheck[]
  /** Smoother wording from the editor, applied only when rendering. */
  prose?: ProseEdit[]
}

export type RenderOptions = {
  /** For the judges: leaves out who has accepted what, which would steer them. */
  neutral?: boolean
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

/** Statuses that say something about the content, not about who accepted it. */
const CONTENT_STATUS = new Set(['MISSING', 'AMBIGUOUS', 'UNSUPPORTED', 'CONFLICT'])

/** Text from models and web pages: one line, no raw HTML, no images that would load from elsewhere. */
export function inline(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/</g, '&lt;').replace(/!\[/g, '!\\[').trim()
}

type Context = { data: SpecData; options: RenderOptions; byId: Map<string, Card>; checks: Map<string, SpecCheck> }

function cardLine(ctx: Context, c: Card, note = ''): string {
  const status = ctx.options.neutral && !CONTENT_STATUS.has(c.status) ? '' : c.status
  const notes = [status, !ctx.options.neutral && c.stale ? 'stale' : '', note].filter(Boolean)
  return `- **${c.key} ${inline(c.title)}**${notes.length ? ` (${notes.join(', ')})` : ''}${c.body ? `: ${inline(c.body)}` : ''}`
}

/** A card with its details under it. Empty details are left out. */
function cardBlock(ctx: Context, c: Card, details: (string | false)[], note = ''): string {
  return [cardLine(ctx, c, note), ...details.filter(Boolean).map((d) => `  - ${d}`)].join('\n')
}

function cardList(ctx: Context, cards: Card[], details: (c: Card) => (string | false)[] = () => []): string {
  return cards.length ? cards.map((c) => cardBlock(ctx, c, details(c))).join('\n') : PENDING
}

const listed = (label: string, items: string[]) => items.length > 0 && `${label}: ${items.map(inline).join('; ')}`
const field = (label: string, value: string | undefined) => !!value?.trim() && `${label}: ${inline(value)}`

/** The keys on the other end of a card's links. */
function linked(ctx: Context, id: string, relation: string, direction: 'to' | 'from' = 'to'): string[] {
  return ctx.data.links
    .flatMap((l) => {
      if (l.relation !== relation || (direction === 'to' ? l.fromCardId : l.toCardId) !== id) return []
      return ctx.byId.get(direction === 'to' ? l.toCardId : l.fromCardId)?.key ?? []
    })
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

/** A statement about the outside world: with its quotes when they back it, marked otherwise. */
function statementText(ctx: Context, statement: Statement, unchecked: string): string {
  const own = statement.checkIds.flatMap((id) => ctx.checks.get(id) ?? [])
  if (!isStatementShown(statement, ctx.checks)) return `${inline(statement.text)} _(${own.length ? 'not verified' : unchecked})_`
  const quotes = own.filter((c) => c.quoteFound && (c.verdict === 'SUPPORTS' || c.verdict === 'PARTIAL'))
  return `${inline(statement.text)} ${quotes
    .map((c) => `(quote: "${inline(c.quote)}", source: ${c.url}${c.verdict === 'PARTIAL' ? ', backs it only in part' : ''}${c.pageKind === 'vendor_comparison' ? ', written by a competitor or to sell' : ''})`)
    .join(' ')}`
}

const PRIORITY_ORDER: Priority[] = ['must', 'should', 'could', 'not_now', 'undecided']
const priorityOf = (c: Card) => CardData.feature.safeParse(c.data).data?.priority ?? 'undecided'
const priorityName = (p: Priority) => p.replace('_', ' ')

function differentiatorBlock(ctx: Context, c: Card): string {
  const data = CardData.differentiator.safeParse(c.data).data
  if (!data) return cardLine(ctx, c)
  return cardBlock(ctx, c, [
    ...data.existsToday.map((s) => `What exists today: ${statementText(ctx, s, 'not verified')}`),
    ...data.unmetNeed.map((s) => `What stays unmet: ${statementText(ctx, s, 'not verified')}`),
    data.existsToday.length + data.unmetNeed.length === 0 && 'No claim about other products is made for this direction.',
    field('Why it matters', data.whyItMatters),
    field('For whom', data.forWhom),
    field('How to test it', data.testableBy),
  ])
}

/** The chosen differentiator, the features by priority, and what is left out on purpose. */
function scopeSection(ctx: Context): string {
  const { cards, links } = ctx.data
  // A feature with an out-of-scope card of its own is listed there.
  const excluded = new Set(ofTypes(cards, 'out_of_scope').map((c) => c.id))
  const leftOut = new Set(links.flatMap((l) => (l.relation === 'depends_on' && excluded.has(l.fromCardId) ? [l.toCardId] : [])))
  const features = ofTypes(cards, 'feature').filter((c) => !leftOut.has(c.id)).sort((a, b) => PRIORITY_ORDER.indexOf(priorityOf(a)) - PRIORITY_ORDER.indexOf(priorityOf(b)))
  const lines = [
    ...ofTypes(cards, 'differentiator').map((c) => differentiatorBlock(ctx, c)),
    ...features.map((c) => cardBlock(ctx, c, [field('Why this priority', CardData.feature.safeParse(c.data).data?.reason)], `priority: ${priorityName(priorityOf(c))}`)),
    ...ofTypes(cards, 'out_of_scope').map((c) => cardLine(ctx, c, 'out of scope')),
  ]
  return lines.length ? lines.join('\n') : PENDING
}

/** Requirements under the feature (or goal) they refine. */
function requirementsSection(ctx: Context): string {
  const requirements = ofTypes(ctx.data.cards, 'requirement')
  if (!requirements.length) return PENDING
  const sourceOf = new Map(ctx.data.links.flatMap((l) => (l.relation === 'refines' && ctx.byId.has(l.toCardId) ? [[l.fromCardId, l.toCardId] as const] : [])))
  const block = (c: Card) => {
    const data = CardData.requirement.safeParse(c.data).data
    return cardBlock(ctx, c, [
      !!data && `Priority: ${priorityName(data.priority)}`,
      ...(data?.acceptanceCriteria ?? []).map((a) => `Acceptance: given ${inline(a.given)}, when ${inline(a.when)}, then ${inline(a.then)}`),
      ...(data?.edgeCases ?? []).map((e) => `Edge case: ${inline(e)}`),
    ])
  }
  const sources = ofTypes(ctx.data.cards, 'feature', 'goal').filter((s) => requirements.some((r) => sourceOf.get(r.id) === s.id))
  if (!sources.length) return requirements.map(block).join('\n')
  const groups = sources.map((s) => {
    const priority = s.type === 'feature' && priorityOf(s) !== 'undecided' ? ` (${priorityName(priorityOf(s))})` : ''
    return `### ${s.key} ${inline(s.title)}${priority}\n\n${requirements.filter((r) => sourceOf.get(r.id) === s.id).map(block).join('\n')}`
  })
  const rest = requirements.filter((r) => !sources.some((s) => s.id === sourceOf.get(r.id)))
  if (rest.length) groups.push(`### Not tied to a feature\n\n${rest.map(block).join('\n')}`)
  return groups.join('\n\n')
}

function qualityDetails(c: Card): (string | false)[] {
  const data = CardData.quality_requirement.safeParse(c.data).data
  return data ? [`Kind: ${data.category}`, field('Target', data.target), field('How it is checked', data.howVerified)] : []
}

/** The typed details of a design card. */
function designDetails(ctx: Context): (c: Card) => (string | false)[] {
  const uses = (c: Card) => listed('Uses', linked(ctx, c.id, 'uses'))
  const implemented = (c: Card) => listed('Implements', linked(ctx, c.id, 'implemented_by', 'from'))
  return (c) => {
    if (c.type === 'component') {
      const data = CardData.component.safeParse(c.data).data
      return [!!data && `Kind: ${data.kind.replace('_', ' ')}`, !!data && listed('Responsibilities', data.responsibilities), uses(c), implemented(c)]
    }
    if (c.type === 'tech_choice') {
      const data = CardData.tech_choice.safeParse(c.data).data
      return [
        ...(data?.reasons ?? []).map((r) => `Reason: ${statementText(ctx, r, 'general knowledge, not checked')}`),
        !!data && listed('Not taken', data.alternatives.map((a) => (a.whyNot ? `${a.name} (${a.whyNot})` : a.name))),
        implemented(c),
      ]
    }
    if (c.type === 'entity') {
      const data = CardData.entity.safeParse(c.data).data
      return [
        !!data && listed('Fields', data.fields.map((f) => `${f.name} (${f.type}${f.required ? ', required' : ''})${f.notes ? `: ${f.notes}` : ''}`)),
        !!data && `Personal data: ${data.personalData ? 'yes' : 'no'}`,
        field('Kept for', data?.retention),
        listed('Used by', linked(ctx, c.id, 'uses', 'from')),
      ]
    }
    if (c.type === 'endpoint') {
      const data = CardData.endpoint.safeParse(c.data).data
      return [
        !!data && `Interface (${data.kind}): ${inline(`${data.method} ${data.path}`)}`,
        field('Who may call it', data?.auth),
        field('Request', data?.request),
        field('Response', data?.response),
        !!data && listed('Errors', data.errors),
        uses(c),
        implemented(c),
      ]
    }
    const data = CardData.screen.safeParse(c.data).data
    return [field('Purpose', data?.purpose), !!data && listed('Elements', data.elements), !!data && listed('States', data.states), uses(c), implemented(c)]
  }
}

function summarySection(rephrasing: SpecData['rephrasing']): string {
  if (!rephrasing) return PENDING
  const parts = [inline(rephrasing.plainLanguage)]
  if (!rephrasing.confirmed) parts.push('_This reading has not been confirmed._')
  if (rephrasing.glossary.length) parts.push(`Glossary:\n${rephrasing.glossary.map((g) => `- **${inline(g.term)}**: ${inline(g.definition)}`).join('\n')}`)
  return parts.join('\n\n')
}

/** Milestones in order, each with its tasks and their hours. */
function planLines(ctx: Context): string[] {
  const { data } = ctx
  const byId = new Map(data.cards.map((c) => [c.id, c]))
  const milestoneOf = new Map(data.links.flatMap((l) => (l.relation === 'part_of' && byId.has(l.toCardId) ? [[l.fromCardId, l.toCardId] as const] : [])))
  const taskLine = (t: Card) => {
    const task = CardData.task.safeParse(t.data).data
    const note = task ? `${task.hours.low} / ${task.hours.likely} / ${task.hours.high} h` : ''
    const needs = linked(ctx, t.id, 'depends_on')
    return [cardLine(ctx, t, note), task?.doneWhen ? ` Done when: ${inline(task.doneWhen)}` : '', needs.length ? ` After: ${needs.join(', ')}.` : ''].join('')
  }
  const order = (c: Card) => CardData.milestone.safeParse(c.data).data?.order ?? Number.MAX_SAFE_INTEGER
  const milestones = ofTypes(data.cards, 'milestone').sort((a, b) => order(a) - order(b))
  const tasks = ofTypes(data.cards, 'task')
  const lines = milestones.flatMap((m) => [cardLine(ctx, m), ...tasks.filter((t) => milestoneOf.get(t.id) === m.id).map((t) => `  ${taskLine(t)}`)])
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

function planSection(ctx: Context): string {
  const parts = [planLines(ctx).join('\n'), ctx.data.feasibility ? estimateLines(ctx.data.feasibility) : '']
  return parts.filter(Boolean).join('\n\n') || PENDING
}

/** A table cell may not end the cell or the row it is in. */
const cell = (text: string) => inline(text).replace(/\|/g, '\\|')

/** Requirement × design × task. A hole in a must-have is written in bold. */
function traceabilitySection(ctx: Context): string {
  const rows = traceRows(ctx.data)
  if (!rows.length) return PENDING
  const keys = (cards: Card[], needed: boolean, later: boolean) => {
    if (cards.length) return cards.map((c) => c.key).join(', ')
    if (later) return 'later'
    return needed ? '**none**' : 'none'
  }
  const lines = rows.map((r) => {
    const from = r.sources.map((s) => s.key).join(', ') || 'whole app'
    const name = r.requirement ? cell(`${r.requirement.key} ${r.requirement.title}`) : '**none**'
    // A quality requirement needs a part that covers it, but no task of its own.
    const quality = r.requirement?.type === 'quality_requirement'
    const priority = quality ? 'quality' : (r.priority?.replace('_', ' ') ?? 'undecided')
    return `| ${from} | ${name} | ${priority} | ${keys(r.design, r.must || quality, r.later)} | ${keys(r.tasks, r.must, r.later)} |`
  })
  return ['| From | Requirement | Priority | Design | Tasks |', '| --- | --- | --- | --- | --- |', ...lines].join('\n')
}

function risksSection(ctx: Context): string {
  const cards = ofTypes(ctx.data.cards, 'risk', 'assumption', 'constraint', 'open_question')
  const issues = (ctx.data.issues ?? []).filter((i) => i.status === 'open').sort((a, b) => a.description.localeCompare(b.description))
  const parts = []
  if (cards.length) parts.push(cardList(ctx, cards))
  if (issues.length) parts.push(`Open issues:\n${issues.map((i) => `- ${inline(i.description)}`).join('\n')}`)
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
      line: `- ${d.stage.toUpperCase()}: ${inline(d.request.question)} → ${inline(answerText(d.request, d.answer))} (${d.decidedBy})`,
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
export function renderSections(input: SpecData, options: RenderOptions = {}): RenderedSection[] {
  const data = { ...input, cards: applyProse(input.cards, input.prose) }
  const ctx: Context = { data, options, byId: new Map(data.cards.map((c) => [c.id, c])), checks: new Map((data.checks ?? []).map((c) => [c.id, c])) }
  const list = (details: (c: Card) => (string | false)[], ...types: CardType[]) => cardList(ctx, ofTypes(data.cards, ...types), details)
  const plain = () => []
  const design = designDetails(ctx)
  const measured = (c: Card) => [c.type === 'goal' && listed('Measured by', linked(ctx, c.id, 'measured_by'))]
  // Once a direction is chosen, a table that stayed empty means no research was done.
  const noResearch = !data.research?.length && data.cards.some((c) => c.type === 'differentiator')

  return [
    { title: 'Summary', markdown: summarySection(data.rephrasing) },
    { title: 'Problem, goals and success metrics', markdown: list(measured, 'problem', 'goal', 'metric') },
    { title: 'Target users', markdown: list(plain, 'target_user') },
    { title: 'Market and technology research', markdown: noResearch ? 'No market research was done for this specification.' : researchSection(data.research) },
    { title: 'Positioning and scope', markdown: scopeSection(ctx) },
    { title: 'Functional requirements', markdown: requirementsSection(ctx) },
    { title: 'Quality requirements', markdown: list(qualityDetails, 'quality_requirement') },
    { title: 'Architecture and technology choices', markdown: list(design, 'component', 'tech_choice') },
    { title: 'Data model', markdown: list(design, 'entity') },
    { title: 'API and other interfaces', markdown: list(design, 'endpoint') },
    { title: 'Screens and flows', markdown: list(design, 'screen') },
    { title: 'Build plan and estimate', markdown: planSection(ctx) },
    { title: 'Traceability matrix', markdown: traceabilitySection(ctx) },
    { title: 'Risks, assumptions and open issues', markdown: risksSection(ctx) },
    { title: 'Decision history', markdown: historySection(data.decisions, data.proposals) },
  ]
}

export function renderSpec(title: string, data: SpecData, options: RenderOptions = {}): string {
  const body = renderSections(data, options).map((s, i) => `## ${i + 1}. ${s.title}\n\n${s.markdown}`)
  return `# ${inline(title)}\n\n${body.join('\n\n')}\n`
}
