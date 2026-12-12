/**
 * HTTP for the scholarly APIs: one rate limiter per host, retries on 429/5xx that respect
 * Retry-After, a response cache (rate limits and reproducibility, planning/05), and timeouts.
 * Everything with side effects is injected so tests run without network or clock.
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

/** The provider answered, but not with data: too many requests, outage, timeout. Not the same as "no such paper". */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'rate_limited' | 'unavailable',
    readonly status?: number,
  ) {
    super(message)
  }
}

export type HttpResult = { status: number; body: string; fromCache: boolean }

export type RequestOptions = {
  headers?: Record<string, string>
  /** Cache time for successful answers. 0 disables caching. */
  ttlMs?: number
  /** 404 is a normal answer for lookups ("no such DOI"); it is returned instead of thrown. */
  allow404?: boolean
  signal?: AbortSignal
}

const DAY = 24 * 60 * 60 * 1000
export const DEFAULT_TTL_MS = 7 * DAY
export const NEGATIVE_TTL_MS = DAY

export function createHttp(deps: HttpDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const maxRetries = deps.maxRetries ?? 2
  const timeoutMs = deps.timeoutMs ?? 25_000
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
    const ttl = options.ttlMs ?? DEFAULT_TTL_MS
    const key = `GET ${url}`
    if (ttl > 0) {
      const hit = await deps.cache.get(key)
      if (hit) return { ...hit, fromCache: true }
    }

    const host = new URL(url).host
    let lastStatus: number | undefined
    for (let attempt = 0; ; attempt++) {
      await waitForSlot(host)
      let res: Response
      try {
        const signals = [AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])]
        res = await deps.fetch(url, { headers: options.headers, signal: AbortSignal.any(signals) })
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (attempt < maxRetries) {
          await sleep(1000 * 2 ** attempt)
          continue
        }
        throw new ProviderError(`${host} did not answer: ${error instanceof Error ? error.message : String(error)}`, 'unavailable')
      }

      lastStatus = res.status
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after'))
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1000 * 2 ** attempt
        if (attempt < maxRetries) {
          await sleep(wait)
          continue
        }
        throw new ProviderError(
          res.status === 429 ? `${host} is rate-limiting requests (HTTP 429)` : `${host} is unavailable (HTTP ${res.status})`,
          res.status === 429 ? 'rate_limited' : 'unavailable',
          res.status,
        )
      }

      const body = await res.text()
      const result = { status: res.status, body }
      if (res.ok && ttl > 0) await deps.cache.set(key, result, ttl)
      else if (res.status === 404 && options.allow404 && ttl > 0) await deps.cache.set(key, result, Math.min(ttl, NEGATIVE_TTL_MS))
      if (res.ok || (res.status === 404 && options.allow404)) return { ...result, fromCache: false }
      throw new ProviderError(`${host} answered HTTP ${res.status}`, 'unavailable', res.status)
    }
    // unreachable: the loop returns or throws
    void lastStatus
  }

  /** Downloads a binary file (a PDF), rate-limited like any request. Returns null when it is missing, not a file, or too large. */
  async function bytes(url: string, options: { maxBytes: number; signal?: AbortSignal; headers?: Record<string, string> }): Promise<Uint8Array | null> {
    await waitForSlot(new URL(url).host)
    try {
      const signals = [AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])]
      const res = await deps.fetch(url, { headers: options.headers, signal: AbortSignal.any(signals), redirect: 'follow' })
      if (!res.ok) return null
      const declared = Number(res.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > options.maxBytes) return null
      const buf = new Uint8Array(await res.arrayBuffer())
      return buf.byteLength <= options.maxBytes ? buf : null
    } catch (error) {
      if (options.signal?.aborted) throw error
      return null
    }
  }

  return {
    request,
    bytes,
    cache: deps.cache,
    async json<T = unknown>(url: string, options?: RequestOptions): Promise<{ status: number; data: T | undefined }> {
      const r = await request(url, options)
      if (r.status === 404) return { status: 404, data: undefined }
      try {
        return { status: r.status, data: JSON.parse(r.body) as T }
      } catch {
        throw new ProviderError(`${new URL(url).host} returned something that is not JSON`, 'unavailable', r.status)
      }
    },
  }
}

export type Http = ReturnType<typeof createHttp>

/** In-memory cache with expiry, for tests and as a fallback. */
export function memoryHttpCache(now: () => number = Date.now): HttpCache & { size(): number } {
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
  }
}
