import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { memoryHttpCache, ProviderError } from '@/lib/web/http'
import { createTavily, EXTRACT_BATCH, MAX_PAGE_CHARS } from '@/lib/web/tavily'

const fixture = (name: string) => readFileSync(`tests/fixtures/web/${name}`, 'utf8')
const reply = (body: string, status = 200) => new Response(body, { status })

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> }

function harness(handler: (sent: Sent) => Response, apiKey?: string) {
  const sent: Sent[] = []
  let t = 1_000_000
  const tavily = createTavily({
    fetch: async (url, init) => {
      const call = { url, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) }
      sent.push(call)
      return handler(call)
    },
    cache: memoryHttpCache(() => t),
    sleep: async (ms) => void (t += ms),
    now: () => t,
    apiKey,
    maxRetries: 0,
  })
  return { tavily, sent, later: (ms: number) => (t += ms) }
}

const DAY = 24 * 60 * 60 * 1000

describe('Tavily search', () => {
  it('asks in the documented shape and reads the recorded answer', async () => {
    const h = harness(() => reply(fixture('search.json')))
    const { hits, notes } = await h.tavily.search('appointment reminder software', { limit: 8 })

    expect(h.sent[0]).toMatchObject({
      url: 'https://api.tavily.com/search',
      body: { query: 'appointment reminder software', max_results: 8, search_depth: 'basic', include_published_date: true },
    })
    expect(notes).toEqual([])
    expect(hits).toEqual([
      { url: 'https://remindly.example/pricing', title: 'Pricing | Remindly', snippet: 'Remindly sends appointment reminders by SMS. Starter costs $29 per month.', publishedAt: '2026-01-12T11:42:42.000Z', score: 0.83 },
      expect.objectContaining({ url: 'https://www.g2.com/products/remindly/reviews', publishedAt: null }),
    ])
  })

  it('uses keyless mode without a key, and the bearer header with one', async () => {
    const keyless = harness(() => reply(fixture('search.json')))
    await keyless.tavily.search('q one', { limit: 1 })
    expect(keyless.sent[0].headers).toMatchObject({ 'x-tavily-access-mode': 'keyless' })
    expect(keyless.sent[0].headers.authorization).toBeUndefined()

    const keyed = harness(() => reply(fixture('search.json')), 'tvly-KEY')
    await keyed.tavily.search('q one', { limit: 1 })
    expect(keyed.sent[0].headers).toMatchObject({ authorization: 'Bearer tvly-KEY' })
    expect(keyed.sent[0].headers['x-tavily-access-mode']).toBeUndefined()
  })

  it('keeps an answer for 7 days', async () => {
    const h = harness(() => reply(fixture('search.json')))
    await h.tavily.search('same query', { limit: 8 })
    h.later(6 * DAY)
    await h.tavily.search('same query', { limit: 8 })
    expect(h.sent).toHaveLength(1)
    h.later(2 * DAY)
    await h.tavily.search('same query', { limit: 8 })
    expect(h.sent).toHaveLength(2)
  })

  it('reports a failed query in the notes instead of throwing', async () => {
    const h = harness(() => reply('limit', 432))
    expect(await h.tavily.search('anything', { limit: 8 })).toEqual({ hits: [], notes: ['The usage limit of api.tavily.com is used up (HTTP 432)'] })
  })
})

describe('Tavily extract', () => {
  const PRICING = 'https://remindly.example/pricing'
  const GONE = 'https://gone.example/page'

  it('asks for plain text and lists the pages that failed, although the answer is 200', async () => {
    const h = harness(() => reply(fixture('extract.json')))
    const { pages, failed } = await h.tavily.readPages([PRICING, GONE])

    expect(h.sent[0]).toMatchObject({ url: 'https://api.tavily.com/extract', body: { urls: [PRICING, GONE], extract_depth: 'basic', format: 'text' } })
    expect(pages).toEqual([{ url: PRICING, title: 'Pricing | Remindly', text: 'Remindly pricing. Starter costs $29 per month and includes 500 text messages.' }])
    expect(failed).toEqual([{ url: GONE, reason: 'Failed to fetch url' }])
  })

  it('caches each page text for 7 days, and asks only for the others', async () => {
    const h = harness(() => reply(fixture('extract.json')))
    await h.tavily.readPages([PRICING])
    const again = await h.tavily.readPages([PRICING, GONE])
    expect(again.pages).toHaveLength(1)
    expect(h.sent.map((s) => s.body.urls)).toEqual([[PRICING], [GONE]])
    h.later(8 * DAY)
    await h.tavily.readPages([PRICING])
    expect(h.sent).toHaveLength(3)
  })

  it('reads at most 20 addresses per call and cuts very long pages', async () => {
    const h = harness((s) => reply(JSON.stringify({ results: (s.body.urls as string[]).map((url) => ({ url, raw_content: 'x'.repeat(MAX_PAGE_CHARS + 500) })), failed_results: [] })))
    const urls = Array.from({ length: EXTRACT_BATCH + 3 }, (_, i) => `https://a.example/${i}`)
    const { pages } = await h.tavily.readPages(urls)
    expect(h.sent.map((s) => (s.body.urls as string[]).length)).toEqual([20, 3])
    expect(pages).toHaveLength(23)
    expect(pages[0].text).toHaveLength(MAX_PAGE_CHARS)
  })

  it('throws when the provider cannot be asked: that says nothing about the page', async () => {
    const h = harness(() => reply('down', 503))
    await expect(h.tavily.readPages([PRICING])).rejects.toBeInstanceOf(ProviderError)
  })

  it('treats an unexpected shape as a provider failure', async () => {
    const h = harness(() => reply('{"detail":"nope"}'))
    await expect(h.tavily.readPages([PRICING])).rejects.toMatchObject({ kind: 'unavailable' })
  })
})
