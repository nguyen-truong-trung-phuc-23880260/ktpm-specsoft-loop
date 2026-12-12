/**
 * Quote grounding (planning/05-agents-tools-judges.md, "Citation and evidence checking", layer 2):
 * a statement "source S says X" must come with a quote, and the quote must be found in the source text.
 * Matching ignores case, spacing, punctuation, hyphenation, ligatures and accents, and tolerates a few
 * character errors (page extraction and model copying are both imperfect). What is stored and shown is
 * the source's own words at the match (`sourceWords`), never the model's copy. Prices have a stricter
 * rule, because punctuation-blind matching can't tell $10 from €10.
 */

type Normalized = { text: string; /** For each normalized char, its index in the original string. */ map: number[] }

/** Lower-cased letters and digits only, with a map back to positions in the original. */
export function normalizeForMatch(original: string): Normalized {
  let text = ''
  const map: number[] = []
  let i = 0
  for (const ch of original) {
    for (const part of ch.normalize('NFKD')) {
      if (/[\p{L}\p{N}]/u.test(part) && !/\p{M}/u.test(part)) {
        text += part.toLowerCase()
        map.push(i)
      }
    }
    i += ch.length
  }
  return { text, map }
}

export const MIN_QUOTE_CHARS = 25
export const MAX_ERROR_RATE = 0.08

export const MIN_PRICE_CHARS = 6

export type QuoteMatch =
  | { found: true; exact: boolean; distance: number; /** Range in the original text. */ start: number; end: number }
  | { found: false; reason: 'too_short' | 'not_found' | 'numbers_differ' | 'price_differs'; distance?: number }

/**
 * Smallest edit distance between `pattern` and any substring of `text` (Sellers), up to `limit`.
 * Returns where the best match starts and ends (exclusive), or null when none is within the limit.
 */
function approximateSearch(text: string, pattern: string, limit: number): { distance: number; start: number; end: number } | null {
  const m = pattern.length
  let column = Array.from({ length: m + 1 }, (_, i) => i)
  /** For each cell, where in the text the alignment that reaches it starts. */
  let from = new Array<number>(m + 1).fill(0)
  let best: { distance: number; start: number; end: number } | null = null
  for (let j = 0; j < text.length; j++) {
    const next = new Array<number>(m + 1)
    const nextFrom = new Array<number>(m + 1)
    next[0] = 0 // a match may start anywhere
    nextFrom[0] = j + 1
    for (let i = 1; i <= m; i++) {
      let d = column[i - 1] + (pattern[i - 1] === text[j] ? 0 : 1)
      let f = from[i - 1]
      if (column[i] + 1 < d) [d, f] = [column[i] + 1, from[i]]
      if (next[i - 1] + 1 < d) [d, f] = [next[i - 1] + 1, nextFrom[i - 1]]
      next[i] = d
      nextFrom[i] = f
    }
    if (next[m] <= limit && (!best || next[m] < best.distance)) best = { distance: next[m], start: nextFrom[m], end: j + 1 }
    column = next
    from = nextFrom
  }
  return best
}

/** Like `normalizeForMatch`, but currency symbols and the separators inside numbers stay. */
function normalizeForPrice(original: string): Normalized {
  let text = ''
  const map: number[] = []
  let i = 0
  for (const ch of original) {
    const inNumber = (ch === '.' || ch === ',') && /\d/.test(original[i - 1] ?? '') && /\d/.test(original[i + 1] ?? '')
    for (const part of ch.normalize('NFKD')) {
      if (inNumber || (/[\p{L}\p{N}\p{Sc}]/u.test(part) && !/\p{M}/u.test(part))) {
        text += part.toLowerCase()
        map.push(i)
      }
    }
    i += ch.length
  }
  return { text, map }
}

/** The ways one currency is written, as symbol, code and word. */
const CURRENCIES: { found: RegExp; forms: string[] }[] = [
  { found: /\$|\busd\b|\bdollars?\b/i, forms: ['$', 'usd', 'dollar'] },
  { found: /€|\beur\b|\beuros?\b/i, forms: ['€', 'eur'] },
  { found: /£|\bgbp\b|\bpounds?\b/i, forms: ['£', 'gbp', 'pound'] },
  { found: /¥|\bjpy\b|\bcny\b|\byen\b|\byuan\b/i, forms: ['¥', 'jpy', 'cny', 'yen', 'yuan'] },
  { found: /₹|\binr\b|\brupees?\b/i, forms: ['₹', 'inr', 'rupee'] },
  { found: /₫|\bvnd\b|\bdong\b/i, forms: ['₫', 'vnd', 'dong'] },
]

