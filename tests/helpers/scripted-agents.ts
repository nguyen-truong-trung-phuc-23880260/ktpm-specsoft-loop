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
  plainLanguage: `Version ${n}: an app that reminds a small clinic's patients of their visits, so fewer appointments are missed.`,
  components: [
    { id: 'reminder', label: 'Reminder service', description: 'Sends each patient a message before their visit.' },
    { id: 'receptionist', label: 'Receptionist', description: 'Keeps the appointment list up to date.' },
  ],
  flow: [
    { from: 'receptionist', to: 'reminder', label: 'enters appointments in' },
    { from: 'reminder', to: 'nowhere', label: 'dangling edge the app must drop' },
  ],
  glossary: [{ term: 'missed appointment', definition: 'A visit the patient did not attend and did not cancel.' }],
  assumptions: ['Two developers will build it.'],
})

const draft = (ref: string, type: DecomposerOutput['cards'][number]['type'], title: string, body: string, status: 'PROPOSED' | 'MISSING' | 'AMBIGUOUS' = 'PROPOSED') => ({
  ref,
  type,
  title,
  body,
  status,
  confidence: 0.7,
})

/** A decomposition that leaves out `target_user` and `open_question`, so placeholders are needed. */
export const decomposition = (): DecomposerOutput => ({
  cards: [
    draft('problem', 'problem', 'Slots stay empty when patients do not come', 'A clinic loses time and income when a patient does not come.'),
    draft('goal', 'goal', 'Fewer missed appointments', 'Fewer appointments are missed without notice.', 'AMBIGUOUS'),
    draft('reminder', 'feature', 'Automatic reminder', 'The patient gets a reminder before the visit.'),
    draft('confirm', 'feature', 'Confirm or cancel with one tap', 'The patient answers the reminder with one tap.'),
    draft('metric', 'metric', 'Share of missed appointments', 'The share of appointments that are missed, per month.', 'AMBIGUOUS'),
    { ...draft('team', 'constraint', 'Two developers', 'Two developers build the app.'), constraintCategory: 'team' as const },
  ],
  links: [
    { from: 'goal', to: 'metric', relation: 'measured_by' },
    { from: 'confirm', to: 'goal', relation: 'addresses' },
  ],
})

const options = (about: string) => [
  { title: `${about}: no-show`, explanation: 'Counts a patient who neither came nor cancelled.', example: 'The slot at 10:00 stays empty without a call.', resolution: `${about}, defined as a visit the patient neither attended nor cancelled.`, recommended: true },
  { title: `${about}: any empty slot`, explanation: 'Counts every visit that did not happen.', example: 'A cancellation a week ahead counts too.', resolution: `${about}, defined as any visit that did not happen.`, recommended: false },
  { title: `${about}: late cancellation`, explanation: 'Also counts a cancellation made too late to refill.', example: 'A call 10 minutes before the visit.', resolution: `${about}, defined as a visit cancelled too late to offer the slot again.`, recommended: false },
]

/** The questions the running example expects, plus cases the app must filter out. */
export function ambiguityFor(cards: PromptCard[]): AmbiguityOutput {
  // Like a real checker, it asks about cards the user has not decided yet.
  const id = (type: string) => cards.find((c) => c.type === type && c.status !== 'CONFIRMED')?.id ?? 'unknown'
  return {
    issues: [
      {
        kind: 'ambiguous',
        cardId: id('metric'),
        affectedCardIds: [id('goal'), id('feature')],
        question: 'What counts as a missed appointment?',
        whyItMatters: 'The goal, the metric and the reminders all depend on it.',
        uncertainty: 0.9,
        options: options('Missed appointment'),
      },
      {
        // Low impact and a clear reading: assumed, not asked.
        kind: 'missing',
        cardId: id('constraint'),
        affectedCardIds: [],
        question: 'Is there a hard deadline?',
        whyItMatters: 'It limits how many features fit.',
        uncertainty: 0.2,
        options: options('Deadline').slice(0, 2),
      },
      {
        // A second question about the metric card: merged into the stronger one.
        kind: 'ambiguous',
        cardId: id('metric'),
        affectedCardIds: [],
        question: 'Over which period?',
        whyItMatters: 'Scope of the metric.',
        uncertainty: 0.4,
        options: options('Period').slice(0, 2),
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
