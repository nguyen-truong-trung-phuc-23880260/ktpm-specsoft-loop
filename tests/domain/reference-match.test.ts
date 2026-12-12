import { describe, expect, it } from 'vitest'
import { levenshtein, referenceMismatch, titleSimilarity } from '@/domain/reference-match'

const opro = { title: 'Large Language Models as Optimizers', authors: ['Chengrun Yang', 'Xuezhi Wang', 'Yifeng Lu'], year: 2024 }

describe('reference matching', () => {
  it('levenshtein and title similarity', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3)
    expect(titleSimilarity('Large Language Models as Optimizers', 'large language models as optimizers.')).toBe(1)
    expect(titleSimilarity('Large Language Models as Optimizers', 'Attention is all you need')).toBeLessThan(0.4)
  })

  it('accepts a correct citation, with small differences in case, punctuation and year', () => {
    expect(referenceMismatch({ title: 'Large language models as optimizers', firstAuthor: 'Yang, Chengrun', year: 2023 }, opro)).toEqual([])
    expect(referenceMismatch({ firstAuthor: 'C. Yang' }, opro)).toEqual([])
  })

  it('flags a real DOI attached to the wrong paper (the usual shape of a fabricated reference)', () => {
    const problems = referenceMismatch({ title: 'Prompt optimisation with claim-level verifiers', firstAuthor: 'Nguyen', year: 2019 }, opro)
    expect(problems).toHaveLength(3)
    expect(problems.join(' ')).toMatch(/Title differs/)
    expect(problems.join(' ')).toMatch(/First author/)
    expect(problems.join(' ')).toMatch(/Year/)
  })
})
