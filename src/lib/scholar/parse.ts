import { arxivIdFromDoi, normalizeArxivId, normalizeDoi, type PaperMeta, type VenueType } from '@/domain/paper'

/** Pure parsers: provider JSON/XML in, `PaperMeta` out. They never throw on a missing field; an unusable record is dropped. */

const clean = (s: unknown): string | null => (typeof s === 'string' && s.trim() ? s.replace(/\s+/g, ' ').trim() : null)
const num = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null)

function paper(p: Partial<PaperMeta> & { title: string; providers: string[] }): PaperMeta {
  return {
    externalIds: {},
    authors: [],
    year: null,
    venue: null,
    venueType: 'unknown',
    citationCount: null,
    abstract: null,
    oaUrl: null,
    retracted: false,
    ...p,
  }
}

// --- Semantic Scholar ------------------------------------------------------------------------

type S2Paper = {
  paperId?: string
  title?: string
  abstract?: string | null
  year?: number | null
  venue?: string | null
  publicationTypes?: string[] | null
  externalIds?: { DOI?: string; ArXiv?: string } | null
  citationCount?: number | null
  openAccessPdf?: { url?: string } | null
  authors?: { name?: string }[] | null
}

export const S2_FIELDS = 'title,abstract,year,venue,publicationTypes,externalIds,citationCount,openAccessPdf,authors'

function s2VenueType(p: S2Paper): VenueType {
  const types = p.publicationTypes ?? []
  const venue = (p.venue ?? '').toLowerCase()
  if (types.includes('JournalArticle')) return 'journal'
  if (types.includes('Conference')) return 'conference'
  if (types.includes('Book') || types.includes('BookSection')) return 'book'
  if (p.externalIds?.ArXiv && (!venue || venue.includes('arxiv') || venue === 'corr')) return 'preprint'
  return venue ? 'other' : 'unknown'
}

export function parseSemanticScholar(json: unknown): PaperMeta[] {
  const list = (json as { data?: S2Paper[] } | undefined)?.data
  if (!Array.isArray(list)) return []
  return list.flatMap((p) => {
    const title = clean(p.title)
    if (!title) return []
    return [
      paper({
        title,
        providers: ['semantic-scholar'],
        externalIds: { s2: p.paperId, doi: normalizeDoi(p.externalIds?.DOI), arxiv: normalizeArxivId(p.externalIds?.ArXiv) },
        authors: (p.authors ?? []).map((a) => clean(a.name)).filter((n): n is string => !!n),
        year: num(p.year),
        venue: clean(p.venue),
        venueType: s2VenueType(p),
        citationCount: num(p.citationCount),
        abstract: clean(p.abstract),
        oaUrl: clean(p.openAccessPdf?.url),
      }),
    ]
  })
}

// --- OpenAlex --------------------------------------------------------------------------------

type OpenAlexWork = {
  id?: string
  doi?: string | null
  title?: string | null
  display_name?: string | null
  publication_year?: number | null
  type?: string | null
  cited_by_count?: number | null
  is_retracted?: boolean | null
  open_access?: { oa_url?: string | null } | null
  primary_location?: { version?: string | null; pdf_url?: string | null; source?: { display_name?: string | null; type?: string | null } | null } | null
  best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null
  ids?: { arxiv?: string | null }
  authorships?: { author?: { display_name?: string | null } }[] | null
  abstract_inverted_index?: Record<string, number[]> | null
}

export const OPENALEX_SELECT =
  'id,doi,title,display_name,publication_year,type,cited_by_count,is_retracted,open_access,primary_location,best_oa_location,ids,authorships,abstract_inverted_index'

export function abstractFromInvertedIndex(index: Record<string, number[]> | null | undefined): string | null {
  if (!index) return null
  const words: string[] = []
  for (const [word, positions] of Object.entries(index)) for (const pos of positions) words[pos] = word
  return clean(words.filter((w) => w !== undefined).join(' '))
}

function openAlexVenueType(w: OpenAlexWork): VenueType {
  const source = w.primary_location?.source?.type
  const type = w.type ?? ''
  if (type === 'preprint') return 'preprint'
  if (/conference|proceedings/.test(type) || source === 'conference') return 'conference'
  if (source === 'journal') return 'journal'
  if (/book/.test(type) || source === 'ebook platform' || source === 'book series') return 'book'
  if (source === 'repository') return w.primary_location?.version === 'publishedVersion' ? 'other' : 'preprint'
  return type ? 'other' : 'unknown'
}

export function parseOpenAlexWork(w: OpenAlexWork): PaperMeta | null {
  const title = clean(w.title ?? w.display_name)
  if (!title) return null
  const doi = normalizeDoi(w.doi)
  return paper({
    title,
    providers: ['openalex'],
    externalIds: {
      openalex: w.id?.split('/').pop(),
      doi,
      arxiv: normalizeArxivId(w.ids?.arxiv) ?? arxivIdFromDoi(doi),
    },
    authors: (w.authorships ?? []).map((a) => clean(a.author?.display_name)).filter((n): n is string => !!n),
    year: num(w.publication_year),
    venue: clean(w.primary_location?.source?.display_name),
    venueType: openAlexVenueType(w),
    citationCount: num(w.cited_by_count),
    abstract: abstractFromInvertedIndex(w.abstract_inverted_index),
    oaUrl: clean(w.best_oa_location?.pdf_url) ?? clean(w.open_access?.oa_url) ?? clean(w.primary_location?.pdf_url),
    retracted: w.is_retracted === true,
  })
}

