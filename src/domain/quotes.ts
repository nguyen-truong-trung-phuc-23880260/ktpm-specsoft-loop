/**
 * Quote grounding (planning/05-agents-tools-judges.md, "Citation and evidence checking", layer 2):
 * a statement "source S says X" must come with a quote, and the quote must be found in the source text.
 * Matching ignores case, spacing, punctuation, hyphenation, ligatures and accents, and tolerates a few
 * character errors (PDF extraction and model copying are both imperfect).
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

export type QuoteMatch =
  | { found: true; exact: boolean; distance: number; /** Range in the original text. */ start: number; end: number }
  | { found: false; reason: 'too_short' | 'not_found' | 'numbers_differ'; distance?: number }

/**
 * Smallest edit distance between `pattern` and any substring of `text` (Sellers), up to `limit`.
 * Returns the end position (exclusive) of the best match, or null when none is within the limit.
 */
function approximateSearch(text: string, pattern: string, limit: number): { distance: number; end: number } | null {
  const m = pattern.length
  let column = Array.from({ length: m + 1 }, (_, i) => i)
  let best: { distance: number; end: number } | null = null
  for (let j = 0; j < text.length; j++) {
    const next = new Array<number>(m + 1)
    next[0] = 0 // a match may start anywhere
    for (let i = 1; i <= m; i++) {
      const cost = pattern[i - 1] === text[j] ? 0 : 1
      next[i] = Math.min(column[i - 1] + cost, column[i] + 1, next[i - 1] + 1)
    }
    if (next[m] <= limit && (!best || next[m] < best.distance)) best = { distance: next[m], end: j + 1 }
    column = next
  }
  return best
}

export function findQuote(text: string, quote: string, options: { maxErrorRate?: number; minChars?: number } = {}): QuoteMatch {
  const q = normalizeForMatch(quote)
  if (q.text.length < (options.minChars ?? MIN_QUOTE_CHARS)) return { found: false, reason: 'too_short' }
  const t = normalizeForMatch(text)

  const at = t.text.indexOf(q.text)
  if (at >= 0) return { found: true, exact: true, distance: 0, start: t.map[at], end: t.map[at + q.text.length - 1] + 1 }

  const limit = Math.max(1, Math.floor(q.text.length * (options.maxErrorRate ?? MAX_ERROR_RATE)))
  const hit = approximateSearch(t.text, q.text, limit)
  if (!hit) return { found: false, reason: 'not_found' }
  const startNorm = Math.max(0, hit.end - q.text.length)
  const start = t.map[startNorm]
  const end = t.map[hit.end - 1] + 1
  // Small copying errors are fine; a changed number is a changed fact. Every number in the quote must be in the text.
  const near = text.slice(Math.max(0, start - 12), end + 12)
  const have = new Set(near.match(/\d+/g) ?? [])
  if ((quote.match(/\d+/g) ?? []).some((n) => !have.has(n))) return { found: false, reason: 'numbers_differ', distance: hit.distance }
  return { found: true, exact: false, distance: hit.distance, start, end }
}

/** The text around a match, for the support check ("claim, quote, surrounding passage"). */
export function passageAround(text: string, match: { start: number; end: number }, radius = 500): string {
  return text.slice(Math.max(0, match.start - radius), Math.min(text.length, match.end + radius)).replace(/\s+/g, ' ').trim()
}
