import { createScorer, notScorable } from '@mastra/core/evals'
import {
  checkStatements,
  differentiatorSupport,
  extract,
  intentMatch,
  openQuestions,
  sourceValidity,
  testableRate,
  traceability,
  unsupportedRate,
} from '@/eval/measure'
import type { VariantInput, VariantOutput } from '@/mastra/workflows/baselines/shared'

/**
 * The quality scorers of the experiments (planning/06-evaluation.md). Time, tokens and question
 * counts need no scorer: every variant reports them in its output.
 */

/** A spec of a run that stopped half way, or with nothing to measure, is left out of the averages. */
function scorer(id: string, description: string, measure: (markdown: string, run: { input?: unknown; groundTruth?: unknown }) => Promise<number | { score: number; note: string } | null>) {
  return createScorer<VariantInput, VariantOutput>({ id, description })
    .preprocess(async ({ run }) => {
      if (!run.output?.completed) return notScorable('The pipeline did not finish.')
      const result = await measure(run.output.markdown, run)
      if (result === null) return notScorable('The specification has nothing of this kind.')
      return typeof result === 'number' ? { score: result, note: '' } : result
    })
    .generateScore(({ results }) => results.preprocessStepResult.score)
    .generateReason(({ results }) => results.preprocessStepResult.note)
}

export const scorers = {
  unsupportedStatementRate: scorer('unsupported-statement-rate', 'Statements about products or technologies without a verified source (lower is better).', async (markdown) =>
    unsupportedRate(await checkStatements(markdown)),
  ),
  sourceValidity: scorer('source-validity', 'Cited sources whose page holds the quote and supports the statement.', async (markdown) => sourceValidity(await checkStatements(markdown))),
  differentiatorSupport: scorer('differentiator-support', 'A claimed unmet need has independent support.', async (markdown) => differentiatorSupport(await checkStatements(markdown))),
  testableRequirementRate: scorer('testable-requirement-rate', 'Requirements that can be verified.', async (markdown) => testableRate(await extract(markdown))),
  traceabilityCoverage: scorer('traceability-coverage', 'Must-have requirements with a design part and a task.', async (markdown) => traceability(await extract(markdown))),
  intentMatch: scorer('intent-match', 'Must-have facts of the user that the spec states.', async (markdown, run) => {
    const facts = (run.groundTruth as { mustHave?: string[] } | undefined)?.mustHave
    if (!facts?.length) return null
    const { score, missed } = await intentMatch(markdown, (run.input as VariantInput).userProfile ?? '(not given)', facts)
    return score === null ? null : { score, note: missed.length ? `Missed: ${missed.join('; ')}` : '' }
  }),
  openImplementerQuestions: scorer('open-implementer-questions', 'Blocking questions a developer would have to ask (lower is better).', async (markdown) => {
    const questions = await openQuestions(markdown)
    return { score: questions.length, note: questions.join(' | ') }
  }),
}

export const SCORER_IDS = Object.values(scorers).map((s) => s.id)
