import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { modelLabel } from '@/config/models'
import { judgeInput } from '@/domain/judge-input'
import { JUDGES, JUDGE_NAMES, aggregateJudges, judgeOutput, tidyFindings } from '@/domain/judges'
import { Finding, JudgeId } from '@/domain/schemas'
import { judges } from '../agents/judges'
import { promptVersion } from '../prompts/load'
import { callAgent } from './shared/call-agent'
import { specStore } from './shared/spec-store'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's9'

/** All one judge gets. Nothing in it comes from another judge. */
const Task = z.object({
  projectId: z.string(),
  versionId: z.string(),
  versionNumber: z.number(),
  startedAt: z.string(),
  judge: JudgeId,
  prompt: z.string(),
  /** Turns the keys a judge names back into card ids. */
  idByKey: z.record(z.string(), z.string()),
})

const Report = z.object({
  judge: JudgeId,
  model: z.string(),
  promptVersion: z.string(),
  findings: z.array(Finding),
  scores: z.record(z.string(), z.number()),
  raw: z.unknown(),
  error: z.string().optional(),
})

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

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const prepare = createStep({
  id: 'prepare-judges',
  inputSchema: StageInput,
  outputSchema: z.array(Task),
  execute: async ({ inputData, writer }) => {
    const snapshot = await specStore().latestSnapshot(inputData.projectId)
    if (!snapshot) throw new Error('There is no saved specification to judge. Run step 8 first.')
    const project = await stageData().loadContext(inputData.projectId)
    const data = await specStore().load(snapshot.id)
    const subject = { title: project.title, idea: project.ideaText, data }
    const idByKey = Object.fromEntries(data.cards.map((c) => [c.key, c.id]))
    const startedAt = new Date().toISOString()
    await writer?.custom({ type: 'data-progress', data: { message: `${JUDGES.length} judges are reading version ${snapshot.number}, each on its own` } })
    return JUDGES.map((judge) => ({
      projectId: inputData.projectId,
      versionId: snapshot.id,
      versionNumber: snapshot.number,
      startedAt,
      judge,
      prompt: judgeInput(judge, subject),
      idByKey,
    }))
  },
})

/** One judge. A judge that fails is reported as such; the others still count. */
const runJudge = createStep({
  id: 'run-judge',
  inputSchema: Task,
  outputSchema: Report,
  execute: async ({ inputData: task, writer }) => {
    const { judge } = task
    const role = `judge:${judge}` as const
    const base = { judge, model: modelLabel(role), promptVersion: promptVersion(`judge-${judge}`) }
    try {
      const out = await callAgent(judges[judge], { role, prompt: task.prompt, schema: judgeOutput(judge), projectId: task.projectId, stage: STAGE })
      const findings = tidyFindings(out, task.idByKey)
      await writer?.custom({ type: 'data-progress', data: { message: `${JUDGE_NAMES[judge]} judge: ${findings.length} findings` } })
      return { ...base, findings, scores: out.scores as Record<string, number>, raw: out }
    } catch (error) {
      console.error(`The ${judge} judge failed:`, error)
      await writer?.custom({ type: 'data-progress', data: { message: `${JUDGE_NAMES[judge]} judge failed` } })
      return { ...base, findings: [], scores: {}, raw: null, error: message(error).slice(0, 500) }
    }
  },
})

const aggregate = createStep({
  id: 'aggregate-judges',
  inputSchema: z.array(Report),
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
