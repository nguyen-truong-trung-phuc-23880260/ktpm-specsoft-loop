import { describe, expect, it } from 'vitest'
import { findQuote, normalizeForMatch, passageAround, sourceWords } from '@/domain/quotes'

// Taken from the PDF text of OPRO (arXiv 2309.03409): extraction left a line-break hyphen and doubled spaces.
const PDF_TEXT = `Limitations. We would like to note that OPRO is designed for neither outperforming the state-  of-the-art gradient-based optimization algorithms for continuous mathematical optimization, nor surpassing the performance of specialized solvers for classical combinatorial optimization problems such as TSP. Instead, the goal is to demonstrate that LLMs are able to optimize different kinds of objective functions simply through prompting.`

describe('normalizeForMatch', () => {
  it('keeps letters and digits only, lower-cased, and maps back to the original', () => {
    const n = normalizeForMatch('Ça va, 3-D!')
    expect(n.text).toBe('cava3d')
    expect(n.map).toHaveLength(n.text.length)
  })
  it('expands ligatures', () => {
    expect(normalizeForMatch('ﬁne ﬂow').text).toBe('fineflow')
  })
})

describe('findQuote', () => {
  it('finds an exact quote despite case, spacing, punctuation and PDF hyphenation', () => {
    const m = findQuote(PDF_TEXT, 'OPRO is designed for neither outperforming the state-of-the-art gradient based optimization algorithms')
    expect(m).toMatchObject({ found: true, exact: true, distance: 0 })
    if (m.found) expect(PDF_TEXT.slice(m.start, m.end).startsWith('OPRO is designed')).toBe(true)
  })

  it('tolerates a few character errors (copying mistakes) and reports the distance', () => {
    const m = findQuote(PDF_TEXT, 'the goal is to demonstrate that LLMs are able to optimise different kinds of objective function simply through prompting')
    expect(m).toMatchObject({ found: true, exact: false })
    if (m.found) expect(m.distance).toBeGreaterThan(0)
  })

  it('rejects a quote that is not in the text, even if the topic matches', () => {
    expect(findQuote(PDF_TEXT, 'OPRO consistently outperforms all gradient-based methods on every benchmark we tried')).toMatchObject({ found: false, reason: 'not_found' })
  })

  it('rejects a fabricated quote that only shares a few words', () => {
    expect(findQuote(PDF_TEXT, 'Large language models cannot be used as optimizers for prompts at all').found).toBe(false)
  })

  it('rejects quotes too short to prove anything', () => {
    expect(findQuote(PDF_TEXT, 'optimization')).toMatchObject({ found: false, reason: 'too_short' })
  })

  it('does not let a changed number slip through: the error budget is small', () => {
    const text = 'The model was trained for 300 epochs on a single GPU with batch size 32 and evaluated twice.'
    expect(findQuote(text, 'The model was trained for 300 epochs on a single GPU with batch size 32').found).toBe(true)
    expect(findQuote(text, 'The model was trained for 30000 epochs on a single GPU with batch size 32')).toMatchObject({ found: false, reason: 'numbers_differ' })
  })

  it('passageAround returns the surrounding text, single-spaced', () => {
    const m = findQuote(PDF_TEXT, 'the goal is to demonstrate that LLMs are able to optimize different kinds of objective functions')
    if (!m.found) throw new Error('expected a match')
    const passage = passageAround(PDF_TEXT, m, 60)
    expect(passage).toContain('Instead, the goal is to demonstrate')
    expect(passage).not.toMatch(/\s{2,}/)
  })

  it('matches a clean quote against real PDF text that breaks a hyphenated word over two lines (OPRO, arXiv 2309.03409)', () => {
    const pdf =
      'Limitations. We would like to note that OPRO is designed for neither outperforming the state-\n' +
      'of-the-art gradient-based optimization algorithms for continuous mathematical optimization, nor\n' +
      'surpassing the performance of specialized solvers for classical combinatorial optimization problems\n' +
      'such as TSP.'
    const quote = 'OPRO is designed for neither outperforming the state-of-the-art gradient-based optimization algorithms for continuous mathematical optimization'
    expect(findQuote(pdf, quote)).toMatchObject({ found: true })
  })
})

describe('findQuote for prices', () => {
  const PAGE = 'Pricing. Starter costs $29 per month. Team: $10 per user / month, billed yearly. Europe: €12 per user / month. Enterprise from $1,050 a year.'
  const price = (quote: string, statement = quote) => findQuote(PAGE, quote, { price: { statement } })

  it('accepts a short price that the default rule finds too short', () => {
    expect(findQuote(PAGE, '$10 per user / month')).toMatchObject({ found: false, reason: 'too_short' })
    const m = price('$10 per user / month')
    expect(m).toMatchObject({ found: true, exact: true })
    if (m.found) expect(PAGE.slice(m.start, m.end)).toContain('10 per user / month')
  })

  it('does not take euros for dollars', () => {
    expect(price('€10 per user / month')).toMatchObject({ found: false, reason: 'price_differs' })
    expect(price('$12 per user / month')).toMatchObject({ found: false, reason: 'price_differs' })
  })

  it("requires the statement's currency next to the number", () => {
    expect(price('12 per user / month', 'It costs 12 euros per user.')).toMatchObject({ found: true })
    expect(price('12 per user / month', 'It costs $12 per user.')).toMatchObject({ found: false, reason: 'price_differs' })
    expect(price('29 per month', 'It costs USD 29 a month.')).toMatchObject({ found: true })
  })

  it('rejects a different number, also one that is part of a longer one', () => {
    expect(price('$39 per month')).toMatchObject({ found: false, reason: 'not_found' })
    expect(price('9 per month')).toMatchObject({ found: false })
    expect(price('$105 a year')).toMatchObject({ found: false })
    expect(price('$10.50 a year')).toMatchObject({ found: false })
    expect(price('$1,050 a year')).toMatchObject({ found: true })
  })

  it('does not tolerate copying mistakes in a price', () => {
    expect(price('$29 per mont h plan')).toMatchObject({ found: false })
  })

  it('rejects a quote under 6 characters', () => {
    expect(price('$29')).toMatchObject({ found: false, reason: 'too_short' })
  })
})

describe('sourceWords', () => {
  const PAGE = 'Intro text here. Remindly does not let patients reschedule by replying to a message. Plans range from $16 to $199+. Contact us.'
  const words = (quote: string) => {
    const m = findQuote(PAGE, quote)
    if (!m.found) throw new Error('expected a match')
    return sourceWords(PAGE, m)
  }

  it("gives the page's words when the copy dropped one, also a \"not\"", () => {
    expect(words('Remindly does let patients reschedule by replying to a message')).toBe('Remindly does not let patients reschedule by replying to a message.')
  })

  it('gives whole words and keeps the signs attached to them', () => {
    expect(words('to a message. Plans range from $16 to $199')).toBe('to a message. Plans range from $16 to $199+.')
    expect(words('emindly does not let patients reschedule by replying to a messag')).toBe('Remindly does not let patients reschedule by replying to a message.')
  })
})
