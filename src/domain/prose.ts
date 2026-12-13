import { z } from 'zod'
import { vagueWords } from './requirement-checks'
import type { Card, CardType } from './schemas'

/**
 * S8, the editor pass (planning/04-pipeline.md, S8): smoother wording for the spec without changing
 * facts. The edits are kept beside the version and applied when it is rendered; no card changes.
 */

export const EditorOutput = z.object({ edits: z.array(z.object({ id: z.string(), text: z.string() })) })
export type EditorOutput = z.infer<typeof EditorOutput>

/** A replacement of a card's text in the rendered spec; it holds only while the card still says `from`. */
export const ProseEdit = z.object({ cardId: z.string(), from: z.string(), to: z.string() })
export type ProseEdit = z.infer<typeof ProseEdit>

/** Cards whose body is free prose. A requirement's body is its story, built from its data. */
const PROSE_TYPES: readonly CardType[] = [
  'problem', 'goal', 'metric', 'target_user', 'feature', 'differentiator', 'out_of_scope', 'assumption', 'risk',
  'open_question', 'component', 'entity', 'endpoint', 'screen', 'milestone', 'task',
]
/** Shorter texts have nothing to smooth. */
const MIN_LENGTH = 40

/** The cards the editor may work on. What the user confirmed keeps their words. */
export const proseTargets = (cards: Card[]) =>
  cards.filter((c) => PROSE_TYPES.includes(c.type) && c.status !== 'CONFIRMED' && c.status !== 'MISSING' && c.body.trim().length >= MIN_LENGTH)

/** What an edit may neither add nor remove. */
const FACTS: [name: string, pattern: RegExp][] = [
  ['a card key', /\b[A-Z]{1,4}-\d+\b/g],
  ['a number', /\d+(?:[.,:]\d+)*/g],
  ['a link', /https?:\/\/[^\s)>\]]+/g],
  ['a quote', /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu],
  ['an amount of money', /[$€£¥₫]|\b(?:USD|EUR|GBP|VND)\b/g],
  ['a number word', /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|once|twice|half|every|all|some|only)\b/gi],
  ['a "not"', /\b(?:not|no|never|none|without|cannot)\b|n't\b/gi],
  ['a "must" or "may"', /\b(?:must|should|could|may|might|will|can)\b/gi],
]

const found = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).map((m) => m.toLowerCase()).sort().join('\u0000')

/** Why an edit is refused, or null when it kept the facts. */
export function editProblem(from: string, to: string): string | null {
  if (!to.trim()) return 'it is empty'
  if (to.length > from.length * 1.5 + 40 || to.length < from.length * 0.5) return 'it changes the length too much'
  for (const [name, pattern] of FACTS) {
    if (found(from, pattern) !== found(to, pattern)) return `it adds or removes ${name}`
  }
  if (vagueWords(to).length > vagueWords(from).length) return 'it adds a vague word'
  return null
}

/** The edits that pass the guard. `targets` maps the short id the model was given to its card. */
export function acceptedEdits(output: EditorOutput, targets: Map<string, Card>): { edits: ProseEdit[]; rejected: { key: string; problem: string }[] } {
  const edits: ProseEdit[] = []
  const rejected: { key: string; problem: string }[] = []
  const seen = new Set<string>()
  for (const { id, text } of output.edits) {
    const card = targets.get(id.trim())
    if (!card || seen.has(card.id)) continue
    seen.add(card.id)
    const to = text.trim()
    if (to === card.body.trim()) continue
    const problem = editProblem(card.body, to)
    if (problem) rejected.push({ key: card.key, problem })
    else edits.push({ cardId: card.id, from: card.body, to })
  }
  return { edits, rejected }
}

/** The cards as the spec shows them. */
export function applyProse(cards: Card[], edits: ProseEdit[] = []): Card[] {
  const byId = new Map(edits.map((e) => [e.cardId, e]))
  return cards.map((card) => {
    const edit = byId.get(card.id)
    return edit && card.status !== 'CONFIRMED' && card.body === edit.from ? { ...card, body: edit.to } : card
  })
}
