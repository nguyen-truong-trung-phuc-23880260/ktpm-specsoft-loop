import { MODELS } from '@/config/models'
import type { Switches } from '@/config/variant'

/** The pipelines the evaluation compares (planning/06-evaluation.md, "Pipelines to compare"). */

export type VariantId = 'B1' | 'B2' | 'FULL' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6'

export type Variant = {
  id: VariantId
  name: string
  /** Key of the workflow on the Mastra instance. */
  workflow: string
  /** What the full pipeline does without in this variant. */
  switches?: Switches
}

export const VARIANTS: readonly Variant[] = [
  { id: 'B1', name: 'Single-shot', workflow: 'baselineSingleShot' },
  { id: 'B2', name: 'Research + single pass', workflow: 'baselineResearch' },
  { id: 'FULL', name: 'Full pipeline', workflow: 'fullPipeline', switches: {} },
  { id: 'A1', name: 'No quote or support checks', workflow: 'ablationNoEvidenceChecks', switches: { skipEvidenceChecks: true } },
  { id: 'A2', name: 'One judge', workflow: 'ablationOneJudge', switches: { judges: ['readiness'] } },
  { id: 'A3', name: 'Ask every question', workflow: 'ablationAskEverything', switches: { askEverything: true } },
  { id: 'A4', name: 'Re-judge everything on revision', workflow: 'ablationRerunAll', switches: { rerunAllJudges: true } },
  // All five judges on the generator's model, so its family grades its own writing.
  { id: 'A5', name: 'All judges on one model', workflow: 'ablationOneJudgeModel', switches: { judgeModel: MODELS.generator } },
  { id: 'A6', name: 'No checks in code', workflow: 'ablationNoRuleChecks', switches: { skipRuleChecks: true } },
]
