import { describe, expect, it } from 'vitest'
import { createHttp, memoryHttpCache, ProviderError } from '@/lib/web/http'

const reply = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers })

/** A fake network with a virtual clock: sleeping advances time instead of waiting. */
function harness(handler: (url: string, n: number) => Response | Promise<Response>) {
  let t = 1_000_000
  const calls: { url: string; init?: RequestInit }[] = []
  const sleeps: number[] = []
  const cache = memoryHttpCache(() => t)
  const deps = {
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return handler(url, calls.length)
    },
    cache,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      t += ms
    },
    now: () => t,
  }
  return { deps, calls, sleeps, cache }
}

describe('http layer', () => {
  it('spaces requests to one host by its minimum interval, even when they are made at once', async () => {
    // Frozen clock: three callers arriving together are given slots 0, 1 and 2 intervals from now.
    const sleeps: number[] = []
    const http = createHttp({
      fetch: async () => reply('{}'),
      cache: memoryHttpCache(),
      now: () => 5_000,
      sleep: async (ms) => void sleeps.push(ms),
      intervals: { 'api.example.org': 1000 },
    })
    await Promise.all([1, 2, 3].map((i) => http.request(`https://api.example.org/x?i=${i}`)))
    expect(sleeps.sort((x, y) => x - y)).toEqual([1000, 2000])
  })

  it('does not limit hosts without an interval', async () => {
    const h = harness(() => reply('{}'))
    const http = createHttp({ ...h.deps, intervals: { 'api.example.org': 1000 } })
    await Promise.all([1, 2].map((i) => http.request(`https://other.example.org/x?i=${i}`)))
    expect(h.sleeps).toEqual([])
  })

  it('retries on 429 after Retry-After, then succeeds', async () => {
    const h = harness((_u, n) => (n === 1 ? reply('slow down', 429, { 'retry-after': '3' }) : reply('{"ok":true}')))
    expect(await createHttp(h.deps).json('https://a.example.org/x')).toEqual({ ok: true })
    expect(h.sleeps).toEqual([3000])
  })

  it('gives up after the retries and reports a rate limit', async () => {
    const h = harness(() => reply('no', 429))
    await expect(createHttp({ ...h.deps, maxRetries: 2 }).request('https://a.example.org/x')).rejects.toMatchObject({ kind: 'rate_limited', status: 429 })
    expect(h.calls).toHaveLength(3)
  })

  it('caches successful answers, so the second call makes no request', async () => {
    const h = harness(() => reply('{"n":1}'))
    const http = createHttp(h.deps)
    await http.request('https://a.example.org/x')
    const again = await http.request('https://a.example.org/x')
    expect(again.fromCache).toBe(true)
    expect(h.calls).toHaveLength(1)
  })

  it('treats a network failure as "unavailable"', async () => {
    const h = harness(() => {
      throw new TypeError('fetch failed')
    })
    await expect(createHttp({ ...h.deps, maxRetries: 0 }).request('https://a.example.org/x')).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it('throws on any other error status, and does not cache it', async () => {
    const h = harness(() => reply('nope', 404))
    await expect(createHttp(h.deps).request('https://a.example.org/y')).rejects.toBeInstanceOf(ProviderError)
    expect(h.cache.size()).toBe(0)
  })

  it('sends a JSON body by POST and caches by method, address and body', async () => {
    const h = harness((_u, n) => reply(`{"n":${n}}`))
    const http = createHttp(h.deps)
    const post = (body: unknown) => http.json('https://a.example.org/search', { method: 'POST', body })

    expect(await post({ q: 'one' })).toEqual({ n: 1 })
    expect(await post({ q: 'one' })).toEqual({ n: 1 })
    expect(await post({ q: 'two' })).toEqual({ n: 2 })

    expect(h.calls).toHaveLength(2)
    expect(h.calls[0].init).toMatchObject({ method: 'POST', body: '{"q":"one"}', headers: { 'content-type': 'application/json' } })
  })

  it('never puts a header into a cache key', async () => {
    const h = harness(() => reply('{}'))
    await createHttp(h.deps).request('https://a.example.org/search', { method: 'POST', body: { q: 'x' }, headers: { authorization: 'Bearer SECRET' } })
    expect(h.cache.keys().join()).not.toContain('SECRET')
  })

  it.each([
    [401, 'auth'],
    [432, 'quota'],
    [433, 'quota'],
  ])('reports HTTP %i as "%s" without retrying', async (status, kind) => {
    const h = harness(() => reply('no', status))
    await expect(createHttp(h.deps).request('https://a.example.org/x')).rejects.toMatchObject({ kind, status })
    expect(h.calls).toHaveLength(1)
  })
})
