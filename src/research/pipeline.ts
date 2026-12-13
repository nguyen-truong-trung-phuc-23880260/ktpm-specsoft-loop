import { modelLabel } from '@/config/models'
import { switches } from '@/config/variant'
import { findQuote, passageAround, sourceWords } from '@/domain/quotes'
import {
  CELL_KEYS,
  Extraction,
  ScreenOutput,
  SupportOutput,
  cellStatus,
  emptyCells,
  mentionsSubject,
  selectPassages,
  statesPrice,
  type CellKey,
  type CellRecord,
  type CheckInput,
  type ResearchCells,
  type Subject,
} from '@/domain/research'
import type { EvidenceVerdict } from '@/domain/schemas'
import type { PageKind, PageText, SubjectKind } from '@/domain/web-page'
import { web } from '@/lib/web'
import { ProviderError } from '@/lib/web/http'
import { EXTRACT_BATCH } from '@/lib/web/tavily'
import { extractor } from '@/mastra/agents/extractor'
import { screener } from '@/mastra/agents/screener'
import { verifier } from '@/mastra/agents/verifier'
import { callAgent } from '@/mastra/workflows/shared/call-agent'

/** Building one row of the comparison table from pages (planning/04-pipeline.md, S3 steps 4 to 8). */

const PASSAGE_RADIUS = 450

export type ResearchPage = { url: string; title: string; pageKind: PageKind; text: string }
export type RowResult = { cells: ResearchCells; checks: CheckInput[] }

type Ctx = { projectId: string; idea: string; stage: string }

/** Page text is untrusted: it goes between page tags, and it can't close or open such a tag itself. */
export function pageBlock(id: string, url: string, content: string): string {
  const inside = content.replace(/<\s*\/?\s*page\b[^<>]*>/gi, ' ').replace(/<(?=\s*\/?\s*page\b)/gi, '‹')
  return `<page id="${id}" url="${url.replace(/["<>\s]/g, encodeURIComponent)}">\n${inside}\n</page>`
}

export type ScreenItem = { id: string; url: string; title: string; snippet: string }

const SNIPPET_FOR_SCREENING = 600

/** Asks the screener how relevant each page is and what it is about. */
export function screenPages(ctx: { projectId: string; brief: string; stage: string }, items: ScreenItem[]) {
  const pages = items.map((i) => pageBlock(i.id, i.url, `Title: ${i.title}\n${i.snippet.slice(0, SNIPPET_FOR_SCREENING)}`))
  return callAgent(screener, {
    role: 'fast',
    prompt: `${ctx.brief}\n\nPages:\n${pages.join('\n\n')}`,
    schema: ScreenOutput,
    projectId: ctx.projectId,
    stage: ctx.stage,
  })
}

export type Rejection = { url: string; reason: string }

/**
 * Layer 1 (planning/05): a source must exist and be about its subject. Pages that can't be read, or
 * never mention the subject, are dropped and listed. A provider that can't be asked is a note.
 */
export async function checkPages(subjects: Subject[], signal?: AbortSignal): Promise<{ subjects: Subject[]; rejected: Rejection[]; notes: string[] }> {
  const urls = [...new Set(subjects.flatMap((s) => s.pages.map((p) => p.url)))]
  const read = new Map<string, PageText>()
  const rejected: Rejection[] = []
  const notes = new Set<string>()
  for (let i = 0; i < urls.length; i += EXTRACT_BATCH) {
    try {
      const { pages, failed } = await web().readPages(urls.slice(i, i + EXTRACT_BATCH), { signal })
      for (const page of pages) read.set(page.url, page)
      rejected.push(...failed)
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
      notes.add(`Pages could not be read: ${error.message}`)
    }
  }

  const kept = subjects.flatMap((subject) => {
    const pages = subject.pages.filter((p) => {
      const page = read.get(p.url)
      if (!page) return false
      const about = mentionsSubject(`${page.title}\n${page.text}`, subject.name)
      if (!about) rejected.push({ url: p.url, reason: `The page never mentions "${subject.name}".` })
      return about
    })
    return pages.length ? [{ ...subject, pages }] : []
  })
  return { subjects: kept, rejected, notes: [...notes] }
}

function extractionPrompt(idea: string, subject: { name: string; kind: SubjectKind }, pages: (ResearchPage & { id: string })[]): string {
  return [
    `The user's idea (context only):\n${idea}`,
    `Subject: ${subject.name}\nKind: ${subject.kind}`,
    ...pages.map((p) => {
      const passages = selectPassages(p.text, { subject: subject.name }).map((s) => (s.label === 'Text' ? s.text : `[${s.label}]\n${s.text}`))
      return pageBlock(p.id, p.url, `Title: ${p.title}\nPage kind: ${p.pageKind.replace('_', ' ')}\n\n${passages.join('\n\n')}`)
    }),
  ].join('\n\n')
}

