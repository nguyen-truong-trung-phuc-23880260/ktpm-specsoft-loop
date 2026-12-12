import { z } from 'zod'
import { normalizeForMatch } from './quotes'
import { EvidenceVerdict } from './schemas'
import { classifyPage, domainOf, PageHit, PageKind, SubjectKind, trustOf, Trust } from './web-page'

/** S3, market and technology research (planning/04-pipeline.md, S3): queries, screening, grouping and the table cells. */

export const QueryPurpose = z.enum(['product', 'complaint', 'technology'])

export const QueryPlan = z.object({
  queries: z.array(
    z.object({
      text: z.string(),
      purpose: QueryPurpose,
      /** The card this query serves. */
      forCardId: z.string().optional(),
      why: z.string(),
    }),
  ),
})
export type QueryPlan = z.infer<typeof QueryPlan>

export const MAX_QUERIES = 8

/** Tidies the planner's queries: trimmed, no duplicates, at most 8, a card id only if it exists. */
export function tidyQueries(plan: QueryPlan, cardIds: Set<string>): QueryPlan['queries'] {
  const seen = new Set<string>()
  const out: QueryPlan['queries'] = []
  for (const q of plan.queries) {
    const text = q.text.replace(/\s+/g, ' ').trim()
    const key = text.toLowerCase()
    if (text.length < 3 || seen.has(key)) continue
    seen.add(key)
    out.push({ text, purpose: q.purpose, why: q.why, forCardId: q.forCardId && cardIds.has(q.forCardId) ? q.forCardId : undefined })
    if (out.length === MAX_QUERIES) break
  }
  return out
}

/** Screener output: how relevant each page is (0 to 3) and which product or technology it is about. */
export const ScreenOutput = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      relevance: z.number().int().min(0).max(3),
      /** Empty when the page is not about one particular product or technology. */
      subjectName: z.string(),
      subjectKind: SubjectKind,
      reason: z.string(),
    }),
  ),
})
export type ScreenOutput = z.infer<typeof ScreenOutput>

export const MAX_PRODUCTS = 8
export const MAX_TECHNOLOGIES = 5
export const PAGES_PER_SUBJECT = 3
export const MIN_RELEVANCE = 2
/** With fewer subjects than this, pages of relevance 1 are taken in, so a niche idea still gets a table. */
const WIDEN_BELOW = 3

export const ScreenedPage = PageHit.extend({ relevance: z.number(), subjectName: z.string(), subjectKind: SubjectKind })
export type ScreenedPage = z.infer<typeof ScreenedPage>

export const SelectedPage = PageHit.extend({ pageKind: PageKind, trust: Trust })
export type SelectedPage = z.infer<typeof SelectedPage>

export const Subject = z.object({ name: z.string(), kind: SubjectKind, relevance: z.number(), pages: z.array(SelectedPage) })
export type Subject = z.infer<typeof Subject>

const singular = (word: string) => word.replace(/(?<=[^s])s$/, '')
const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(singular)

/** Words that say what kind of thing something is. */
const KINDS = new Set(['software', 'app', 'application', 'tool', 'system', 'platform', 'solution', 'program', 'service', 'api', 'library', 'agent', 'plugin', 'suite'])
const QUALIFIERS = new Set(['a', 'the', 'and', 'for', 'of', 'online', 'web', 'mobile', 'cloud', 'based', 'free', 'best', 'top', 'ai', 'automated', 'automatic', 'digital', 'smart', 'simple', 'business', 'management'])

/**
 * "Appointment reminder software" names a kind of product, not a product: it ends in a kind word and
 * the rest is general or taken from the idea and the queries. "Appointment Reminder" stays a name.
 */
export function isCategoryName(name: string, context: string[]): boolean {
  const words = wordsOf(name)
  if (words.length === 0 || !KINDS.has(words[words.length - 1])) return false
  const general = new Set(context.flatMap(wordsOf))
  return words.slice(0, -1).every((w) => QUALIFIERS.has(w) || KINDS.has(w) || general.has(w))
}

/** Two spellings of one name are one subject. */
export function subjectKey(name: string): string {
  return normalizeForMatch(name).text
}

