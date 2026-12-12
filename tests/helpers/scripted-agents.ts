import type { AmbiguityOutput, DecomposerOutput } from '@/domain/decompose'
import type { Rephrasing } from '@/domain/rephrase'

/** Pulls the system and user text out of the prompt a scripted model receives. */
export function promptText(promptJson: string): { system: string; user: string } {
  const messages = JSON.parse(promptJson) as { role: string; content: string | { type: string; text?: string }[] }[]
  const text = (c: (typeof messages)[number]['content']) => (typeof c === 'string' ? c : c.map((p) => p.text ?? '').join(''))
  return {
    system: messages.filter((m) => m.role === 'system').map((m) => text(m.content)).join('\n'),
    user: messages.filter((m) => m.role === 'user').map((m) => text(m.content)).join('\n'),
  }
}

export type PromptCard = { id: string; type: string; title: string; body: string; status: string }

/** The cards the ambiguity checker was shown (its prompt ends with the cards as JSON). */
export function cardsInPrompt(user: string): PromptCard[] {
  return JSON.parse(user.slice(user.indexOf('Cards:\n') + 'Cards:\n'.length))
}

export const rephrasing = (n: number): Rephrasing => ({
  plainLanguage: `Version ${n}: a method that rewrites prompts over several rounds to cut hallucination.`,
  components: [
    { id: 'optimizer', label: 'Prompt optimizer', description: 'Rewrites the prompt each round.' },
    { id: 'verifier', label: 'Claim verifier', description: 'Checks each extracted claim against the paper.' },
  ],
  flow: [
    { from: 'verifier', to: 'optimizer', label: 'feeds errors to' },
    { from: 'optimizer', to: 'nowhere', label: 'dangling edge the app must drop' },
  ],
  glossary: [{ term: 'hallucination', definition: 'A claim the source paper does not support.' }],
  assumptions: ['One RTX 3090 is available.'],
})

const draft = (ref: string, type: DecomposerOutput['cards'][number]['type'], title: string, body: string, status: 'PROPOSED' | 'MISSING' | 'AMBIGUOUS' = 'PROPOSED') => ({
  ref,
  type,
  title,
  body,
  status,
  confidence: 0.7,
})

/** A decomposition that leaves out `evidence`, `open_question` and `constraint`, so placeholders are needed. */
export const decomposition = (): DecomposerOutput => ({
  cards: [
    draft('problem', 'problem', 'LLMs invent facts when extracting from papers', 'Extraction output often contains claims the paper does not make.'),
    draft('rq', 'research_question', 'Does evidence feedback reduce hallucination?', 'Does feeding verified errors back into prompt optimisation reduce hallucination?', 'AMBIGUOUS'),
    draft('gap', 'gap_candidate', 'Optimisers ignore claim-level errors', 'Existing optimisers score whole outputs.'),
    draft('contribution', 'contribution', 'Claim-level verifier feedback', 'A verifier whose errors drive the next prompt.'),
    draft('claim', 'claim', 'The method reduces hallucination', 'The method reduces hallucination on paper extraction.', 'AMBIGUOUS'),
    draft('gpu', 'constraint', 'One RTX 3090', 'All local runs fit 24 GB.'),
  ],
  links: [
    { from: 'rq', to: 'problem', relation: 'motivated_by' },
    { from: 'claim', to: 'contribution', relation: 'depends_on' },
  ],
})

const options = (about: string) => [
  { title: `${about}: unsupported claims`, explanation: 'Counts a claim the paper does not support.', example: 'Says the paper used GPT-4 when it did not.', resolution: `${about}, defined as a claim the paper does not support.`, recommended: true },
  { title: `${about}: wrong facts`, explanation: 'Counts a claim that is false in the world.', example: 'A wrong dataset size.', resolution: `${about}, defined as a factually wrong statement.`, recommended: false },
  { title: `${about}: invented citations`, explanation: 'Counts references that do not exist.', example: 'A paper that was never written.', resolution: `${about}, defined as a citation that does not exist.`, recommended: false },
]