const PROBLEMS: Record<'too_short' | 'not_found' | 'numbers_differ' | 'price_differs', string> = {
  too_short: 'The quote is too short to prove anything.',
  not_found: 'The quote was not found on the page it names.',
  numbers_differ: 'A number in the quote differs from the page.',
  price_differs: 'The page states a different number or currency.',
}

/**
 * The extractor fills four cells from a subject's pages, each with a quote and the page it is on;
 * every quote is looked for on that page (layer 2) and replaced by the page's own words; a verifier
 * then judges whether those words support the statement (layer 3).
 */
export async function buildRow(ctx: Ctx, subject: { name: string; kind: SubjectKind; pages: ResearchPage[] }): Promise<RowResult> {
  if (subject.pages.length === 0) return { cells: emptyCells(), checks: [] }
  const pages = subject.pages.map((p, i) => ({ ...p, id: `p${i + 1}` }))
  const extraction = await callAgent(extractor, {
    role: 'fast',
    prompt: extractionPrompt(ctx.idea, subject, pages),
    schema: Extraction,
    projectId: ctx.projectId,
    stage: ctx.stage,
  })

  // A1 takes the model's quote and page as they are.
  const unchecked = switches().skipEvidenceChecks
  const cells = emptyCells()
  const toJudge: { id: CellKey; subject: string; statement: string; quote: string; passage: string }[] = []
  for (const key of CELL_KEYS) {
    const text = extraction[key].text.trim()
    const quote = extraction[key].quote.trim()
    if (!text && !quote) continue
    const page = pages.find((p) => p.id === extraction[key].page.trim())
    // The quote has to be on the page the extractor named; finding it elsewhere would not do.
    const match = page && !unchecked ? findQuote(page.text, quote, key === 'pricing' ? { price: { statement: text } } : {}) : undefined
    const found = unchecked ? !!quote : (match?.found ?? false)
    const words = page && match?.found ? sourceWords(page.text, match) : quote
    // "Flexible pricing" is not a price: the pages don't state one, so the cell stays empty.
    if (key === 'pricing' && found && !statesPrice(words, subject.kind)) continue
    cells[key] = {
      text,
      quote: words,
      found,
      exact: match?.found ? match.exact : undefined,
      problem: !match ? 'No page that was read was named for this quote.' : match.found ? undefined : PROBLEMS[match.reason],
      passage: page && match?.found ? passageAround(page.text, match, PASSAGE_RADIUS) : undefined,
      url: page?.url,
      status: cellStatus({ text, quote, found }),
    }
    if (unchecked && found) Object.assign(cells[key], { problem: undefined, verdict: 'SUPPORTS', status: cellStatus({ text, quote, found, verdict: 'SUPPORTS' }) })
    if (match?.found) toJudge.push({ id: key, subject: subject.name, statement: text, quote: words, passage: cells[key].passage! })
  }

  // One support check per row. A failure leaves QUOTE_ONLY, never an error.
  let verdicts = new Map<string, { verdict: EvidenceVerdict; rationale: string }>()
  if (toJudge.length) {
    try {
      const out = await callAgent(verifier, {
        role: 'verifier',
        prompt: `Checks:\n${JSON.stringify(toJudge, null, 2)}`,
        schema: SupportOutput,
        projectId: ctx.projectId,
        stage: ctx.stage,
      })
      verdicts = new Map(out.checks.map((c) => [c.id, { verdict: c.verdict, rationale: c.rationale }]))
    } catch (error) {
      console.error(`Support check failed for "${subject.name}":`, error)
    }
  }

  const checks: CheckInput[] = []
  for (const key of CELL_KEYS) {
    const cell: CellRecord = cells[key]
    const v = verdicts.get(key)
    if (v) Object.assign(cell, { verdict: v.verdict, rationale: v.rationale, status: cellStatus({ ...cell, verdict: v.verdict }) })
    if (cell.status === 'NONE') continue
    checks.push({
      field: key,
      statement: cell.text,
      quote: cell.quote,
      found: cell.found,
      // A quote that is not on the page has no verdict to give: the statement is simply unsupported.
      verdict: cell.found ? (cell.verdict ?? 'NOT_ENOUGH_INFO') : 'NOT_ENOUGH_INFO',
      rationale: cell.found ? (cell.rationale ?? 'The quote was found; no support check was available.') : (cell.problem ?? PROBLEMS.not_found),
      checkerModel: unchecked ? 'not-checked' : cell.found && cell.verdict ? modelLabel('verifier') : 'quote-match',
      url: cell.url ?? pages[0].url,
    })
  }
  return { cells, checks }
}
