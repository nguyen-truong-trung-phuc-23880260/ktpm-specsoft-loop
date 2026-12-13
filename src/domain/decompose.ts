import { z } from 'zod'
import { ConstraintCategory } from './card-data'
import { CardType, IssueKind, LinkRelation, type CardStatus } from './schemas'

/** Card types every decomposition must have (planning/04-pipeline.md, S2). */
export const CORE_CARD_TYPES = [
  'problem',
  'target_user',
  'goal',
  'metric',
  'feature',
  'constraint',
  'open_question',
] as const satisfies readonly CardType[]

/** The only types S2 may produce, so the model cannot jump ahead to requirements or design. */
export const S2_CARD_TYPES = [...CORE_CARD_TYPES, 'assumption', 'risk'] as const satisfies readonly CardType[]

/** The relations that make sense between S2 cards. */
export const S2_RELATIONS = ['addresses', 'serves', 'measured_by', 'depends_on', 'conflicts_with'] as const satisfies readonly LinkRelation[]

/** A status the decomposer may give: it can only propose, or say it could not fill a card. */
export const DraftStatus = z.enum(['PROPOSED', 'MISSING', 'AMBIGUOUS'])

/** Output of the `decomposer` agent. `ref` is a local name; real ids are assigned when the cards are saved. */
export const DecomposerOutput = z.object({
  cards: z.array(
    z.object({
      ref: z.string(),
      type: z.enum(S2_CARD_TYPES),
      title: z.string(),
      body: z.string(),
      status: DraftStatus,
      confidence: z.number().min(0).max(1).optional(),
      /** Only for `constraint` cards. */
      constraintCategory: ConstraintCategory.optional(),
    }),
  ),
  links: z.array(z.object({ from: z.string(), to: z.string(), relation: z.enum(S2_RELATIONS) })),
})
export type DecomposerOutput = z.infer<typeof DecomposerOutput>

export type CardDraft = DecomposerOutput['cards'][number]

/** The typed `data` to store with a draft; undefined when it has none. */
export function draftData(draft: CardDraft): { category: ConstraintCategory } | undefined {
  return draft.type === 'constraint' && draft.constraintCategory ? { category: draft.constraintCategory } : undefined
}

const PLACEHOLDER_TITLE: Record<(typeof CORE_CARD_TYPES)[number], string> = {
  problem: 'Problem not stated yet',
  target_user: 'No target user named yet',
  goal: 'No goal stated yet',
  metric: 'No success measure yet',
  feature: 'No feature identified yet',
  constraint: 'Resources and constraints not stated',
  open_question: 'No open questions recorded',
}

/**
 * Makes sure every core card type is present: a type that neither the decomposer nor an earlier card
 * (`alreadyThere`) covers becomes a MISSING placeholder, so the board shows the hole instead of
 * hiding it. Cards with an empty title are dropped.
 */
export function ensureCoreTypes(cards: CardDraft[], alreadyThere: Iterable<CardType> = []): CardDraft[] {
  const kept = cards.filter((c) => c.title.trim())
  const present = new Set<CardType>([...kept.map((c) => c.type), ...alreadyThere])
  const placeholders: CardDraft[] = CORE_CARD_TYPES.filter((t) => !present.has(t)).map((type) => ({
    ref: `missing-${type}`,
    type,
    title: PLACEHOLDER_TITLE[type],
    body: '',
    status: 'MISSING',
  }))
  return [...kept, ...placeholders]
}

/** Gives every draft a unique ref (a model may repeat or omit them) and drops links to unknown refs. */
export function normalizeDrafts(output: DecomposerOutput): DecomposerOutput {
  const seen = new Set<string>()
  const refMap = new Map<string, string>()
  const cards = output.cards.map((c, i) => {
    let ref = c.ref?.trim() || `card-${i + 1}`
    while (seen.has(ref)) ref = `${ref}-${i + 1}`
    seen.add(ref)
    if (!refMap.has(c.ref)) refMap.set(c.ref, ref)
    return { ...c, ref }
  })
  const links = output.links
    .map((l) => ({ ...l, from: refMap.get(l.from) ?? l.from, to: refMap.get(l.to) ?? l.to }))
    .filter((l) => seen.has(l.from) && seen.has(l.to) && l.from !== l.to)
  return { cards, links }
}

/** The kinds of issue the S2 checker may raise; other kinds come from later stages. */
export const CheckerIssueKind = IssueKind.extract(['ambiguous', 'missing', 'conflict'])
export type CheckerIssueKind = z.infer<typeof CheckerIssueKind>

/** Output of the `ambiguity-checker` agent. */
export const AmbiguityOutput = z.object({
  issues: z.array(
    z.object({
      kind: CheckerIssueKind,
      cardId: z.string(),
      /** Other cards that depend on the answer (the card itself is always counted). */
      affectedCardIds: z.array(z.string()),
      question: z.string(),
      whyItMatters: z.string(),
      /** How unsure the checker is what the user means, 0 (obvious) to 1 (could mean anything). */
      uncertainty: z.number().min(0).max(1),
      options: z.array(
        z.object({
          title: z.string(),
          explanation: z.string(),
          example: z.string(),
          /** The card's text rewritten so this reading is explicit; becomes the card body if chosen. */
          resolution: z.string(),
          recommended: z.boolean().default(false),
        }),
      ),
    }),
  ),
})
export type AmbiguityOutput = z.infer<typeof AmbiguityOutput>

/** Status a card gets while a question about it is open. */
export const STATUS_FOR_ISSUE: Record<CheckerIssueKind, CardStatus> = {
  ambiguous: 'AMBIGUOUS',
  missing: 'MISSING',
  conflict: 'CONFLICT',
}

export const MAX_OPTIONS = 4
