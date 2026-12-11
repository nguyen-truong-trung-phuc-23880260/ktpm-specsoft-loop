import type { Card } from './schemas'

/** Everything the renderer needs. Later milestones add sources, evidence, feasibility, etc. */
export type SpecData = {
  cards: Card[]
  links: { id: string; fromCardId: string; toCardId: string; relation: string }[]
  experiments: { id: string; order: number; name: string; purpose: string; design: unknown }[]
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
    { title: 'Related-work matrix', markdown: PENDING },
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
