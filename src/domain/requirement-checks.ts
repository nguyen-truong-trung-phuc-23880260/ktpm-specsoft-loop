import { CardData, type Priority } from './card-data'
import type { Card } from './schemas'

/** S5 checks that need no model (planning/04-pipeline.md, S5 step 2). */

const VAGUE_WORDS = [
  'fast', 'faster', 'quick', 'quickly', 'easy', 'easily', 'simple', 'user[- ]friendly', 'intuitive',
  'secure', 'securely', 'scalable', 'reliable', 'reliably', 'robust', 'efficient', 'efficiently',
  'seamless', 'seamlessly', 'appropriate', 'etc\\.?', 'and so on', 'as needed',
]
const VAGUE = new RegExp(`(?<![\\p{L}\\p{N}-])(?:${VAGUE_WORDS.join('|')})(?![\\p{L}\\p{N}-])`, 'giu')
/** A number makes a sentence checkable: "within 2 seconds", "in one tap". "One of" and "no one" do not. */
const MEASURE = /\d|\b(?:two|three|four|five|six|seven|eight|nine|ten)\b|\bone (?:tap|click|step|screen|second|minute|hour|day)\b/i

/** The vague words of the sentences that give no number next to them. */
export function vagueWords(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+(?=\p{Lu})/u)
    .filter((sentence) => !MEASURE.test(sentence))
    .flatMap((sentence) => sentence.match(VAGUE) ?? [])
}

/** Where on a card a sentence is: `then:0` is the first acceptance criterion's outcome. */
export type TextField = 'title' | 'body' | 'want' | 'target' | `then:${number}` | `edge:${number}`

export type VagueFinding = { kind: 'vague'; cardId: string; field: TextField; text: string; words: string[] }
export type MissingFinding = { kind: 'missing'; cardId: string | null; description: string }
export type OverScopedFinding = { kind: 'over_scoped'; cardId: string; featureId: string; featurePriority: Priority }
export type RequirementFinding = VagueFinding | MissingFinding | OverScopedFinding

export const requirementData = (card: Pick<Card, 'data'>) => CardData.requirement.safeParse(card.data).data
export const qualityData = (card: Pick<Card, 'data'>) => CardData.quality_requirement.safeParse(card.data).data
export const featurePriority = (card: Pick<Card, 'data'>): Priority => CardData.feature.safeParse(card.data).data?.priority ?? 'undecided'

/** A requirement's body, written from its story. */
export function story(s: { role: string; want: string; benefit: string }): string {
  // Models often repeat the joining words ("I want To…", "so that so I…"), so they are taken off.
  const part = (text: string, lead: RegExp) => {
    const rest = text.trim().replace(lead, '').replace(/[.\s]+$/, '')
    return /^[A-Z][a-z]/.test(rest) ? rest[0].toLowerCase() + rest.slice(1) : rest
  }
  const role = part(s.role, /^(as )?(an? )?/i)
  const want = part(s.want, /^(i want )/i)
  const benefit = part(s.benefit, /^(so that |so )/i)
  return `As ${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${role}, I want ${want}, so that ${benefit}.`
}

/** The sentences of a card that must be checkable. */
function testableTexts(card: Card): [TextField, string][] {
  const requirement = card.type === 'requirement' ? requirementData(card) : undefined
  if (requirement) {
    // The story's benefit is not something to test, so a body that is only the story is left to `want`.
    const own: [TextField, string][] = card.body === story(requirement.story) ? [] : [['body', card.body]]
    return [
      ...own,
      ['want', requirement.story.want],
      ...requirement.acceptanceCriteria.map((c, i): [TextField, string] => [`then:${i}`, c.then]),
      ...requirement.edgeCases.map((e, i): [TextField, string] => [`edge:${i}`, e]),
    ]
  }
  const quality = card.type === 'quality_requirement' ? qualityData(card) : undefined
  // A quality requirement is as checkable as its target.
  if (quality) return [['target', quality.target]]
  return [['title', card.title], ['body', card.body]]
}

export function vagueFindings(card: Card): VagueFinding[] {
  return testableTexts(card).flatMap(([field, text]) => {
    const words = vagueWords(text)
    return words.length ? [{ kind: 'vague' as const, cardId: card.id, field, text, words }] : []
  })
}

const PERSONAL_DATA = /\b(?:patients?|customers?|clients?|students?|members?|e-?mails?|phone numbers?|home address(?:es)?|health|medical|date of birth|passwords?|accounts?|payments?|personal data)\b/i
const PRIVACY = /\b(?:privacy|personal data|consent|data protection|gdpr)\b/i

export type RequirementState = {
  /** All cards of the version. */
  cards: Card[]
  links: { fromCardId: string; toCardId: string; relation: string }[]
  idea: string
}

export function checkRequirements({ cards, links, idea }: RequirementState): RequirementFinding[] {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const specs = cards.filter((c) => (c.type === 'requirement' || c.type === 'quality_requirement') && c.status !== 'MISSING')
  const findings: RequirementFinding[] = specs.flatMap(vagueFindings)

  /** The feature each requirement refines. */
  const featureOf = new Map<string, Card>()
  for (const l of links) {
    const to = byId.get(l.toCardId)
    if (l.relation === 'refines' && to?.type === 'feature') featureOf.set(l.fromCardId, to)
  }

  const covered = new Set<string>()
  for (const card of specs.filter((c) => c.type === 'requirement')) {
    const data = requirementData(card)
    const feature = featureOf.get(card.id)
    if (!data) {
      findings.push({ kind: 'missing', cardId: card.id, description: `${card.key} "${card.title}" has no acceptance criteria.` })
      continue
    }
    if (!feature) continue
    covered.add(feature.id)
    const priority = featurePriority(feature)
    if (data.priority === 'must' && priority !== 'must') {
      findings.push({ kind: 'over_scoped', cardId: card.id, featureId: feature.id, featurePriority: priority })
    }
  }

  for (const feature of cards.filter((c) => c.type === 'feature')) {
    if (featurePriority(feature) === 'must' && !covered.has(feature.id)) {
      findings.push({ kind: 'missing', cardId: feature.id, description: `The must-have feature ${feature.key} "${feature.title}" has no requirement.` })
    }
  }

  const handlesPersonalData = PERSONAL_DATA.test([idea, ...cards.map((c) => `${c.title} ${c.body}`)].join('\n'))
  const hasPrivacy = specs.some((c) => qualityData(c)?.category === 'privacy' || PRIVACY.test(`${c.title} ${c.body}`))
  if (specs.length && handlesPersonalData && !hasPrivacy) {
    findings.push({ kind: 'missing', cardId: null, description: 'The app handles personal data, but no requirement says how it is protected.' })
  }
  return findings
}

/** A finding as the text of an issue. */
export function describeFinding(f: RequirementFinding, cards: Map<string, Card>): string {
  if (f.kind === 'missing') return f.description
  const card = cards.get(f.cardId)!
  if (f.kind === 'vague') return `${card.key} "${card.title}": "${f.words[0]}" can't be checked in "${f.text}"`
  return `${card.key} "${card.title}" is a must, but its feature ${cards.get(f.featureId)?.key} is ${f.featurePriority.replace('_', ' ')}.`
}