const mostCommon = <T>(values: T[]): T => [...values].sort((a, b) => values.filter((v) => v === b).length - values.filter((v) => v === a).length)[0]

/**
 * Groups the screened pages by subject, keeps the most relevant subjects (8 products, 5
 * technologies) and at most 3 pages of each: one of the vendor's own pages first, then independent
 * ones from different sites.
 */
export function groupBySubject(pages: ScreenedPage[], now: Date, context: string[] = []): Subject[] {
  const groups = new Map<string, ScreenedPage[]>()
  for (const page of pages) {
    const key = subjectKey(page.subjectName)
    if (!key || page.relevance < 1 || isCategoryName(page.subjectName, context)) continue
    groups.set(key, [...(groups.get(key) ?? []), page])
  }

  const all = [...groups.values()]
    .map((group) => ({
      name: mostCommon(group.map((p) => p.subjectName.trim())),
      kind: mostCommon(group.map((p) => p.subjectKind)),
      relevance: Math.max(...group.map((p) => p.relevance)),
      score: Math.max(...group.map((p) => p.score)),
      pages: group,
    }))
    .sort((a, b) => b.relevance - a.relevance || b.pages.length - a.pages.length || b.score - a.score || a.name.localeCompare(b.name))

  const relevant = all.filter((s) => s.relevance >= MIN_RELEVANCE)
  const pool = relevant.length >= WIDEN_BELOW ? relevant : all.slice(0, Math.max(relevant.length, WIDEN_BELOW))
  const kept = [...pool.filter((s) => s.kind === 'product').slice(0, MAX_PRODUCTS), ...pool.filter((s) => s.kind === 'technology').slice(0, MAX_TECHNOLOGIES)]

  return kept.map(({ name, kind, relevance, pages: group }) => {
    const others = all.filter((s) => s.kind === 'product' && s.name !== name).map((s) => s.name)
    const ranked = group
      .map((p) => {
        const pageKind = classifyPage(p, { name }, others)
        const { url, title, snippet, publishedAt, score } = p
        return { pageRelevance: p.relevance, page: { url, title, snippet, publishedAt, score, pageKind, trust: trustOf({ pageKind, publishedAt }, now) } }
      })
      .sort((a, b) => b.pageRelevance - a.pageRelevance || b.page.trust.score - a.page.trust.score || b.page.score - a.page.score)
      .map((r) => r.page)

    const chosen: SelectedPage[] = []
    const take = (page: SelectedPage | undefined) => page && chosen.length < PAGES_PER_SUBJECT && !chosen.includes(page) && chosen.push(page)
    take(ranked.find((p) => p.pageKind === 'official' || p.pageKind === 'docs'))
    for (const p of ranked) if (!chosen.some((c) => domainOf(c.url) === domainOf(p.url))) take(p)
    for (const p of ranked) take(p)
    return { name, kind, relevance, pages: chosen }
  })
}

/** The four cells of the comparison table. */
export const CELL_KEYS = ['whatItDoes', 'audience', 'pricing', 'limitation'] as const
export type CellKey = (typeof CELL_KEYS)[number]

export const CELL_LABELS: Record<SubjectKind, Record<CellKey, string>> = {
  product: { whatItDoes: 'What it does', audience: 'Who it is for', pricing: 'Price', limitation: 'What its users or docs say is missing' },
  technology: { whatItDoes: 'What it does', audience: 'When it fits', pricing: 'Licence or price', limitation: 'Known limits' },
}

export const FIELD_NAMES: Record<CellKey, string> = { whatItDoes: 'what_it_does', audience: 'audience', pricing: 'pricing', limitation: 'limitation' }

/** A statement, the exact words it rests on and the page they are on. Empty text and quote mean "the pages don't say". */
export const ExtractedCell = z.object({ text: z.string(), quote: z.string(), page: z.string() })
export const Extraction = z.object({ whatItDoes: ExtractedCell, audience: ExtractedCell, pricing: ExtractedCell, limitation: ExtractedCell })
export type Extraction = z.infer<typeof Extraction>

