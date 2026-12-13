import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { switches } from '@/config/variant'
import { JUDGES, aggregateJudges } from '@/domain/judges'
import { JudgeRun, JudgeTask, judgeTasks, runJudgeTask } from './shared/judging'
import { specStore } from './shared/spec-store'
import { StageInput } from './shared/stage-input'

const STAGE = 's9'

export const S9Output = z.object({
  round: z.number(),
  /** The number of the version that was judged. */
  version: z.number(),
  reports: z.number(),
  /** Judges that gave no report. */
  failed: z.array(z.string()),
  findings: z.number(),
  consensus: z.number(),
  disagreements: z.number(),
})

const prepare = createStep({
  id: 'prepare-judges',
  inputSchema: StageInput,
  outputSchema: z.array(JudgeTask),
  execute: async ({ inputData, writer }) => {
    const snapshot = await specStore().latestSnapshot(inputData.projectId)
    if (!snapshot) throw new Error('There is no saved specification to judge. Run step 8 first.')
    const judges = switches().judges ?? JUDGES
    await writer?.custom({ type: 'data-progress', data: { message: `${judges.length} judges are reading version ${snapshot.number}, each on its own` } })
    return judgeTasks(inputData.projectId, snapshot, judges)
  },
})

const runJudge = createStep({
  id: 'run-judge',
  inputSchema: JudgeTask,
  outputSchema: JudgeRun,
  execute: async ({ inputData: task, writer }) =>
    runJudgeTask(task, STAGE, async (message) => writer?.custom({ type: 'data-progress', data: { message } })),
})

const aggregate = createStep({
  id: 'aggregate-judges',
  inputSchema: z.array(JudgeRun),
  outputSchema: S9Output,
  execute: async ({ inputData: reports, getStepResult }) => {
    const [{ versionId, versionNumber, startedAt }] = getStepResult(prepare)
    const done = reports.filter((r) => !r.error)
    if (!done.length) throw new Error(`No judge could review the specification. ${[...new Set(reports.map((r) => r.error))].join(' ')}`)
    const result = aggregateJudges(done)
    const round = await specStore().saveJudgeRound(versionId, { startedAt: new Date(startedAt), reports, aggregate: result })
    return {
      round,
      version: versionNumber,
      reports: done.length,
      failed: reports.filter((r) => r.error).map((r) => r.judge),
      findings: done.reduce((n, r) => n + r.findings.length, 0),
      consensus: result.consensus.length,
      disagreements: result.disagreements.length,
    }
  },
})

/** S9 Independent judges: five in parallel, each with its own input and model, then aggregation in code. */
export const s9Judges = createWorkflow({ id: 's9-judges', inputSchema: StageInput, outputSchema: S9Output })
  .then(prepare)
  .foreach(runJudge, { concurrency: JUDGES.length })
  .then(aggregate)
  .commit()
