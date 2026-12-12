import { z } from 'zod'
import type { PageHit, PageText } from '@/domain/web-page'
import { createHttp, DEFAULT_TTL_MS, ProviderError, type HttpDeps } from './http'
import type { WebPort } from './index'

/**
 * Tavily Search + Extract (planning/02-architecture.md, "Web research provider"). Without a key the
 * keyless mode is used: the same answers at a lower rate limit.
 */

const BASE = 'https://api.tavily.com'
const MAX_RESULTS = 20
/** Extract takes at most 20 addresses per call. */
export const EXTRACT_BATCH = 20
/** Longer pages are cut: the quote check scans the whole text once per quote. */
export const MAX_PAGE_CHARS = 100_000

const SearchResponse = z.object({
  results: z.array(
    z.object({
      title: z.string().nullish(),
      url: z.string(),
      content: z.string().nullish(),
      score: z.number().nullish(),
      published_date: z.string().nullish(),
    }),
  ),
})

const ExtractResponse = z.object({
  results: z.array(z.object({ url: z.string(), title: z.string().nullish(), raw_content: z.string().nullish() })),
  failed_results: z.array(z.object({ url: z.string(), error: z.string().nullish() })).default([]),
})

/** `published_date` is a string such as `Mon, 12 Jan 2026 11:42:42 GMT`, or null. */
function isoDate(value: string | null | undefined): string | null {
  const time = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new ProviderError('api.tavily.com answered in an unexpected shape', 'unavailable')
  return parsed.data
}

export function createTavily(deps: HttpDeps & { apiKey?: string }): WebPort {
  // A short rate limit is worth waiting out (1 + 2 + 4 + 8 s): a lost search leaves a gap in the table.
  const http = createHttp({ ...deps, maxRetries: deps.maxRetries ?? 4, intervals: { 'api.tavily.com': 300, ...deps.intervals } })
  const headers: Record<string, string> = deps.apiKey ? { authorization: `Bearer ${deps.apiKey}` } : { 'x-tavily-access-mode': 'keyless' }
  const pageKey = (url: string) => `PAGE ${url}`

  return {
    async search(query, { limit, signal }) {
      try {
        const data = await http.json(`${BASE}/search`, {
          method: 'POST',
          headers,
          body: { query, max_results: Math.min(limit, MAX_RESULTS), search_depth: 'basic', include_published_date: true },
          signal,
        })
        const hits: PageHit[] = parse(SearchResponse, data).results.map((r) => ({
          url: r.url,
          title: r.title?.trim() || r.url,
          snippet: r.content?.trim() ?? '',
          publishedAt: isoDate(r.published_date),
          score: r.score ?? 0,
        }))
        return { hits, notes: [] }
      } catch (error) {
        // One failed query must not stop the others; the caller reports the note.
        if (error instanceof ProviderError) return { hits: [], notes: [error.message] }
        throw error
      }
    },

    /** Page texts are cached one by one, so a page read today is not paid for again this week. */
    async readPages(urls, options = {}) {
      const unique = [...new Set(urls)]
      const pages: PageText[] = []
      const failed: { url: string; reason: string }[] = []
      const missing: string[] = []
      for (const url of unique) {
        const hit = await deps.cache.get(pageKey(url))
        if (hit) pages.push(JSON.parse(hit.body) as PageText)
        else missing.push(url)
      }
      for (let i = 0; i < missing.length; i += EXTRACT_BATCH) {
        const batch = missing.slice(i, i + EXTRACT_BATCH)
        const data = parse(
          ExtractResponse,
          await http.json(`${BASE}/extract`, {
            method: 'POST',
            headers,
            body: { urls: batch, extract_depth: 'basic', format: 'text' },
            ttlMs: 0,
            signal: options.signal,
          }),
        )
        // Extract answers 200 even when a page fails: look in `failed_results`.
        for (const url of batch) {
          const found = data.results.find((r) => r.url === url)
          const text = found?.raw_content?.trim()
          if (found && text) {
            const page: PageText = { url, title: found.title?.trim() ?? '', text: text.slice(0, MAX_PAGE_CHARS) }
            await deps.cache.set(pageKey(url), { status: 200, body: JSON.stringify(page) }, DEFAULT_TTL_MS)
            pages.push(page)
          } else {
            const error = data.failed_results.find((r) => r.url === url)?.error
            failed.push({ url, reason: found ? 'The page has no text.' : (error ?? 'The provider did not return the page.') })
          }
        }
      }
      return { pages, failed }
    },
  }
}
