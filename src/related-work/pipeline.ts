import { modelLabel } from '@/config/models'
import { computeCredibility, type Credibility } from '@/domain/credibility'
import { normalizeArxivId, normalizeDoi, type PaperMeta } from '@/domain/paper'
import { findQuote, passageAround } from '@/domain/quotes'
import { referenceMismatch } from '@/domain/reference-match'
import {
  CELL_KEYS,
  CELL_LABELS,
  Extraction,
  SupportOutput,
  cellStatus,
  selectPassages,
  type CellKey,
  type CellRecord,
  type MatrixCells,
} from '@/domain/related-work'
import type { EvidenceVerdict } from '@/domain/schemas'
import { scholar } from '@/lib/scholar'
import { extractor } from '@/mastra/agents/extractor'
import { verifier } from '@/mastra/agents/verifier'
import { callAgent } from '@/mastra/workflows/shared/call-agent'
import type { CheckInput } from './store'

export type PaperRowResult = { cells: MatrixCells; checks: CheckInput[]; fullText: boolean; note?: string }

const PASSAGE_RADIUS = 450

function extractionPrompt(idea: string, paper: PaperMeta, passages: { label: string; text: string }[], fullText: boolean): string {
  const authors = paper.authors.slice(0, 6).join(', ') + (paper.authors.length > 6 ? ' et al.' : '')
  return [
    `The user's idea (context only):\n${idea}`,
    `Paper: ${paper.title}\nAuthors: ${authors || 'unknown'}\nYear: ${paper.year ?? 'unknown'}`,
    `Text available: ${fullText ? 'the full text (passages below)' : 'the abstract only, so most cells will be empty'}`,
    passages.map((p) => `[${p.label}]\n${p.text}`).join('\n\n'),
  ].join('\n\n')
}

/**
 * Builds one matrix row from one paper (planning/04-pipeline.md, S3 steps 6 and 7):
 * the extractor fills three cells with a quote each; every quote is checked against the paper's
 * text (layer 2); a verifier then judges whether each quote supports its statement (layer 3).
 */
export async function buildPaperRow(
  ctx: { projectId: string; idea: string; stage: string },
  paper: PaperMeta,
  options: { signal?: AbortSignal } = {},
): Promise<PaperRowResult> {
  const source = await scholar().fetchText(paper, options.signal)
  if (!source.text.trim()) {
    return { cells: emptyCells(), checks: [], fullText: false, note: 'No text was available for this paper.' }
  }

  const extraction = await callAgent(extractor, {
    role: 'fast',
    prompt: extractionPrompt(ctx.idea, paper, selectPassages(source.text), source.fullText),
    schema: Extraction,
    projectId: ctx.projectId,
    stage: ctx.stage,
  })

  // Layer 2: the quote must be in the paper.
  const cells = {} as MatrixCells
  const toJudge: { id: string; key: CellKey; statement: string; quote: string; passage: string }[] = []
  for (const key of CELL_KEYS) {
    const { text, quote } = extraction[key]
    if (!text.trim() && !quote.trim()) {
      cells[key] = { text: '', quote: '', found: false, status: 'NONE' }
      continue
    }
    const match = findQuote(source.text, quote)
    const found = match.found
    cells[key] = {
      text: text.trim(),
      quote: quote.trim(),
      found,
      exact: match.found ? match.exact : undefined,
      problem: match.found ? undefined : match.reason === 'too_short' ? 'The quote is too short to prove anything.' : match.reason === 'numbers_differ' ? 'A number in the quote differs from the paper.' : 'The quote was not found in the paper.',
      passage: match.found ? passageAround(source.text, match, PASSAGE_RADIUS) : undefined,
      status: cellStatus({ text, quote, found }),
    }
    if (match.found) toJudge.push({ id: key, key, statement: text.trim(), quote: quote.trim(), passage: cells[key].passage! })
  }

  // Layer 3: does the quote support the statement? One call per paper. A failure leaves QUOTE_ONLY, never an error.
  let verdicts = new Map<string, { verdict: EvidenceVerdict; rationale: string }>()
  if (toJudge.length) {
    try {
      const out = await callAgent(verifier, {
        role: 'verifier',
        prompt: `Checks:\n${JSON.stringify(toJudge.map(({ id, statement, quote, passage }) => ({ id, statement, quote, passage })), null, 2)}`,
        schema: SupportOutput,
        projectId: ctx.projectId,
        stage: ctx.stage,
      })
      verdicts = new Map(out.checks.map((c) => [c.id, { verdict: c.verdict, rationale: c.rationale }]))
    } catch (error) {
      console.error(`Support check failed for "${paper.title}":`, error)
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
      // A quote that is not in the paper has no verdict to give: the statement is simply unsupported.
      verdict: cell.found ? (cell.verdict ?? 'NOT_ENOUGH_INFO') : 'NOT_ENOUGH_INFO',
      rationale: cell.found ? (cell.rationale ?? 'The quote was found; no support check was available.') : (cell.problem ?? 'The quote was not found in the paper.'),
      checkerModel: cell.found && cell.verdict ? modelLabel('verifier') : 'quote-match',
    })
  }
  return { cells, checks, fullText: source.fullText, note: source.note }
}

export function emptyCells(): MatrixCells {
  const none = (): CellRecord => ({ text: '', quote: '', found: false, status: 'NONE' })
  return { whatItDid: none(), feedbackUsed: none(), openProblem: none() }
}

export type Existence = { ok: true; paper: PaperMeta } | { ok: false; reason: string }

/**
 * Existence check (planning/05, layer 1) for a paper a search returned: its DOI or arXiv id must
 * resolve at the registry, and the registry's record must match the title we hold. A registry that
 * cannot be reached does not reject the paper; a registry that does not know it does.
 */
export async function verifyExistence(paper: PaperMeta, options: { signal?: AbortSignal } = {}): Promise<Existence> {
  const doi = normalizeDoi(paper.externalIds.doi)
  const arxiv = normalizeArxivId(paper.externalIds.arxiv)
  if (!doi && !arxiv) return { ok: true, paper } // only a provider record: nothing to cross-check
  const resolved = await scholar().resolve({ doi, arxiv }, options.signal)
  if (!resolved.ok) {
    return resolved.reason === 'unavailable' ? { ok: true, paper } : { ok: false, reason: resolved.message }
  }
  const problems = referenceMismatch({ title: paper.title, firstAuthor: paper.authors[0], year: paper.year }, resolved.paper)
  if (problems.length) return { ok: false, reason: problems.join(' ') }
  return { ok: true, paper }
}

export function credibilityOf(paper: PaperMeta, now?: Date): Credibility {
  return computeCredibility(paper, { now })
}

export { CELL_LABELS }
