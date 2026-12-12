import { z } from 'zod'
import { EvidenceVerdict } from './schemas'

/** S3 query planner output (planning/04-pipeline.md, S3 step 1). */
export const QueryPlan = z.object({
  queries: z.array(
    z.object({
      text: z.string(),
      /** The card this query serves. */
      forCardId: z.string().optional(),
      why: z.string(),
    }),
  ),
})
export type QueryPlan = z.infer<typeof QueryPlan>

export const MAX_QUERIES = 10
export const MIN_QUERIES = 3

/** Tidies the planner's queries: trimmed, no duplicates, at most 10, a card id only if it exists. */
export function tidyQueries(plan: QueryPlan, cardIds: Set<string>): QueryPlan['queries'] {
  const seen = new Set<string>()
  const out: QueryPlan['queries'] = []
  for (const q of plan.queries) {
    const text = q.text.replace(/\s+/g, ' ').trim()
    const key = text.toLowerCase()
    if (text.length < 3 || seen.has(key)) continue
    seen.add(key)
    out.push({ text, why: q.why, forCardId: q.forCardId && cardIds.has(q.forCardId) ? q.forCardId : undefined })
    if (out.length === MAX_QUERIES) break
  }
  return out
}

/** Screener output: relevance 0 (unrelated) to 3 (the same problem or a closest baseline). */
export const ScreenOutput = z.object({
  results: z.array(z.object({ id: z.string(), relevance: z.number().int().min(0).max(3), reason: z.string() })),
})
export type ScreenOutput = z.infer<typeof ScreenOutput>

export const MAX_PAPERS = 20
export const MIN_RELEVANCE = 2

/** The three cells of the related-work matrix. */
export const CELL_KEYS = ['whatItDid', 'feedbackUsed', 'openProblem'] as const
export type CellKey = (typeof CELL_KEYS)[number]

export const CELL_LABELS: Record<CellKey, string> = {
  whatItDid: 'What it did',
  feedbackUsed: 'Feedback used',
  openProblem: 'What still needs research',
}

export const FIELD_NAMES: Record<CellKey, string> = { whatItDid: 'what_it_did', feedbackUsed: 'feedback_used', openProblem: 'open_problem' }

/** A statement about a paper, and the exact words of the paper it rests on. Both empty means "the paper does not say". */
export const ExtractedCell = z.object({ text: z.string(), quote: z.string() })
export const Extraction = z.object({ whatItDid: ExtractedCell, feedbackUsed: ExtractedCell, openProblem: ExtractedCell })
export type Extraction = z.infer<typeof Extraction>

export const SupportOutput = z.object({
  checks: z.array(z.object({ id: z.string(), verdict: EvidenceVerdict, rationale: z.string() })),
})
export type SupportOutput = z.infer<typeof SupportOutput>

/**
 * How far a matrix cell is backed by its source:
 * - VERIFIED: the quote is in the source and the verifier says it SUPPORTS the statement
 * - PARTIAL: the quote is in the source and supports part of the statement
 * - QUOTE_ONLY: the quote is in the source; no verdict was available
 * - UNSUPPORTED: the quote is not in the source, or the source does not back the statement. Never shown as fact.
 * - NONE: nothing was claimed (the paper does not say)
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
  /** The text around the quote in the source, for hover and for the support check. */
  passage: z.string().optional(),
  status: CellStatus,
})
export type CellRecord = z.infer<typeof CellRecord>

export const MatrixCells = z.object({ whatItDid: CellRecord, feedbackUsed: CellRecord, openProblem: CellRecord })
export type MatrixCells = z.infer<typeof MatrixCells>

export function cellStatus(cell: { text: string; quote: string; found: boolean; verdict?: z.infer<typeof EvidenceVerdict> }): CellStatus {
  if (!cell.text.trim() && !cell.quote.trim()) return 'NONE'
  if (!cell.found) return 'UNSUPPORTED'
  if (cell.verdict === 'SUPPORTS') return 'VERIFIED'
  if (cell.verdict === 'PARTIAL') return 'PARTIAL'
  if (cell.verdict === 'NOT_ENOUGH_INFO' || cell.verdict === 'CONTRADICTS') return 'UNSUPPORTED'
  return 'QUOTE_ONLY'
}

/** Only cells with a found quote (and no failing verdict) may be displayed as facts. */
export function isShownAsFact(status: CellStatus): boolean {
  return status === 'VERIFIED' || status === 'PARTIAL' || status === 'QUOTE_ONLY'
}

const SECTION_HINTS = /\b(limitations?|future work|conclusions?|discussion|drawbacks?|shortcomings?|open (?:problems?|questions?|challenges?))\b/gi
const CUE_WORDS = /\b(however|unfortunately|cannot|can't|fail(?:s|ed)?|struggle|remain(?:s)? (?:an? )?(?:open|challenging|unclear)|future|limited|limitation|do(?:es)? not|require(?:s)?)\b/gi

/**
 * Which parts of a paper the extractor reads: the opening (abstract and start of the introduction),
 * the passages that look like limitations, conclusions and future work, and the end before the
 * references. Papers are far too long to send whole; quotes are still checked against the full text.
 */
export function selectPassages(text: string, options: { maxChars?: number; chunk?: number } = {}): { label: string; text: string }[] {
  const maxChars = options.maxChars ?? 14_000
  const size = options.chunk ?? 1800
  const flat = text.replace(/[ \t]+/g, ' ').trim()
  if (flat.length <= maxChars) return [{ label: 'Text', text: flat }]

  const refs = flat.search(/\b(?:references|bibliography)\b(?![\s\S]{0,3000}\b(?:references|bibliography)\b)/i)
  const body = refs > flat.length * 0.5 ? flat.slice(0, refs) : flat
  const chunks: { start: number; text: string }[] = []
  for (let i = 0; i < body.length; i += size) chunks.push({ start: i, text: body.slice(i, i + size) })

  const chosen = new Map<number, string>()
  const take = (i: number, label: string) => i >= 0 && i < chunks.length && !chosen.has(i) && chosen.set(i, label)
  take(0, 'Opening')
  take(1, 'Introduction')
  const scored = chunks
    .map((c, i) => ({ i, score: (c.text.match(SECTION_HINTS)?.length ?? 0) * 3 + (c.text.match(CUE_WORDS)?.length ?? 0) }))
    .filter((c) => c.i > 1 && c.score > 0)
    .sort((a, b) => b.score - a.score)
  const budget = Math.floor(maxChars / size)
  for (const c of scored) if (chosen.size < budget - 2) take(c.i, 'Limitations / conclusion')
  take(chunks.length - 1, 'End of the paper')
  take(chunks.length - 2, 'End of the paper')

  return [...chosen.entries()].sort((a, b) => a[0] - b[0]).map(([i, label]) => ({ label, text: chunks[i].text }))
}

/** One row of `evidence_checks` for a matrix cell. */
export const CheckInput = z.object({
  field: z.enum(CELL_KEYS),
  statement: z.string(),
  quote: z.string(),
  found: z.boolean(),
  verdict: EvidenceVerdict,
  rationale: z.string(),
  checkerModel: z.string(),
})
export type CheckInput = z.infer<typeof CheckInput>
