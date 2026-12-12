import { z } from 'zod'
import { isPeerReviewed, type PaperMeta } from './paper'

export const CredibilitySchema = z.object({
  /** 0 (do not rely on it) to 1. A heuristic that sorts and warns; it is not a verdict on quality. */
  score: z.number(),
  level: z.enum(['high', 'medium', 'low']),
  factors: z.object({ venue: z.number(), citations: z.number(), recency: z.number(), completeness: z.number() }),
  warnings: z.array(z.string()),
})
export type Credibility = z.infer<typeof CredibilitySchema>

export const STALE_AFTER_YEARS = 5

const VENUE_SCORE: Record<PaperMeta['venueType'], number> = { journal: 1, conference: 1, book: 0.8, other: 0.5, preprint: 0.4, unknown: 0.3 }
const WEIGHTS = { venue: 0.35, citations: 0.3, recency: 0.2, completeness: 0.15 } as const

/**
 * Deterministic credibility score (planning/04-pipeline.md, S3 step 4): peer-reviewed venue vs
 * preprint, citations per year on a log scale, recency, retraction, and metadata completeness.
 */
export function computeCredibility(
  paper: Pick<PaperMeta, 'venueType' | 'venue' | 'citationCount' | 'year' | 'retracted' | 'title' | 'authors' | 'abstract' | 'externalIds'>,
  options: { now?: Date; staleYears?: number } = {},
): Credibility {
  const now = (options.now ?? new Date()).getUTCFullYear()
  const stale = options.staleYears ?? STALE_AFTER_YEARS
  const age = paper.year ? Math.max(0, now - paper.year) : null

  const venue = VENUE_SCORE[paper.venueType]
  // Citations per year, log-scaled so 200 per year is "full marks". No data counts as no evidence, not zero merit.
  const perYear = paper.citationCount == null ? null : paper.citationCount / Math.max(1, age ?? 1)
  const citations = perYear == null ? 0.2 : Math.min(1, Math.log10(1 + perYear) / Math.log10(201))
  const recency = age == null ? 0.3 : age <= 2 ? 1 : Math.max(0, 1 - (age - 2) / 8)
  const present = [paper.title, paper.authors.length > 0, paper.year, paper.venue, paper.abstract, paper.externalIds.doi ?? paper.externalIds.arxiv]
  const completeness = present.filter(Boolean).length / present.length

  const warnings: string[] = []
  if (paper.retracted) warnings.push('Retracted')
  if (age != null && age > stale) warnings.push(`Older than ${stale} years`)
  if (!isPeerReviewed(paper.venueType)) warnings.push(paper.venueType === 'preprint' ? 'Preprint (not peer reviewed)' : 'Venue unknown')
  if (completeness < 0.7) warnings.push('Incomplete metadata')

  const raw = WEIGHTS.venue * venue + WEIGHTS.citations * citations + WEIGHTS.recency * recency + WEIGHTS.completeness * completeness
  const score = paper.retracted ? 0 : Math.round(raw * 100) / 100
  return {
    score,
    level: score >= 0.65 ? 'high' : score >= 0.4 ? 'medium' : 'low',
    factors: { venue, citations: Math.round(citations * 100) / 100, recency: Math.round(recency * 100) / 100, completeness: Math.round(completeness * 100) / 100 },
    warnings,
  }
}
