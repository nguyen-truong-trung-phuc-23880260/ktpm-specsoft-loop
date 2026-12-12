import { shortCitation } from './paper'
import { CELL_KEYS, CELL_LABELS, isShownAsFact, type CellStatus } from './related-work'
import type { Card } from './schemas'

/** One row of the related-work matrix, as the renderer and the differ see it. */
export type RelatedWorkData = {
  id: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  doi?: string
  arxiv?: string
  credibilityLevel?: string
  warnings: string[]
  cells: Record<(typeof CELL_KEYS)[number], { text: string; quote: string; status: CellStatus }>
}

/** Everything the renderer needs. Later milestones add feasibility, etc. */
export type SpecData = {
  cards: Card[]
  links: { id: string; fromCardId: string; toCardId: string; relation: string }[]
  experiments: { id: string; order: number; name: string; purpose: string; design: unknown }[]
  /** Optional so older callers and tests that predate S3 keep working. */
  relatedWork?: RelatedWorkData[]
}

export type RenderedSection = { title: string; markdown: string }

const PENDING = '_Not yet generated._'

function cardList(cards: Card[]): string {
  if (!cards.length) return PENDING
  return cards
    .map((c) => `- **${c.title}** (${c.status}${c.stale ? ', stale' : ''})${c.body ? `: ${c.body}` : ''}`)
    .join('\n')
}

/**
 * The matrix as Markdown. Only cells whose quote was found in the paper are written as facts;
 * the others are listed as "not verified", never as a claim about the paper.
 */
function relatedWorkSection(rows: RelatedWorkData[] | undefined): string {
  if (!rows?.length) return PENDING
  return [...rows]
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    .map((r) => {
      const id = r.doi ? `doi:${r.doi}` : r.arxiv ? `arXiv:${r.arxiv}` : 'no identifier'
      const head = `- **${shortCitation({ authors: r.authors, year: r.year })}**, ${r.title}${r.venue ? ` (${r.venue})` : ''} [${id}]${r.credibilityLevel ? ` Credibility: ${r.credibilityLevel}.` : ''}${r.warnings.length ? ` Warnings: ${r.warnings.join('; ')}.` : ''}`
      const cells = CELL_KEYS.flatMap((k) => {
        const c = r.cells[k]
        if (c.status === 'NONE') return []
        return isShownAsFact(c.status)
          ? [`  - ${CELL_LABELS[k]}: ${c.text} (quote: "${c.quote}")`]
          : [`  - ${CELL_LABELS[k]}: not verified against the paper`]
      })
      return [head, ...cells].join('\n')
    })
    .join('\n')
}

/**
 * The 14 spec sections (planning/01-requirements.md, 03-data-model.md "Spec sections").
 * Skeleton: card-backed sections render now; the rest are placeholders filled in M3-M8.
 * Deterministic: the same data always renders the same Markdown (cards sorted by id).
 */
export function renderSections(data: SpecData): RenderedSection[] {
  const sorted = [...data.cards].sort((a, b) => a.id.localeCompare(b.id))
  const ofType = (...types: Card['type'][]) => sorted.filter((c) => types.includes(c.type))
  const experiments = [...data.experiments].sort((a, b) => a.order - b.order)

  return [
    { title: 'Problem statement', markdown: cardList(ofType('problem')) },
    { title: 'Research questions', markdown: cardList(ofType('research_question')) },
    { title: 'Related-work matrix', markdown: relatedWorkSection(data.relatedWork) },
    { title: 'Research gap', markdown: cardList(ofType('gap_candidate')) },
    { title: 'Proposed approach', markdown: cardList(ofType('contribution')) },
    { title: 'Expected contributions', markdown: cardList(ofType('contribution')) },
    { title: 'Claim-evidence matrix', markdown: cardList(ofType('claim', 'evidence')) },
    {
      title: 'Experimental protocol',
      markdown: experiments.length ? experiments.map((e) => `${e.order}. **${e.name}**: ${e.purpose}`).join('\n') : PENDING,
    },
    { title: 'Baselines and metrics', markdown: cardList(ofType('baseline', 'metric', 'dataset')) },
    { title: 'Ablation plan', markdown: PENDING },
    { title: 'Compute budget', markdown: PENDING },
    { title: 'Risks and limitations', markdown: cardList(ofType('risk', 'constraint', 'assumption')) },
    { title: 'Open issues', markdown: cardList(ofType('open_question')) },
    { title: 'Decision history', markdown: PENDING },
  ]
}

export function renderSpec(title: string, data: SpecData): string {
  const body = renderSections(data).map((s, i) => `## ${i + 1}. ${s.title}\n\n${s.markdown}`)
  return `# ${title}\n\n${body.join('\n\n')}\n`
}
