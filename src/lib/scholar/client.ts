import { arxivIdFromDoi, mergePapers, normalizeArxivId, normalizeDoi, type PaperMeta } from '@/domain/paper'
import { createHttp, DEFAULT_TTL_MS, ProviderError, type HttpDeps } from './http'
import { OPENALEX_SELECT, parseArxiv, parseCrossref, parseCsl, parseOpenAlex, parseOpenAlexWork, parseSemanticScholar, S2_FIELDS } from './parse'

export type ScholarConfig = {
  semanticScholarApiKey?: string
  openAlexApiKey?: string
  openAlexEmail?: string
  crossrefMailto?: string
}

export type ResolveResult =
  | { ok: true; paper: PaperMeta; via: 'arxiv' | 'crossref' | 'doi.org' }
  | { ok: false; reason: 'invalid' | 'not_found' | 'unavailable'; message: string }

export type SearchOutcome = { papers: PaperMeta[]; notes: string[] }

export type FullText = { text: string; /** False when only the abstract was available. */ fullText: boolean; note?: string }

const MAX_PDF_BYTES = 15 * 1024 * 1024
const MAX_TEXT_CHARS = 400_000
const STOPWORDS = new Set('a an and are as at be by for from how in is it of on or that the this to using use with via into over under between toward towards based'.split(' '))

/** `all:word AND all:word`: arXiv ANDs every term, so a long query finds nothing; keep the five most telling words. */
export function arxivQuery(text: string): string {
  const words = text.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g)?.filter((w) => !STOPWORDS.has(w) && w.length > 1) ?? []
  return [...new Set(words)].slice(0, 5).map((w) => `all:${w}`).join('+AND+')
}

