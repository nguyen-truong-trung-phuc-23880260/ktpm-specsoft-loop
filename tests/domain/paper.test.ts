import { describe, expect, it } from 'vitest'
import { arxivIdFromDoi, dedupePapers, mergePapers, normalizeArxivId, normalizeDoi, normalizeTitle, shortCitation, type PaperMeta } from '@/domain/paper'

const paper = (over: Partial<PaperMeta> = {}): PaperMeta => ({
  externalIds: {},
  title: 'Large Language Models as Optimizers',
  authors: ['Chengrun Yang', 'Xuezhi Wang'],
  year: 2023,
  venue: null,
  venueType: 'unknown',
  citationCount: null,
  abstract: null,
  oaUrl: null,
  retracted: false,
  providers: [],
  ...over,
})

describe('identifiers', () => {
  it('normalizes DOIs from URLs and mixed case', () => {
    expect(normalizeDoi('https://doi.org/10.1038/NATURE14539')).toBe('10.1038/nature14539')
    expect(normalizeDoi('doi: 10.1000/abc.def.')).toBe('10.1000/abc.def')
    expect(normalizeDoi('not a doi')).toBeUndefined()
    expect(normalizeDoi(undefined)).toBeUndefined()
  })
  it('normalizes arXiv ids from urls, prefixes and versions', () => {
    for (const s of ['arXiv:2309.03409v3', 'https://arxiv.org/abs/2309.03409v1', 'https://arxiv.org/pdf/2309.03409.pdf', '2309.03409']) {
      expect(normalizeArxivId(s)).toBe('2309.03409')
    }
    expect(normalizeArxivId('cs/0112017')).toBe('cs/0112017')
    expect(normalizeArxivId('hello')).toBeUndefined()
    expect(arxivIdFromDoi('10.48550/arxiv.2309.03409')).toBe('2309.03409')
    expect(arxivIdFromDoi('10.1038/nature14539')).toBeUndefined()
  })
  it('titles compare ignoring case, punctuation and accents', () => {
    expect(normalizeTitle('Self-Refine: Iterative Refinement…')).toBe(normalizeTitle('self refine iterative refinement'))
    expect(normalizeTitle('Café')).toBe('cafe')
  })
})

describe('dedupePapers', () => {
  it('merges records of one paper found through different keys, transitively', () => {
    const merged = dedupePapers([
      paper({ externalIds: { arxiv: '2309.03409' }, abstract: 'short', providers: ['arxiv'], venueType: 'preprint' }),
      paper({ externalIds: { doi: '10.48550/arXiv.2309.03409', openalex: 'W1' }, title: 'Large language models as optimizers.', providers: ['openalex'], citationCount: 2197, venueType: 'conference', venue: 'ICLR', abstract: 'a much longer abstract' }),
      paper({ externalIds: { s2: 'abc' }, providers: ['s2'], citationCount: 10 }),
      paper({ externalIds: { doi: '10.1000/other' }, title: 'Something else entirely, a different paper' }),
    ])
    expect(merged).toHaveLength(2)
    const opro = merged[0]
    expect(opro.externalIds).toMatchObject({ arxiv: '2309.03409', openalex: 'W1', s2: 'abc' })
    expect(opro).toMatchObject({ venueType: 'conference', venue: 'ICLR', citationCount: 2197, abstract: 'a much longer abstract' })
    expect(opro.providers.sort()).toEqual(['arxiv', 'openalex', 's2'])
  })

  it('does not merge different papers that merely have short or empty titles', () => {
    expect(dedupePapers([paper({ title: 'Ideas' }), paper({ title: 'Ideas', externalIds: { doi: '10.1/x' } })])).toHaveLength(2)
  })

  it('prefers a published DOI over the arXiv DataCite DOI', () => {
    const m = mergePapers(paper({ externalIds: { doi: '10.48550/arxiv.2309.03409' } }), paper({ externalIds: { doi: '10.1000/published' } }))
    expect(m.externalIds.doi).toBe('10.1000/published')
    expect(m.externalIds.arxiv).toBe('2309.03409')
  })

  it('shortCitation formats one, two and many authors', () => {
    expect(shortCitation({ authors: ['Chengrun Yang'], year: 2024 })).toBe('Yang, 2024')
    expect(shortCitation({ authors: ['A Yang', 'B Wang'], year: null })).toBe('Yang & Wang, n.d.')
    expect(shortCitation({ authors: ['A Yang', 'B Wang', 'C Lu'], year: 2023 })).toBe('Yang et al., 2023')
  })
})