export const SupportOutput = z.object({
  checks: z.array(z.object({ id: z.string(), verdict: EvidenceVerdict, rationale: z.string() })),
})
export type SupportOutput = z.infer<typeof SupportOutput>

/**
 * How far a table cell is backed by its page:
 * - VERIFIED: the quote is in the page and the verifier says it SUPPORTS the statement
 * - PARTIAL: the quote is in the page and supports part of the statement
 * - QUOTE_ONLY: the quote is in the page; no verdict was available
 * - UNSUPPORTED: the quote is not in the page, or does not back the statement. Never shown as fact.
 * - NONE: nothing was claimed (the pages don't say it)
 */
export const CellStatus = z.enum(['VERIFIED', 'PARTIAL', 'QUOTE_ONLY', 'UNSUPPORTED', 'NONE'])
export type CellStatus = z.infer<typeof CellStatus>

export const CellRecord = z.object({
  text: z.string(),
  quote: z.string(),
  found: z.boolean(),
  exact: z.boolean().optional(),
  /** Why the quote was not accepted: too short, not found, a number differs. */
  problem: z.string().optional(),
  verdict: EvidenceVerdict.optional(),
  rationale: z.string().optional(),
  /** The text around the quote in the page, for the support check. */
  passage: z.string().optional(),
  /** The page the extractor named. */
  url: z.string().optional(),
  sourceId: z.string().optional(),
  status: CellStatus,
})
export type CellRecord = z.infer<typeof CellRecord>

export const ResearchCells = z.object({ whatItDoes: CellRecord, audience: CellRecord, pricing: CellRecord, limitation: CellRecord })
export type ResearchCells = z.infer<typeof ResearchCells>

export function emptyCells(): ResearchCells {
  const none = (): CellRecord => ({ text: '', quote: '', found: false, status: 'NONE' })
  return { whatItDoes: none(), audience: none(), pricing: none(), limitation: none() }
}

export function cellStatus(cell: { text: string; quote: string; found: boolean; verdict?: z.infer<typeof EvidenceVerdict> }): CellStatus {
  if (!cell.text.trim() && !cell.quote.trim()) return 'NONE'
  if (!cell.found) return 'UNSUPPORTED'
  if (cell.verdict === 'SUPPORTS') return 'VERIFIED'
  if (cell.verdict === 'PARTIAL') return 'PARTIAL'
  if (cell.verdict === 'NOT_ENOUGH_INFO' || cell.verdict === 'CONTRADICTS') return 'UNSUPPORTED'
  return 'QUOTE_ONLY'
}

const AMOUNT =
  /\p{Sc}\s?\d|\d\s?\p{Sc}|\b(?:usd|eur|gbp|vnd|inr)\s?\d|\d\s?(?:usd|eur|gbp|vnd|inr|dollars?|euros?|pounds?|cents?|rupees?|dong|đ)(?!\p{L})|\d\s?(?:\/|per )\s?(?:month|mo\b|year|yr\b|user|seat|message|sms|email|request|provider|location)/iu
/** "Free", but not a trial, "toll-free", "feel free" or "free up your time". */
const FREE = /(?<![\p{L}-]|feel )free(?![\p{L}-])(?!\s*(?:trial|demo|consultation|quote|guide|to try))(?!\s+up\b)/iu

/** Does a price quote name a price: an amount, "free", or for a technology its licence? */
export function statesPrice(quote: string, kind: SubjectKind): boolean {
  if (AMOUNT.test(quote) || FREE.test(quote)) return true
  return kind === 'technology' && (/open[- ]source|licen[cs]ed under/i.test(quote) || /\b(?:MIT|Apache|BSD|A?GPL|LGPL|MPL)\b/.test(quote))
}

/** Only cells with a found quote (and no failing verdict) may be displayed as facts. */
export function isShownAsFact(status: CellStatus): boolean {
  return status === 'VERIFIED' || status === 'PARTIAL' || status === 'QUOTE_ONLY'
}