/** The questions the brief expects, plus cases the app must filter out. */
export function ambiguityFor(cards: PromptCard[]): AmbiguityOutput {
  const id = (type: string) => cards.find((c) => c.type === type)?.id ?? 'unknown'
  return {
    issues: [
      {
        kind: 'ambiguous',
        cardId: id('claim'),
        affectedCardIds: [id('research_question'), id('contribution')],
        question: 'How is hallucination defined?',
        whyItMatters: 'The metric, the verifier and the claim all depend on it.',
        uncertainty: 0.9,
        options: options('Hallucination'),
      },
      {
        // Low impact and a clear reading: assumed, not asked.
        kind: 'missing',
        cardId: id('constraint'),
        affectedCardIds: [],
        question: 'Is there a hard deadline?',
        whyItMatters: 'It limits how many experiments fit.',
        uncertainty: 0.2,
        options: options('Deadline').slice(0, 2),
      },
      {
        // A second question about the claim card: merged into the stronger one.
        kind: 'ambiguous',
        cardId: id('claim'),
        affectedCardIds: [],
        question: 'On which papers?',
        whyItMatters: 'Scope of the claim.',
        uncertainty: 0.4,
        options: options('Scope').slice(0, 2),
      },
      // Not askable: unknown card, and only one option.
      { kind: 'ambiguous', cardId: 'no-such-card', affectedCardIds: [], question: 'Ghost?', whyItMatters: '', uncertainty: 1, options: options('Ghost') },
      { kind: 'ambiguous', cardId: id('problem'), affectedCardIds: [], question: 'Only one option?', whyItMatters: '', uncertainty: 1, options: options('One').slice(0, 1) },
    ],
  }
}

export type Scenario = {
  /** The rephrasing for round `n` (1-based). */
  rephrase?: (n: number) => Rephrasing
  decompose?: () => DecomposerOutput
  ambiguity?: (cards: PromptCard[]) => AmbiguityOutput
  /** What the simulated user answers; receives the text it was shown. */
  simulate?: (user: string) => unknown
}

/** Prompts each agent saw, in call order. */
export type Calls = { rephraser: string[]; decomposer: string[]; ambiguity: string[]; simulated: string[] }

/** A scripted model that plays every agent of S1 and S2, recognising them by their system prompt. */
export function scriptedAgents(scenario: Scenario = {}) {
  const calls: Calls = { rephraser: [], decomposer: [], ambiguity: [], simulated: [] }
  const respond = (promptJson: string): unknown => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the REPHRASER')) {
      calls.rephraser.push(user)
      const n = Number(/rephrasing number (\d+)/.exec(user)?.[1] ?? 1)
      return (scenario.rephrase ?? rephrasing)(n)
    }
    if (system.includes('You are the DECOMPOSER')) {
      calls.decomposer.push(user)
      return (scenario.decompose ?? decomposition)()
    }
    if (system.includes('You are the AMBIGUITY CHECKER')) {
      calls.ambiguity.push(user)
      return (scenario.ambiguity ?? ambiguityFor)(cardsInPrompt(user))
    }
    if (system.includes('You play the user')) {
      calls.simulated.push(user)
      return scenario.simulate?.(user) ?? defaultSimulation(user)
    }
    throw new Error(`Unexpected prompt: ${system.slice(0, 80)}`)
  }
  return { respond, calls }
}

/** With no script the simulated user takes the first option of everything, like `auto` without the recommendation. */
function defaultSimulation(user: string): unknown {
  const shown = JSON.parse(user.slice(user.indexOf('\n{') + 1))
  if (Array.isArray(shown.items)) {
    return { answers: shown.items.map((i: { decisionId: string; options: { id: string }[] }) => ({ decisionId: i.decisionId, answer: { kind: 'select', optionId: i.options[0].id } })) }
  }
  return { kind: 'select', optionId: shown.options[0].id }
}
