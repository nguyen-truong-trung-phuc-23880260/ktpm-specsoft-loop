import { createHash } from 'node:crypto'
import { z } from 'zod'
import { SupportOutput } from '@/domain/research'
import { findQuote, passageAround, sourceWords } from '@/domain/quotes'
import { vagueWords } from '@/domain/requirement-checks'
import { classifyPage, isAllowedUrl, type PageKind, type PageText } from '@/domain/web-page'
import { web } from '@/lib/web'
import { developer, intentJudge, specExtractor } from '@/mastra/agents/evaluation'
import { verifier } from '@/mastra/agents/verifier'
import { callAgent } from '@/mastra/workflows/shared/call-agent'
import { pageBlock } from '@/research/pipeline'

/**
 * How a finished spec is measured (planning/06-evaluation.md, "Metrics"). Every variant is measured
 * from its text alone, FULL included, so none profits from links and checks only it keeps.
 */

export const Extraction = z.object({
  requirements: z.array(
    z.object({
      text: z.string(),
      kind: z.enum(['functional', 'quality']),
      priority: z.enum(['must', 'should', 'could', 'unknown']),
      criteria: z.array(z.string()),
      design: z.string(),
      task: z.string(),
    }),
  ),
  statements: z.array(z.object({ text: z.string(), subject: z.string(), quote: z.string(), url: z.string(), unmetNeed: z.boolean() })),
})
export type Extraction = z.infer<typeof Extraction>
export type ExtractedStatement = Extraction['statements'][number]

/** A statement after the checks: `verified` needs a readable page, the quote on it and support. */
export type CheckedStatement = ExtractedStatement & { cited: boolean; verified: boolean; pageKind: PageKind | null }

const IntentOutput = z.object({ facts: z.array(z.object({ number: z.number(), met: z.boolean(), reason: z.string() })) })
const DeveloperOutput = z.object({ questions: z.array(z.object({ question: z.string(), blocking: z.boolean() })) })

/** Several scorers look at the same spec: each model call is made once per text. */
const memo = new Map<string, Promise<unknown>>()

export function forgetMeasurements(): void {
  memo.clear()
}

function once<T>(kind: string, text: string, make: () => Promise<T>): Promise<T> {
  const key = `${kind}:${createHash('sha256').update(text).digest('hex')}`
  let found = memo.get(key) as Promise<T> | undefined
  if (!found) {
    found = make()
    memo.set(key, found)
    // A failed call is made again next time.
    found.catch(() => memo.delete(key))
  }
  return found
}

const specBlock = (markdown: string) => `<spec>\n${markdown.replace(/<\s*\/?\s*spec\b[^<>]*>/gi, ' ')}\n</spec>`

export function extract(markdown: string): Promise<Extraction> {
  return once('extract', markdown, () => callAgent(specExtractor, { role: 'evaluator', prompt: specBlock(markdown), schema: Extraction, stage: 'eval' }))
}

const CHECK_BATCH = 4

/** The same three layers as the pipeline's own check (planning/05), applied to what a spec cites. */
export function checkStatements(markdown: string): Promise<CheckedStatement[]> {
  return once('statements', markdown, async () => {
    const { statements } = await extract(markdown)
    const checked: CheckedStatement[] = statements.map((s) => ({ ...s, cited: !!(s.quote.trim() && s.url.trim()), verified: false, pageKind: null }))
    const cited = checked.filter((s) => s.cited && isAllowedUrl(s.url.trim()))
    const pages = new Map<string, PageText>()
    const urls = [...new Set(cited.map((s) => s.url.trim()))]
    for (let i = 0; i < urls.length; i += 20) {
      const read = await web().readPages(urls.slice(i, i + 20))
      for (const page of read.pages) pages.set(page.url, page)
    }

    const found = cited.flatMap((statement) => {
      const page = pages.get(statement.url.trim())
      if (!page) return []
      statement.pageKind = classifyPage(page, { name: statement.subject })
      const match = findQuote(page.text, statement.quote)
      return match.found ? [{ statement, quote: sourceWords(page.text, match), passage: passageAround(page.text, match, 450) }] : []
    })
    for (let from = 0; from < found.length; from += CHECK_BATCH) {
      const batch = new Map(found.slice(from, from + CHECK_BATCH).map((f, i) => [`k${i + 1}`, f]))
      const checks = [...batch].map(([id, f]) => ({ id, subject: f.statement.subject, statement: f.statement.text, quote: f.quote, passage: pageBlock(id, f.statement.url, f.passage) }))
      const out = await callAgent(verifier, { role: 'verifier', prompt: `Checks:\n${JSON.stringify(checks, null, 2)}`, schema: SupportOutput, stage: 'eval' })
      for (const c of out.checks) {
        const check = batch.get(c.id)
        if (check) check.statement.verified = c.verdict === 'SUPPORTS'
      }
    }
    return checked
  })
}

const share = (part: number, all: number) => (all === 0 ? null : part / all)

/** Statements about products and technologies without a verified check, of all of them. Lower is better. */
export const unsupportedRate = (statements: CheckedStatement[]) => share(statements.filter((s) => !s.verified).length, statements.length)

/** Cited sources that hold up: page read, quote found and supporting. */
export const sourceValidity = (statements: CheckedStatement[]) => share(statements.filter((s) => s.verified).length, statements.filter((s) => s.cited).length)

/** 1 when a claimed unmet need has support that is not a competitor selling; null when none is claimed. */
export function differentiatorSupport(statements: CheckedStatement[]): number | null {
  const claims = statements.filter((s) => s.unmetNeed)
  if (!claims.length) return null
  return claims.some((s) => s.verified && s.pageKind !== 'vendor_comparison') ? 1 : 0
}

/** Requirements with a way to check them and no unresolved vague wording. */
export function testableRate({ requirements }: Extraction): number | null {
  const testable = requirements.filter((r) => r.criteria.length > 0 && [r.text, ...r.criteria].every((t) => vagueWords(t).length === 0))
  return share(testable.length, requirements.length)
}

/** Must-have requirements tied to a design part and a task. */
export function traceability({ requirements }: Extraction): number | null {
  const musts = requirements.filter((r) => r.priority === 'must' && r.kind === 'functional')
  return share(musts.filter((r) => r.design.trim() && r.task.trim()).length, musts.length)
}

/** The share of the must-have facts that the spec states, as an LLM of another family reads it. */
export async function intentMatch(markdown: string, profile: string, facts: string[]) {
  const prompt = [
    `What the user wants:\n${profile}`,
    `Facts the specification must contain:\n${facts.map((f, i) => `${i + 1}. ${f}`).join('\n')}`,
    specBlock(markdown),
  ].join('\n\n')
  const out = await once('intent', prompt, () => callAgent(intentJudge, { role: 'evaluator', prompt, schema: IntentOutput, stage: 'eval' }))
  const missed = facts.filter((_, i) => !out.facts.some((f) => f.number === i + 1 && f.met))
  return { score: share(facts.length - missed.length, facts.length), missed }
}

/** What a developer would have to ask before starting. Fewer is better. */
export async function openQuestions(markdown: string) {
  const out = await once('developer', markdown, () => callAgent(developer, { role: 'evaluator', prompt: specBlock(markdown), schema: DeveloperOutput, stage: 'eval' }))
  return out.questions.filter((q) => q.blocking).map((q) => q.question)
}
