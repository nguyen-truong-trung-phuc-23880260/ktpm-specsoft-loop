import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { arxivQuery, createScholar, parseIdentifier } from '@/lib/scholar/client'
import { createHttp, memoryHttpCache, ProviderError } from '@/lib/scholar/http'

const fixture = (name: string) => readFileSync(`tests/fixtures/scholar/${name}`, 'utf8')
const reply = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers })

/** A fake network with a virtual clock: sleeping advances time instead of waiting. */
function harness(handler: (url: string, n: number) => Response | Promise<Response>, config = {}) {
  let t = 1_000_000
  const calls: { url: string; at: number }[] = []
  const sleeps: number[] = []
  const deps = {
    fetch: async (url: string) => {
      calls.push({ url, at: t })
      return handler(url, calls.length)
    },
    cache: memoryHttpCache(() => t),
    sleep: async (ms: number) => {
      sleeps.push(ms)
      t += ms
    },
    now: () => t,
  }
  return { deps, calls, sleeps, scholar: createScholar({ ...deps, config }) }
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
    const http = createHttp(h.deps)
    expect((await http.json('https://a.example.org/x')).data).toEqual({ ok: true })
    expect(h.sleeps).toEqual([3000])
  })

  it('gives up after the retries and reports a rate limit, not "not found"', async () => {
    const h = harness(() => reply('no', 429))
    const http = createHttp({ ...h.deps, maxRetries: 2 })
    await expect(http.request('https://a.example.org/x')).rejects.toMatchObject({ kind: 'rate_limited', status: 429 })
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

  it('returns a 404 when the caller allows it (and caches it briefly), and throws otherwise', async () => {
    const h = harness(() => reply('nope', 404))
    const http = createHttp(h.deps)
    expect(await http.json('https://a.example.org/x', { allow404: true })).toEqual({ status: 404, data: undefined })
    await http.json('https://a.example.org/x', { allow404: true })
    expect(h.calls).toHaveLength(1)
    await expect(http.request('https://a.example.org/y')).rejects.toBeInstanceOf(ProviderError)
  })

  it('treats a network failure as "unavailable"', async () => {
    const h = harness(() => {
      throw new TypeError('fetch failed')
    })
    await expect(createHttp({ ...h.deps, maxRetries: 0 }).request('https://a.example.org/x')).rejects.toMatchObject({ kind: 'unavailable' })
  })
})

describe('identifiers and queries', () => {
  it('pulls a DOI or arXiv id out of whatever was pasted', () => {
    expect(parseIdentifier('https://doi.org/10.1038/nature14539')).toEqual({ doi: '10.1038/nature14539', arxiv: undefined })
    expect(parseIdentifier('arXiv:2309.03409v2')).toMatchObject({ arxiv: '2309.03409' })
    expect(parseIdentifier('https://arxiv.org/abs/2309.03409')).toMatchObject({ arxiv: '2309.03409' })
    expect(parseIdentifier('10.48550/arXiv.2309.03409')).toMatchObject({ doi: '10.48550/arxiv.2309.03409', arxiv: '2309.03409' })
    expect(parseIdentifier('hello')).toEqual({ doi: undefined, arxiv: undefined })
  })

  it('builds an arXiv query from the five most telling words', () => {
    expect(arxivQuery('automatic prompt optimization for reducing hallucination in LLM extraction')).toBe(
      'all:automatic+AND+all:prompt+AND+all:optimization+AND+all:reducing+AND+all:hallucination',
    )
    expect(arxivQuery('the of and')).toBe('')
  })
})