/** Pulls a DOI or arXiv id out of whatever the user pasted: a DOI, a doi.org or arxiv.org link, "arXiv:...". */
export function parseIdentifier(input: string): { doi?: string; arxiv?: string } {
  const text = input.trim()
  const arxiv = normalizeArxivId(text) ?? normalizeArxivId(/arxiv\.org\/(?:abs|pdf)\/([^\s?#]+)/i.exec(text)?.[0])
  const doi = normalizeDoi(text)
  return { doi, arxiv: arxiv ?? arxivIdFromDoi(doi) }
}

export type PdfTextExtractor = (bytes: Uint8Array) => Promise<string>

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf')
  const pdf = await getDocumentProxy(bytes)
  const { text } = await extractText(pdf, { mergePages: true })
  return text.slice(0, MAX_TEXT_CHARS)
}

export function createScholar(deps: HttpDeps & { config?: ScholarConfig; pdfText?: PdfTextExtractor }) {
  const config = deps.config ?? {}
  const keyed = !!config.openAlexApiKey
  const http = createHttp({
    ...deps,
    intervals: {
      'api.semanticscholar.org': config.semanticScholarApiKey ? 1100 : 3200,
      'api.openalex.org': keyed ? 150 : 1000,
      'export.arxiv.org': 3200,
      'arxiv.org': 3200,
      'api.crossref.org': config.crossrefMailto ? 100 : 300,
      'doi.org': 200,
      ...deps.intervals,
    },
  })
  const pdfText = deps.pdfText ?? extractPdfText
  const enc = encodeURIComponent
  const ua = { 'user-agent': `specsoft-loop/0.1${config.crossrefMailto ? ` (mailto:${config.crossrefMailto})` : ''}` }

  const search = {
    async semanticScholar(query: string, limit: number, signal?: AbortSignal) {
      const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${enc(query)}&limit=${limit}&fields=${S2_FIELDS}`
      const headers: Record<string, string> = { ...ua, ...(config.semanticScholarApiKey ? { 'x-api-key': config.semanticScholarApiKey } : {}) }
      return parseSemanticScholar((await http.json(url, { headers, signal })).data)
    },
    async openAlex(query: string, limit: number, signal?: AbortSignal) {
      const auth = config.openAlexApiKey ? `&api_key=${enc(config.openAlexApiKey)}` : config.openAlexEmail ? `&mailto=${enc(config.openAlexEmail)}` : ''
      const url = `https://api.openalex.org/works?search=${enc(query)}&per-page=${limit}&select=${OPENALEX_SELECT}${auth}`
      return parseOpenAlex((await http.json(url, { headers: ua, signal })).data)
    },
    async arxiv(query: string, limit: number, signal?: AbortSignal) {
      const q = arxivQuery(query)
      if (!q) return []
      const r = await http.request(`https://export.arxiv.org/api/query?search_query=${q}&max_results=${limit}&sortBy=relevance`, { headers: ua, signal })
      return parseArxiv(r.body)
    },
  }

  const providers = [
    { name: 'Semantic Scholar', run: search.semanticScholar },
    { name: 'OpenAlex', run: search.openAlex },
    { name: 'arXiv', run: search.arxiv },
  ] as const

  async function lookupArxiv(id: string, signal?: AbortSignal): Promise<PaperMeta | null> {
    const r = await http.request(`https://export.arxiv.org/api/query?id_list=${enc(id)}`, { headers: ua, signal })
    return parseArxiv(r.body)[0] ?? null
  }

  async function lookupDoi(doi: string, signal?: AbortSignal): Promise<{ paper: PaperMeta; via: 'crossref' | 'doi.org' } | null> {
    const mail = config.crossrefMailto ? `?mailto=${enc(config.crossrefMailto)}` : ''
    const crossref = await http.json(`https://api.crossref.org/works/${enc(doi).replace(/%2F/gi, '/')}${mail}`, { headers: ua, allow404: true, signal })
    const fromCrossref = crossref.data ? parseCrossref(crossref.data) : null
    if (fromCrossref) return { paper: fromCrossref, via: 'crossref' }
    // Not a Crossref DOI (DataCite, for example): ask the DOI resolver itself.
    const csl = await http.json(`https://doi.org/${doi}`, { headers: { ...ua, accept: 'application/vnd.citationstyles.csl+json' }, allow404: true, signal })
    const fromCsl = csl.data ? parseCsl(csl.data) : null
    return fromCsl ? { paper: fromCsl, via: 'doi.org' } : null
  }

  return {
    http,
    search,

    /**
     * Searches every provider. One that is rate-limited or down is reported in `notes` and skipped,
     * so a single outage does not fail the stage.
     */
    async searchAll(query: string, limit = 10, signal?: AbortSignal): Promise<SearchOutcome> {
      const results = await Promise.allSettled(providers.map((p) => p.run(query, limit, signal)))
      const papers: PaperMeta[] = []
      const notes: string[] = []
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') papers.push(...r.value)
        else if (signal?.aborted) throw r.reason
        else notes.push(`${providers[i].name}: ${r.reason instanceof ProviderError ? r.reason.message : String(r.reason?.message ?? r.reason)}`)
      })
      return { papers, notes }
    },

    /**
     * Existence check (planning/05, layer 1). Resolves a DOI or arXiv id to canonical metadata.
     * "unavailable" (the registry could not be reached) is kept apart from "not_found" so an outage
     * never makes a real paper look fabricated.
     */
    async resolve(input: { doi?: string; arxiv?: string }, signal?: AbortSignal): Promise<ResolveResult> {
      const doi = normalizeDoi(input.doi)
      const arxiv = normalizeArxivId(input.arxiv) ?? arxivIdFromDoi(doi)
      if (!doi && !arxiv) return { ok: false, reason: 'invalid', message: 'That is not a DOI or an arXiv id.' }
      try {
        if (arxiv) {
          const paper = await lookupArxiv(arxiv, signal)
          if (paper) return { ok: true, paper, via: 'arxiv' }
          if (!doi || arxivIdFromDoi(doi)) return { ok: false, reason: 'not_found', message: `arXiv has no paper ${arxiv}.` }
        }
        const found = await lookupDoi(doi!, signal)
        if (found) return { ok: true, paper: found.paper, via: found.via }
        return { ok: false, reason: 'not_found', message: `No registry knows the DOI ${doi}.` }
      } catch (error) {
        if (signal?.aborted) throw error
        if (error instanceof ProviderError) return { ok: false, reason: 'unavailable', message: error.message }
        throw error
      }
    },

    /** Adds what a resolver does not give (abstract, open-access link, citations) from OpenAlex and arXiv. Best effort. */
    async enrich(paper: PaperMeta, signal?: AbortSignal): Promise<PaperMeta> {
      let out = paper
      const tryStep = async (fn: () => Promise<PaperMeta | null>) => {
        try {
          const extra = await fn()
          if (extra) out = mergePapers(out, extra)
        } catch (error) {
          if (signal?.aborted) throw error
          // enrichment must never fail the paper
        }
      }
      const doi = normalizeDoi(out.externalIds.doi)
      if (doi && !arxivIdFromDoi(doi)) {
        await tryStep(async () => {
          const auth = config.openAlexApiKey ? `&api_key=${enc(config.openAlexApiKey)}` : config.openAlexEmail ? `&mailto=${enc(config.openAlexEmail)}` : ''
          const r = await http.json(`https://api.openalex.org/works/doi:${doi}?select=${OPENALEX_SELECT}${auth}`, { headers: ua, allow404: true, signal })
          return r.data ? parseOpenAlexWork(r.data as never) : null
        })
      }
      const arxiv = out.externalIds.arxiv
      if (arxiv && !out.abstract) await tryStep(() => lookupArxiv(arxiv, signal))
      return out
    },

    /**
     * The text quotes are checked against: the abstract, plus the full text of an open-access copy
     * when one can be downloaded (arXiv first, then the provider's link). Falls back to the abstract.
     */
    async fetchText(paper: PaperMeta, signal?: AbortSignal): Promise<FullText> {
      const abstract = paper.abstract ?? ''
      const arxiv = normalizeArxivId(paper.externalIds.arxiv) ?? arxivIdFromDoi(paper.externalIds.doi)
      const candidates = [...new Set([arxiv ? `https://arxiv.org/pdf/${arxiv}` : null, paper.oaUrl].filter((u): u is string => !!u && /^https?:/.test(u)))]
      for (const url of candidates) {
        const cacheKey = `TEXT ${url}`
        const hit = await http.cache.get(cacheKey)
        if (hit) return { text: `${abstract}\n\n${hit.body}`.trim(), fullText: true }
        const bytes = await http.bytes(url, { maxBytes: MAX_PDF_BYTES, signal, headers: ua })
        if (!bytes || String.fromCharCode(...bytes.slice(0, 4)) !== '%PDF') continue
        try {
          const text = await pdfText(bytes)
          if (text.length < 500) continue // a scanned PDF without a text layer
          await http.cache.set(cacheKey, { status: 200, body: text }, DEFAULT_TTL_MS * 4)
          return { text: `${abstract}\n\n${text}`.trim(), fullText: true }
        } catch (error) {
          if (signal?.aborted) throw error
        }
      }
      return {
        text: abstract,
        fullText: false,
        note: abstract ? 'Only the abstract was available.' : 'No text was available.',
      }
    },
  }
}

export type Scholar = ReturnType<typeof createScholar>
