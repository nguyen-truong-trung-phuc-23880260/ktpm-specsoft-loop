import { z } from 'zod'

export const ExternalIds = z.object({
  doi: z.string().optional(),
  arxiv: z.string().optional(),
  s2: z.string().optional(),
  openalex: z.string().optional(),
})
export type ExternalIds = z.infer<typeof ExternalIds>

export const VenueType = z.enum(['journal', 'conference', 'preprint', 'book', 'other', 'unknown'])
export type VenueType = z.infer<typeof VenueType>

/** Metadata of one paper as a scholarly provider reports it. Providers disagree, so records are merged (see `mergePapers`). */
export const PaperMeta = z.object({
  externalIds: ExternalIds,
  title: z.string(),
  authors: z.array(z.string()),
  year: z.number().int().nullable(),
  venue: z.string().nullable(),
  venueType: VenueType,
  citationCount: z.number().int().nullable(),
  abstract: z.string().nullable(),
  /** A link to a free full-text copy, usually a PDF. */
  oaUrl: z.string().nullable(),
  retracted: z.boolean(),
  /** Which providers reported this paper. */
  providers: z.array(z.string()),
})
export type PaperMeta = z.infer<typeof PaperMeta>

/** `https://doi.org/10.1000/ABC` → `10.1000/abc`. Returns undefined for something that is not a DOI. */
export function normalizeDoi(input: string | null | undefined): string | undefined {
  if (!input) return undefined
  const m = /(10\.\d{4,9}\/[^\s"<>]+)/i.exec(decodeURIComponent(input.trim()))
  return m ? m[1].toLowerCase().replace(/[.,;)]+$/, '') : undefined
}

/** `arXiv:2309.03409v3`, `https://arxiv.org/abs/2309.03409v3`, `cs/0112017` → id without version. */
export function normalizeArxivId(input: string | null | undefined): string | undefined {
  if (!input) return undefined
  const s = input.trim().replace(/^arxiv:/i, '').replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i, '').replace(/\.pdf$/i, '')
  const m = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/i.exec(s)
  return m ? m[1].toLowerCase() : undefined
}

/** arXiv DOIs (10.48550/arxiv.X) name the same paper as the arXiv id. */
export function arxivIdFromDoi(doi: string | undefined): string | undefined {
  const m = /^10\.48550\/arxiv\.(.+)$/i.exec(doi ?? '')
  return m ? normalizeArxivId(m[1]) : undefined
}

export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Keys under which two records are the same paper: DOI, arXiv id, or normalized title. */
export function paperKeys(p: Pick<PaperMeta, 'externalIds' | 'title'>): string[] {
  const keys: string[] = []
  const doi = normalizeDoi(p.externalIds.doi)
  if (doi) keys.push(`doi:${doi}`)
  const arxiv = normalizeArxivId(p.externalIds.arxiv) ?? arxivIdFromDoi(doi)
  if (arxiv) keys.push(`arxiv:${arxiv}`)
  const title = normalizeTitle(p.title)
  if (title.length >= 12) keys.push(`title:${title}`)
  return keys
}

const VENUE_RANK: Record<VenueType, number> = { journal: 5, conference: 5, book: 4, other: 2, preprint: 1, unknown: 0 }

/** Merges two records of one paper: keeps every id, prefers the published venue and the longer abstract. */
export function mergePapers(a: PaperMeta, b: PaperMeta): PaperMeta {
  const venueFrom = VENUE_RANK[b.venueType] > VENUE_RANK[a.venueType] ? b : a
  const abstract = [a.abstract, b.abstract].filter((x): x is string => !!x).sort((x, y) => y.length - x.length)[0] ?? null
  const doi = normalizeDoi(a.externalIds.doi) ?? normalizeDoi(b.externalIds.doi)
  // A published DOI beats an arXiv DataCite DOI when both are known.
  const doiPick = [a.externalIds.doi, b.externalIds.doi].map(normalizeDoi).filter((d): d is string => !!d).sort((x, y) => Number(x.startsWith('10.48550')) - Number(y.startsWith('10.48550')))[0] ?? doi
  return {
    externalIds: {
      doi: doiPick,
      arxiv: normalizeArxivId(a.externalIds.arxiv) ?? normalizeArxivId(b.externalIds.arxiv) ?? arxivIdFromDoi(doi),
      s2: a.externalIds.s2 ?? b.externalIds.s2,
      openalex: a.externalIds.openalex ?? b.externalIds.openalex,
    },
    title: a.title.length >= b.title.length ? a.title : b.title,
    authors: a.authors.length >= b.authors.length ? a.authors : b.authors,
    year: venueFrom.year ?? a.year ?? b.year,
    venue: venueFrom.venue ?? a.venue ?? b.venue,
    venueType: venueFrom.venueType,
    citationCount: Math.max(a.citationCount ?? -1, b.citationCount ?? -1) >= 0 ? Math.max(a.citationCount ?? 0, b.citationCount ?? 0) : null,
    abstract,
    oaUrl: a.oaUrl ?? b.oaUrl,
    retracted: a.retracted || b.retracted,
    providers: [...new Set([...a.providers, ...b.providers])],
  }
}

/** One record per paper. Records that share any key (DOI, arXiv id, title) are merged, transitively. */
export function dedupePapers(papers: PaperMeta[]): PaperMeta[] {
  const merged: PaperMeta[] = []
  const owner = new Map<string, number>()
  for (const paper of papers) {
    const keys = paperKeys(paper)
    const hit = keys.map((k) => owner.get(k)).find((i) => i !== undefined)
    if (hit === undefined) {
      merged.push(paper)
      keys.forEach((k) => owner.set(k, merged.length - 1))
    } else {
      merged[hit] = mergePapers(merged[hit], paper)
      for (const k of [...keys, ...paperKeys(merged[hit])]) owner.set(k, hit)
    }
  }
  return merged
}

export function isPeerReviewed(venueType: VenueType): boolean {
  return venueType === 'journal' || venueType === 'conference'
}

/** "Yang et al., 2024" */
export function shortCitation(p: Pick<PaperMeta, 'authors' | 'year'>): string {
  const surname = (n: string) => n.trim().split(/\s+/).slice(-1)[0]
  const first = p.authors[0] ? surname(p.authors[0]) : 'Unknown'
  const who = p.authors.length > 2 ? `${first} et al.` : p.authors.length === 2 ? `${first} & ${surname(p.authors[1])}` : first
  return `${who}, ${p.year ?? 'n.d.'}`
}