describe('resolve (existence check)', () => {
  it('resolves a real arXiv id', async () => {
    const h = harness(() => reply(fixture('arxiv-id-list.xml')))
    const r = await h.scholar.resolve({ arxiv: '2309.03409' })
    expect(r).toMatchObject({ ok: true, via: 'arxiv', paper: { title: 'Large Language Models as Optimizers' } })
  })

  it('resolves a Crossref DOI', async () => {
    const h = harness(() => reply(fixture('crossref-work.json')))
    expect(await h.scholar.resolve({ doi: 'https://doi.org/10.1038/nature14539' })).toMatchObject({ ok: true, via: 'crossref', paper: { title: 'Deep learning' } })
  })

  it('falls back to doi.org for a DOI Crossref does not know (DataCite)', async () => {
    const h = harness((url) => (url.includes('crossref.org') ? reply('Resource not found.', 404) : reply(fixture('doi-csl.json'))))
    expect(await h.scholar.resolve({ doi: '10.5281/zenodo.1' })).toMatchObject({ ok: true, via: 'doi.org' })
  })

  it('REJECTS a fabricated DOI: no registry knows it', async () => {
    const h = harness(() => reply('Resource not found.', 404))
    const r = await h.scholar.resolve({ doi: '10.9999/this-doi-does-not-exist-12345' })
    expect(r).toMatchObject({ ok: false, reason: 'not_found' })
    expect(h.calls.map((c) => new URL(c.url).host)).toEqual(['api.crossref.org', 'doi.org']) // both registries were asked
  })

  it('REJECTS a fabricated arXiv id (arXiv answers with an error entry)', async () => {
    const h = harness(() => reply(`<feed><entry><id>http://arxiv.org/api/errors#bad</id><title>Error</title><summary>x</summary></entry></feed>`))
    expect(await h.scholar.resolve({ arxiv: '9999.99999' })).toMatchObject({ ok: false, reason: 'not_found' })
  })

  it('does not call a real paper fabricated when the registry is down: that is "unavailable"', async () => {
    const h = harness(() => reply('maintenance', 503))
    const scholar = createScholar({ ...h.deps, maxRetries: 0 })
    expect(await scholar.resolve({ doi: '10.1038/nature14539' })).toMatchObject({ ok: false, reason: 'unavailable' })
  })

  it('rejects text that is not an identifier without any request', async () => {
    const h = harness(() => reply(''))
    expect(await h.scholar.resolve({ doi: 'not-a-doi' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(h.calls).toHaveLength(0)
  })
})

describe('searchAll', () => {
  it('merges providers and reports the one that is rate-limited instead of failing', async () => {
    const h = harness((url) => {
      if (url.includes('semanticscholar')) return reply('{"message":"Too Many Requests"}', 429)
      if (url.includes('openalex')) return reply(fixture('openalex-search.json'))
      return reply(fixture('arxiv-search.xml'))
    })
    const scholar = createScholar({ ...h.deps, maxRetries: 0 })
    const { papers, notes } = await scholar.searchAll('large language models as optimizers', 5)
    expect(papers.length).toBeGreaterThan(2)
    expect(new Set(papers.flatMap((p) => p.providers))).toEqual(new Set(['openalex', 'arxiv']))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatch(/^Semantic Scholar: .*rate-limiting/)
  })

  it('sends the API key to Semantic Scholar, and the key or e-mail to OpenAlex', async () => {
    const seen: { url: string; headers?: HeadersInit }[] = []
    const h = harness(() => reply('{}'))
    const scholar = createScholar({
      ...h.deps,
      fetch: async (url, init) => {
        seen.push({ url, headers: init?.headers })
        return reply('{}')
      },
      config: { semanticScholarApiKey: 'S2KEY', openAlexApiKey: 'OAKEY' },
    })
    await scholar.search.semanticScholar('q', 3)
    await scholar.search.openAlex('q', 3)
    expect((seen[0].headers as Record<string, string>)['x-api-key']).toBe('S2KEY')
    expect(seen[1].url).toContain('api_key=OAKEY')
  })
})

describe('fetchText', () => {
  const paper = { ...parseOne(), abstract: 'Optimization is ubiquitous. We propose OPRO.', oaUrl: null }
  function parseOne() {
    return {
      externalIds: { arxiv: '2309.03409' },
      title: 'OPRO',
      authors: [],
      year: 2023,
      venue: null,
      venueType: 'preprint' as const,
      citationCount: null,
      abstract: null as string | null,
      oaUrl: null as string | null,
      retracted: false,
      providers: [],
    }
  }
  const pdf = () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]), { status: 200, headers: { 'content-type': 'application/pdf' } })

  it('returns the abstract plus the full text of the arXiv PDF, and caches the extracted text', async () => {
    let extractions = 0
    const h = harness(() => pdf())
    const scholar = createScholar({
      ...h.deps,
      pdfText: async () => {
        extractions++
        return 'Limitations. '.padEnd(600, 'x')
      },
    })
    const first = await scholar.fetchText(paper)
    expect(first.fullText).toBe(true)
    expect(first.text).toContain('Optimization is ubiquitous.')
    expect(first.text).toContain('Limitations.')
    await scholar.fetchText(paper)
    expect(extractions).toBe(1)
    expect(h.calls).toHaveLength(1)
  })

  it('falls back to the abstract when the download fails, is not a PDF, or has no text layer', async () => {
    for (const handler of [() => reply('no', 404), () => reply('<html>login</html>'), () => pdf()]) {
      const h = harness(handler)
      const scholar = createScholar({ ...h.deps, pdfText: async () => 'too short' })
      const out = await scholar.fetchText(paper)
      expect(out).toMatchObject({ fullText: false, text: paper.abstract, note: 'Only the abstract was available.' })
    }
  })
})