/** One row of `evidence_checks` for a table cell. */
export const CheckInput = z.object({
  field: z.enum(CELL_KEYS),
  statement: z.string(),
  quote: z.string(),
  found: z.boolean(),
  verdict: EvidenceVerdict,
  rationale: z.string(),
  checkerModel: z.string(),
  /** The page that was checked. */
  url: z.string(),
})
export type CheckInput = z.infer<typeof CheckInput>

const CUES = /[$€£]|\b(pric(?:e|es|ed|ing)|plans?|per (?:month|user|year|message)|free|tiers?|licen[cs]e|limits?|limited|limitations?|missing|lacks?|wish(?:es)?|doesn['’]?t|does not|can['’]?t|cannot|no way to|unfortunately|however|built for|designed for|ideal for)\b/gi

/**
 * Which parts of a page the extractor reads: the opening, then the passages that talk about prices,
 * plans, limits and what is missing. Those near the subject's name come first, so a long page about
 * many products is read at the right place. Quotes are still checked against the whole page.
 */
export function selectPassages(text: string, options: { maxChars?: number; chunk?: number; subject?: string } = {}): { label: string; text: string }[] {
  const maxChars = options.maxChars ?? 5000
  const size = options.chunk ?? 1000
  const flat = text.replace(/[ \t]+/g, ' ').trim()
  if (flat.length <= maxChars) return [{ label: 'Text', text: flat }]

  const chunks: string[] = []
  for (let i = 0; i < flat.length; i += size) chunks.push(flat.slice(i, i + size))
  const budget = Math.max(1, Math.floor(maxChars / size))
  const chosen = new Set([0])
  // A section often runs on past the chunk that names it.
  const isNear = (i: number) => !!options.subject && mentionsSubject(`${chunks[i - 1].slice(-size / 2)}${chunks[i]}`, options.subject)
  const scored = chunks
    .map((c, i) => ({ i, near: i > 0 && isNear(i), score: c.match(CUES)?.length ?? 0 }))
    .filter((c) => c.i > 0 && (c.near || c.score > 0))
    .sort((a, b) => Number(b.near) - Number(a.near) || b.score - a.score || a.i - b.i)
  for (const c of scored) if (chosen.size < budget) chosen.add(c.i)
  // A page without any cue word is read from the top.
  for (let i = 1; i < chunks.length && chosen.size < budget; i++) chosen.add(i)

  return [...chosen].sort((a, b) => a - b).map((i) => ({ label: i === 0 ? 'Opening' : 'Further down', text: chunks[i] }))
}

/** Does the page talk about the subject at all? Part of the check that a source exists and fits. */
export function mentionsSubject(text: string, name: string): boolean {
  const words = name.replace(/\(.*?\)/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (words.length === 0) return false
  if (new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[^\\p{L}\\p{N}]*')}(?![\\p{L}\\p{N}])`, 'iu').test(text)) return true
  // "SimplePractice" written as "Simple Practice". Only for long names: short ones hide inside other words.
  const slug = subjectKey(words.join(''))
  return slug.length >= 8 && normalizeForMatch(text).text.includes(slug)
}

type SavedRow = { id: string; subjectName: string; addedBy: 'system' | 'user'; url: string }

/**
 * Which rows a save removes and which it adds. A stage run (`replaceSystem`) replaces the rows
 * earlier runs made and never those the user added; adding by link replaces the row of the same
 * subject or page.
 */
export function planReplace<T extends Omit<SavedRow, 'id'>>(existing: SavedRow[], incoming: T[], replaceSystem: boolean): { drop: string[]; add: T[] } {
  const userSubjects = new Set(existing.filter((r) => r.addedBy === 'user').map((r) => subjectKey(r.subjectName)))
  const add = incoming.filter((row) => row.addedBy === 'user' || !userSubjects.has(subjectKey(row.subjectName)))
  const subjects = new Set(add.map((r) => subjectKey(r.subjectName)))
  const urls = new Set(add.map((r) => r.url))
  const drop = existing.filter((r) =>
    replaceSystem && r.addedBy === 'system' ? true : add.some((a) => a.addedBy === 'user') && (subjects.has(subjectKey(r.subjectName)) || urls.has(r.url)),
  )
  return { drop: drop.map((r) => r.id), add }
}