/**
 * A price quote is short, so it must match exactly: same digits, same currency symbol or code, and
 * not as a piece of a longer number. The statement's currency must be there too.
 */
function findPrice(text: string, quote: string, statement: string): QuoteMatch {
  if (quote.replace(/\s/g, '').length < MIN_PRICE_CHARS) return { found: false, reason: 'too_short' }
  const q = normalizeForPrice(quote)
  const t = normalizeForPrice(text)
  const needed = CURRENCIES.filter((c) => c.found.test(statement))
  const continues = (ch: string | undefined) => ch !== undefined && /[\d.,]/.test(ch)

  for (let at = q.text ? t.text.indexOf(q.text) : -1; at >= 0; at = t.text.indexOf(q.text, at + 1)) {
    const end = at + q.text.length
    if (/^\d/.test(q.text) && continues(t.text[at - 1])) continue
    if (/\d$/.test(q.text) && continues(t.text[end])) continue
    // Just before the match (a symbol or code), and just after it when it ends in a number ("10 €").
    const around = t.text.slice(Math.max(0, at - 3), /\d$/.test(q.text) ? end + 3 : end)
    if (!needed.every((c) => c.forms.some((f) => around.includes(f)))) continue
    return { found: true, exact: true, distance: 0, start: t.map[at], end: t.map[end - 1] + 1 }
  }
  // The same letters and digits are there, so what differs is the currency or the number.
  const loose = normalizeForMatch(text).text.includes(normalizeForMatch(quote).text)
  return { found: false, reason: loose ? 'price_differs' : 'not_found' }
}

export function findQuote(
  text: string,
  quote: string,
  options: { maxErrorRate?: number; minChars?: number; /** Match as a price; `statement` is what is claimed. */ price?: { statement: string } } = {},
): QuoteMatch {
  if (options.price) return findPrice(text, quote, options.price.statement)
  const q = normalizeForMatch(quote)
  if (q.text.length < (options.minChars ?? MIN_QUOTE_CHARS)) return { found: false, reason: 'too_short' }
  const t = normalizeForMatch(text)

  const at = t.text.indexOf(q.text)
  if (at >= 0) return { found: true, exact: true, distance: 0, start: t.map[at], end: t.map[at + q.text.length - 1] + 1 }

  const limit = Math.max(1, Math.floor(q.text.length * (options.maxErrorRate ?? MAX_ERROR_RATE)))
  const hit = approximateSearch(t.text, q.text, limit)
  if (!hit) return { found: false, reason: 'not_found' }
  const start = t.map[Math.min(hit.start, hit.end - 1)]
  const end = t.map[hit.end - 1] + 1
  // Small copying errors are fine; a changed number is a changed fact. Every number in the quote must be in the text.
  const near = text.slice(Math.max(0, start - 12), end + 12)
  const have = new Set(near.match(/\d+/g) ?? [])
  if ((quote.match(/\d+/g) ?? []).some((n) => !have.has(n))) return { found: false, reason: 'numbers_differ', distance: hit.distance }
  return { found: true, exact: false, distance: hit.distance, start, end }
}

const WORD = /[\p{L}\p{N}\p{M}]/u
const BEFORE = /[\p{Sc}("“‘[]/u
const AFTER = /[\p{Sc}.,!?;:%+)"”’\]]/u

/**
 * The source's own words at a match: whole words, with the signs attached to them ("$29", "$199+.").
 * A copy that lost a word, "not" for one, is replaced by what the source really says.
 */
export function sourceWords(text: string, match: { start: number; end: number }): string {
  let { start, end } = match
  while (start > 0 && WORD.test(text[start]) && WORD.test(text[start - 1])) start--
  while (start > 0 && BEFORE.test(text[start - 1])) start--
  while (end < text.length && WORD.test(text[end - 1]) && WORD.test(text[end])) end++
  while (end < text.length && AFTER.test(text[end])) end++
  return text.slice(start, end).replace(/\s+/g, ' ').trim()
}

/** The text around a match, for the support check ("claim, quote, surrounding passage"). */
export function passageAround(text: string, match: { start: number; end: number }, radius = 500): string {
  return text.slice(Math.max(0, match.start - radius), Math.min(text.length, match.end + radius)).replace(/\s+/g, ' ').trim()
}
