import { normalizeTitle, type PaperMeta } from './paper'

/** Edit distance between two strings (iterative, two rows). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = row
  }
  return prev[b.length]
}

/** 1 for equal titles (ignoring case and punctuation), falling towards 0 as they differ. */
export function titleSimilarity(a: string, b: string): number {
  const x = normalizeTitle(a)
  const y = normalizeTitle(b)
  if (!x.length && !y.length) return 1
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length)
}

const surname = (name: string) => normalizeTitle(name.includes(',') ? name.split(',')[0] : name.trim().split(/\s+/).slice(-1)[0] ?? '')

export type CitedReference = { title?: string; firstAuthor?: string; year?: number | null }

/**
 * Existence check, layer 1 (planning/05): the reference a statement cites must match the record
 * the identifier resolves to: similar title, same first author, year within one.
 * A fabricated reference usually carries a real-looking DOI of some other paper, which this catches.
 */
export function referenceMismatch(cited: CitedReference, resolved: Pick<PaperMeta, 'title' | 'authors' | 'year'>): string[] {
  const problems: string[] = []
  if (cited.title) {
    const similarity = titleSimilarity(cited.title, resolved.title)
    if (similarity < 0.85) problems.push(`Title differs from the resolved paper "${resolved.title}" (similarity ${similarity.toFixed(2)}).`)
  }
  if (cited.firstAuthor && resolved.authors.length) {
    const wanted = surname(cited.firstAuthor)
    if (!resolved.authors.slice(0, 3).some((a) => surname(a) === wanted)) {
      problems.push(`First author "${cited.firstAuthor}" is not among the authors of "${resolved.title}".`)
    }
  }
  if (cited.year != null && resolved.year != null && Math.abs(cited.year - resolved.year) > 1) {
    problems.push(`Year ${cited.year} does not match the resolved year ${resolved.year}.`)
  }
  return problems
}
