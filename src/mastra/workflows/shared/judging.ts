import { z } from 'zod'
import { switches } from '@/config/variant'
import { modelLabel } from '@/config/models'
import { judgeInput } from '@/domain/judge-input'
import { JUDGE_NAMES, judgeOutput, tidyFindings } from '@/domain/judges'
import { Finding, JudgeId } from '@/domain/schemas'
import { judges as agents } from '../../agents/judges'
import { promptVersion } from '../../prompts/load'
import { callAgent } from './call-agent'
import { specStore, type SnapshotRef } from './spec-store'
import { stageData } from './stage-data'

/** Asking the judges about one saved version: S9, and S10 for those whose area changed. */

/** All one judge gets. Nothing in it comes from another judge. */
export const JudgeTask = z.object({
  projectId: z.string(),
  versionId: z.string(),
  versionNumber: z.number(),
  startedAt: z.string(),
  judge: JudgeId,
  prompt: z.string(),
  /** Turns the keys a judge names back into card ids. */
  idByKey: z.record(z.string(), z.string()),
})
export type JudgeTask = z.infer<typeof JudgeTask>

export const JudgeRun = z.object({
  judge: JudgeId,
  model: z.string(),
  promptVersion: z.string(),
  findings: z.array(Finding),
  scores: z.record(z.string(), z.number()),
  raw: z.unknown(),
  error: z.string().optional(),
})
export type JudgeRun = z.infer<typeof JudgeRun>

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function judgeTasks(projectId: string, snapshot: SnapshotRef, judges: readonly JudgeId[]): Promise<JudgeTask[]> {
  const project = await stageData().loadContext(projectId)
  const data = await specStore().load(snapshot.id)
  const subject = { title: project.title, idea: project.ideaText, data, ruleChecks: !switches().skipRuleChecks }
  const idByKey = Object.fromEntries(data.cards.map((c) => [c.key, c.id]))
  const startedAt = new Date().toISOString()
  return judges.map((judge) => ({ projectId, versionId: snapshot.id, versionNumber: snapshot.number, startedAt, judge, prompt: judgeInput(judge, subject), idByKey }))
}

/** One judge. A judge that fails is reported as such; the others still count. */
export async function runJudgeTask(task: JudgeTask, stage: string, progress: (message: string) => Promise<unknown>): Promise<JudgeRun> {
  const { judge } = task
  const role = `judge:${judge}` as const
  const base = { judge, model: modelLabel(role), promptVersion: promptVersion(`judge-${judge}`) }
  try {
    const out = await callAgent(agents[judge], { role, prompt: task.prompt, schema: judgeOutput(judge), projectId: task.projectId, stage })
    const findings = tidyFindings(out, task.idByKey)
    await progress(`${JUDGE_NAMES[judge]} judge: ${findings.length} findings`)
    return { ...base, findings, scores: out.scores as Record<string, number>, raw: out }
  } catch (error) {
    console.error(`The ${judge} judge failed:`, error)
    await progress(`${JUDGE_NAMES[judge]} judge failed`)
    return { ...base, findings: [], scores: {}, raw: null, error: message(error).slice(0, 500) }
  }
}