export function parseOpenAlex(json: unknown): PaperMeta[] {
  const results = (json as { results?: OpenAlexWork[] } | undefined)?.results
  if (!Array.isArray(results)) return []
  return results.map(parseOpenAlexWork).filter((p): p is PaperMeta => p !== null)
}

// --- arXiv (Atom) ----------------------------------------------------------------------------

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)
  return m ? decodeXml(m[1]) : undefined
}

/** arXiv answers an unknown id with a single entry titled "Error" whose id points at /api/errors. */
export function parseArxiv(xml: string): PaperMeta[] {
  const entries = xml.split('<entry>').slice(1).map((e) => e.split('</entry>')[0])
  return entries.flatMap((e) => {
    if (/\/api\/errors/.test(tag(e, 'id') ?? '')) return []
    const title = clean(tag(e, 'title'))
    const id = normalizeArxivId(tag(e, 'id'))
    if (!title || !id) return []
    const authors = [...e.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)].map((m) => clean(decodeXml(m[1]))).filter((n): n is string => !!n)
    const published = tag(e, 'published')
    const doi = normalizeDoi(tag(e, 'arxiv:doi'))
    return [
      paper({
        title,
        providers: ['arxiv'],
        externalIds: { arxiv: id, doi },
        authors,
        year: published ? Number(published.slice(0, 4)) : null,
        venue: clean(tag(e, 'arxiv:journal_ref')) ?? 'arXiv',
        venueType: 'preprint',
        abstract: clean(tag(e, 'summary')),
        oaUrl: `https://arxiv.org/pdf/${id}`,
      }),
    ]
  })
}

// --- Crossref and doi.org (CSL JSON) -----------------------------------------------------------

type CrossrefWork = {
  DOI?: string
  title?: string[]
  author?: { given?: string; family?: string; name?: string }[]
  issued?: { 'date-parts'?: (number | null)[][] }
  'container-title'?: string[]
  type?: string
  'is-referenced-by-count'?: number
  abstract?: string
  'updated-by'?: { type?: string }[]
  relation?: Record<string, unknown>
}

function crossrefVenueType(type: string | undefined): VenueType {
  if (type === 'journal-article') return 'journal'
  if (type === 'proceedings-article') return 'conference'
  if (type === 'posted-content') return 'preprint'
  if (type && /^book|monograph|reference-book/.test(type)) return 'book'
  return type ? 'other' : 'unknown'
}

const stripJats = (s: string | undefined) => clean(s?.replace(/<[^>]+>/g, ' ').replace(/^\s*Abstract\s*/i, ''))

export function parseCrossref(json: unknown): PaperMeta | null {
  const w = (json as { message?: CrossrefWork } | undefined)?.message
  const title = clean(w?.title?.[0])
  if (!w || !title) return null
  const doi = normalizeDoi(w.DOI)
  const retracted = (w['updated-by'] ?? []).some((u) => u.type === 'retraction')
  return paper({
    title,
    providers: ['crossref'],
    externalIds: { doi, arxiv: arxivIdFromDoi(doi) },
    authors: (w.author ?? []).map((a) => clean(a.name ?? [a.given, a.family].filter(Boolean).join(' '))).filter((n): n is string => !!n),
    year: num(w.issued?.['date-parts']?.[0]?.[0]),
    venue: clean(w['container-title']?.[0]),
    venueType: crossrefVenueType(w.type),
    citationCount: num(w['is-referenced-by-count']),
    abstract: stripJats(w.abstract),
    retracted,
  })
}

type Csl = {
  type?: string
  title?: string
  author?: { given?: string; family?: string; name?: string }[]
  issued?: { 'date-parts'?: (number | null)[][] }
  publisher?: string
  DOI?: string
  'container-title'?: string
  abstract?: string
}

/** doi.org content negotiation: works for every DOI registrar, so it covers DataCite (arXiv) DOIs that Crossref does not know. */
export function parseCsl(json: unknown): PaperMeta | null {
  const c = json as Csl | undefined
  const title = clean(c?.title)
  if (!c || !title) return null
  const doi = normalizeDoi(c.DOI ?? (json as { id?: string }).id)
  const venueType: VenueType =
    c.type === 'article-journal' ? 'journal' : c.type === 'paper-conference' ? 'conference' : c.type === 'article' && /arxiv/i.test(c.publisher ?? '') ? 'preprint' : c.type === 'book' ? 'book' : 'other'
  return paper({
    title,
    providers: ['doi.org'],
    externalIds: { doi, arxiv: arxivIdFromDoi(doi) },
    authors: (c.author ?? []).map((a) => clean(a.name ?? [a.given, a.family].filter(Boolean).join(' '))).filter((n): n is string => !!n),
    year: num(c.issued?.['date-parts']?.[0]?.[0]),
    venue: clean(c['container-title']) ?? clean(c.publisher),
    venueType,
    abstract: stripJats(c.abstract),
  })
}
