import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { abstractFromInvertedIndex, parseArxiv, parseCrossref, parseCsl, parseOpenAlex, parseSemanticScholar } from '@/lib/scholar/parse'

const fixture = (name: string) => readFileSync(`tests/fixtures/scholar/${name}`, 'utf8')

// The OpenAlex, arXiv, Crossref and doi.org fixtures are real responses saved on 2026-12-12.
describe('OpenAlex', () => {
  const papers = parseOpenAlex(JSON.parse(fixture('openalex-search.json')))

  it('parses real search results into papers with ids, venue and open-access link', () => {
    expect(papers.length).toBeGreaterThan(0)
    const opro = papers.find((p) => p.title === 'Large Language Models as Optimizers')!
    expect(opro).toBeDefined()
    expect(opro.externalIds).toMatchObject({ openalex: 'W4386554921', doi: '10.48550/arxiv.2309.03409', arxiv: '2309.03409' })
    expect(opro).toMatchObject({ year: 2024, venueType: 'conference', retracted: false, providers: ['openalex'] })
    expect(opro.citationCount).toBeGreaterThan(1000)
    expect(opro.authors[0]).toBe('Chengrun Yang')
    expect(opro.oaUrl).toMatch(/^https:\/\//)
    expect(opro.abstract).toContain('Optimization')
  })

  it('rebuilds an abstract from the inverted index in word order', () => {
    expect(abstractFromInvertedIndex({ world: [1], hello: [0], again: [2, 3] })).toBe('hello world again again')
    expect(abstractFromInvertedIndex(null)).toBeNull()
  })

  it('ignores records without a title and bad payloads', () => {
    expect(parseOpenAlex({ results: [{ id: 'x' }, { title: 'Real one', id: 'https://openalex.org/W1' }] })).toHaveLength(1)
    expect(parseOpenAlex(undefined)).toEqual([])
    expect(parseOpenAlex({ results: 'nope' })).toEqual([])
  })

  it('reads the retraction flag', () => {
    const [p] = parseOpenAlex({ results: [{ title: 'Retracted paper', is_retracted: true }] })
    expect(p.retracted).toBe(true)
  })
})

describe('arXiv', () => {
  it('parses an id lookup (real response)', () => {
    const papers = parseArxiv(fixture('arxiv-id-list.xml'))
    expect(papers).toHaveLength(2)
    const opro = papers[0]
    expect(opro).toMatchObject({ title: 'Large Language Models as Optimizers', year: 2023, venueType: 'preprint', providers: ['arxiv'] })
    expect(opro.externalIds.arxiv).toBe('2309.03409') // version suffix removed
    expect(opro.authors.slice(0, 2)).toEqual(['Chengrun Yang', 'Xuezhi Wang'])
    expect(opro.abstract).toMatch(/^Optimization is ubiquitous\./)
    expect(opro.abstract).not.toMatch(/\n/)
    expect(opro.oaUrl).toBe('https://arxiv.org/pdf/2309.03409')
  })

  it('parses a search result list (real response)', () => {
    const papers = parseArxiv(fixture('arxiv-search.xml'))
    expect(papers.length).toBeGreaterThan(0)
    expect(papers.every((p) => p.title && p.externalIds.arxiv && p.abstract)).toBe(true)
  })

  it('treats arXiv\'s error entry for an unknown id as "no paper"', () => {
    const xml = `<feed><entry><id>http://arxiv.org/api/errors#incorrect_id_format_for_1234</id><title>Error</title><summary>incorrect id format</summary></entry></feed>`
    expect(parseArxiv(xml)).toEqual([])
  })

  it('decodes XML entities in titles', () => {
    const xml = `<feed><entry><id>http://arxiv.org/abs/2301.00001v1</id><title>Cats &amp; Dogs: a &lt;study&gt;</title><published>2023-01-01T00:00:00Z</published><summary>x</summary><author><name>A B</name></author></entry></feed>`
    expect(parseArxiv(xml)[0].title).toBe('Cats & Dogs: a <study>')
  })
})

describe('Crossref and doi.org', () => {
  it('parses a real Crossref work', () => {
    const p = parseCrossref(JSON.parse(fixture('crossref-work.json')))!
    expect(p).toMatchObject({ title: 'Deep learning', year: 2015, venue: 'Nature', venueType: 'journal', providers: ['crossref'] })
    expect(p.externalIds.doi).toBe('10.1038/nature14539')
    expect(p.authors[0]).toBe('Yann LeCun')
    expect(p.citationCount).toBeGreaterThan(10000)
  })

  it('reads a retraction from "updated-by"', () => {
    const p = parseCrossref({ message: { DOI: '10.1/x', title: ['T'], 'updated-by': [{ type: 'retraction' }] } })!
    expect(p.retracted).toBe(true)
  })

  it('maps preprints (posted-content) and strips JATS tags from abstracts', () => {
    const p = parseCrossref({ message: { DOI: '10.1/x', title: ['T'], type: 'posted-content', abstract: '<jats:p>Abstract We study things.</jats:p>' } })!
    expect(p.venueType).toBe('preprint')
    expect(p.abstract).toBe('We study things.')
  })

  it('parses the doi.org answer for an arXiv (DataCite) DOI (real response)', () => {
    const p = parseCsl(JSON.parse(fixture('doi-csl.json')))!
    expect(p.title).toBe('Large Language Models as Optimizers')
    expect(p.externalIds).toMatchObject({ doi: '10.48550/arxiv.2309.03409', arxiv: '2309.03409' })
    expect(p.authors[0]).toBe('Chengrun Yang')
    expect(p.venueType).toBe('preprint')
  })

  it('returns null for an empty message', () => {
    expect(parseCrossref({})).toBeNull()
    expect(parseCsl({})).toBeNull()
  })
})

describe('Semantic Scholar', () => {
  // Hand-written in the documented shape of /graph/v1/paper/search (the live API was rate-limiting anonymous calls).
  const body = {
    total: 2,
    data: [
      {
        paperId: 'abc123',
        title: 'Large Language Models as Optimizers',
        abstract: 'Optimization is ubiquitous.',
        year: 2023,
        venue: 'International Conference on Learning Representations',
        publicationTypes: ['Conference'],
        externalIds: { DOI: '10.48550/arXiv.2309.03409', ArXiv: '2309.03409' },
        citationCount: 1800,
        openAccessPdf: { url: 'https://arxiv.org/pdf/2309.03409.pdf' },
        authors: [{ authorId: '1', name: 'Chengrun Yang' }],
      },
      { paperId: 'def', title: 'A preprint only', venue: 'arXiv.org', publicationTypes: null, externalIds: { ArXiv: '2401.00001' }, authors: [] },
      { paperId: 'ghi', title: null },
    ],
  }

  it('parses papers, ids, venue types and drops records without a title', () => {
    const papers = parseSemanticScholar(body)
    expect(papers).toHaveLength(2)
    expect(papers[0]).toMatchObject({ venueType: 'conference', citationCount: 1800, providers: ['semantic-scholar'], oaUrl: 'https://arxiv.org/pdf/2309.03409.pdf' })
    expect(papers[0].externalIds).toEqual({ s2: 'abc123', doi: '10.48550/arxiv.2309.03409', arxiv: '2309.03409' })
    expect(papers[1].venueType).toBe('preprint')
    expect(parseSemanticScholar({ data: null })).toEqual([])
  })
})
