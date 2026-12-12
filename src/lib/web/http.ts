import { createHash } from 'node:crypto'

/**
 * HTTP for the web-research provider (planning/02-architecture.md, "Web research provider"): one rate
 * limiter per host, retries on 429/5xx that respect Retry-After, a response cache (rate limits and
 * reproducibility) and timeouts. Everything with side effects is injected so tests run without
 * network or clock.
 */

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export type HttpCache = {
  get(key: string): Promise<{ status: number; body: string } | undefined>
  set(key: string, value: { status: number; body: string }, ttlMs: number): Promise<void>
}

export type HttpDeps = {
  fetch: Fetcher
  cache: HttpCache
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Minimum gap between two requests to a host (ms). Unlisted hosts are not limited. */
  intervals?: Record<string, number>
  maxRetries?: number
  timeoutMs?: number
}

/**
 * The provider answered, but not with data. `quota`: the plan's limit is used up, `auth`: the key was
 * refused. Neither gets better by retrying. None of these says anything about the page asked for.
 */
export type ProviderErrorKind = 'rate_limited' | 'unavailable' | 'quota' | 'auth'

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
    readonly status?: number,
  ) {
    super(message)
  }
}

export type HttpResult = { status: number; body: string; fromCache: boolean }

export type RequestOptions = {
  method?: 'GET' | 'POST'
  /** Sent as JSON. It is part of the cache key (as a hash); headers never are. */
  body?: unknown
  headers?: Record<string, string>
  /** Cache time for successful answers. 0 disables caching. */
  ttlMs?: number
  signal?: AbortSignal
}

const DAY = 24 * 60 * 60 * 1000
export const DEFAULT_TTL_MS = 7 * DAY

export function createHttp(deps: HttpDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const maxRetries = deps.maxRetries ?? 2
  const timeoutMs = deps.timeoutMs ?? 60_000
  /** When the next request to each host may start. Reserved synchronously, so concurrent callers queue up in order. */
  const nextSlot = new Map<string, number>()

  async function waitForSlot(host: string) {
    const gap = deps.intervals?.[host] ?? 0
    if (!gap) return
    const at = Math.max(now(), nextSlot.get(host) ?? 0)
    nextSlot.set(host, at + gap)
    const wait = at - now()
    if (wait > 0) await sleep(wait)
  }

  async function request(url: string, options: RequestOptions = {}): Promise<HttpResult> {
    const method = options.method ?? 'GET'
    const body = options.body === undefined ? undefined : JSON.stringify(options.body)
    const ttl = options.ttlMs ?? DEFAULT_TTL_MS
    const key = `${method} ${url}${body === undefined ? '' : ` ${createHash('sha256').update(body).digest('hex')}`}`
    if (ttl > 0) {
      const hit = await deps.cache.get(key)
      if (hit) return { ...hit, fromCache: true }
    }

    const host = new URL(url).host
    const headers = body === undefined ? options.headers : { 'content-type': 'application/json', ...options.headers }
    for (let attempt = 0; ; attempt++) {
      await waitForSlot(host)
      let res: Response
      let text: string
      try {
        const signals = [AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])]
        res = await deps.fetch(url, { method, headers, body, signal: AbortSignal.any(signals) })
        text = await res.text()
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (attempt < maxRetries) {
          await sleep(1000 * 2 ** attempt)
          continue
        }
        throw new ProviderError(`${host} did not answer: ${error instanceof Error ? error.message : String(error)}`, 'unavailable')
      }

      const status = res.status
      if (status === 401) throw new ProviderError(`${host} refused the API key (HTTP 401)`, 'auth', status)
      if (status === 432 || status === 433) throw new ProviderError(`The usage limit of ${host} is used up (HTTP ${status})`, 'quota', status)
      if (status === 429 || status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after'))
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1000 * 2 ** attempt
        if (attempt < maxRetries) {
          await sleep(wait)
          continue
        }
        throw new ProviderError(
          status === 429 ? `${host} is rate-limiting requests (HTTP 429)` : `${host} is unavailable (HTTP ${status})`,
          status === 429 ? 'rate_limited' : 'unavailable',
          status,
        )
      }
      if (!res.ok) throw new ProviderError(`${host} answered HTTP ${status}`, 'unavailable', status)

      const result = { status, body: text }
      if (ttl > 0) await deps.cache.set(key, result, ttl)
      return { ...result, fromCache: false }
    }
  }

  return {
    request,
    cache: deps.cache,
    async json<T = unknown>(url: string, options?: RequestOptions): Promise<T> {
      const r = await request(url, options)
      try {
        return JSON.parse(r.body) as T
      } catch {
        throw new ProviderError(`${new URL(url).host} returned something that is not JSON`, 'unavailable', r.status)
      }
    },
  }
}

export type Http = ReturnType<typeof createHttp>

/** In-memory cache with expiry, for tests and as a fallback. */
export function memoryHttpCache(now: () => number = Date.now): HttpCache & { size(): number; keys(): string[] } {
  const store = new Map<string, { value: { status: number; body: string }; until: number }>()
  return {
    async get(key) {
      const hit = store.get(key)
      return hit && hit.until > now() ? hit.value : undefined
    },
    async set(key, value, ttlMs) {
      store.set(key, { value, until: now() + ttlMs })
    },
    size: () => store.size,
    keys: () => [...store.keys()],
  }
}
