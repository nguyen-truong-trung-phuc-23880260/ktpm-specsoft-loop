import { AsyncLocalStorage } from 'node:async_hooks'
import type { JudgeId } from '@/domain/schemas'

/**
 * Parts of the pipeline that an evaluation run switches off (planning/06-evaluation.md, the
 * ablations A1 to A6). The app never sets any, so it always runs the full pipeline. The switches
 * hold for one run and everything it starts, so experiments can run side by side.
 */
export type Switches = {
  /** A1: no quote check and no support check; a statement is taken as written. */
  skipEvidenceChecks?: boolean
  /** A2: only these judges are asked. */
  judges?: readonly JudgeId[]
  /** A3: every question is asked, none is assumed. */
  askEverything?: boolean
  /** A4: a revision asks every judge again, whatever changed. */
  rerunAllJudges?: boolean
  /** A5: all judges use this model. */
  judgeModel?: string
  /** A6: no requirement or design checks in code. */
  skipRuleChecks?: boolean
}

const active = new AsyncLocalStorage<Switches>()

export const switches = (): Switches => active.getStore() ?? {}

export function withSwitches<T>(wanted: Switches, run: () => Promise<T>): Promise<T> {
  return active.run(wanted, run)
}
