import { describe, expect, it } from 'vitest'
import { computeCredibility } from '@/domain/credibility'
import type { PaperMeta } from '@/domain/paper'

const NOW = new Date('2026-12-01T00:00:00Z')
const base: PaperMeta = {
  externalIds: { doi: '10.1/x' },
  title: 'A paper',
  authors: ['A B'],
  year: 2025,
  venue: 'ICLR',
  venueType: 'conference',
  citationCount: 300,
  abstract: 'text',
  oaUrl: null,
  retracted: false,
  providers: [],
}

describe('computeCredibility', () => {
  it('rates a recent, well-cited, peer-reviewed paper high, with no warnings', () => {
    const c = computeCredibility(base, { now: NOW })
    expect(c.level).toBe('high')
    expect(c.warnings).toEqual([])
    expect(c.score).toBeGreaterThan(0.8)
  })

  it('warns about preprints and rates them below the same paper in a conference', () => {
    const pre = computeCredibility({ ...base, venueType: 'preprint', venue: 'arXiv' }, { now: NOW })
    expect(pre.warnings).toContain('Preprint (not peer reviewed)')
    expect(pre.score).toBeLessThan(computeCredibility(base, { now: NOW }).score)
  })

  it('warns about old papers and decays recency', () => {
    const old = computeCredibility({ ...base, year: 2016, citationCount: 300 }, { now: NOW })
    expect(old.warnings).toContain('Older than 5 years')
    expect(old.factors.recency).toBe(0)
    expect(computeCredibility({ ...base, year: 2024 }, { now: NOW }).warnings).toEqual([])
  })

  it('a retracted paper scores zero and is flagged', () => {
    const c = computeCredibility({ ...base, retracted: true }, { now: NOW })
    expect(c).toMatchObject({ score: 0, level: 'low' })
    expect(c.warnings[0]).toBe('Retracted')
  })

  it('treats missing citation data as weak evidence, not zero merit, and flags incomplete metadata', () => {
    const c = computeCredibility({ ...base, citationCount: null, abstract: null, venue: null, authors: [], venueType: 'unknown' }, { now: NOW })
    expect(c.factors.citations).toBe(0.2)
    expect(c.warnings).toEqual(expect.arrayContaining(['Venue unknown', 'Incomplete metadata']))
  })

  it('normalizes citations by age: 100 citations in one year beat 100 over ten years', () => {
    const fast = computeCredibility({ ...base, year: 2025, citationCount: 100 }, { now: NOW })
    const slow = computeCredibility({ ...base, year: 2016, citationCount: 100 }, { now: NOW })
    expect(fast.factors.citations).toBeGreaterThan(slow.factors.citations)
  })
})
