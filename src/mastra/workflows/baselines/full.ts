import { createStep, createWorkflow } from '@mastra/core/workflows'
import { switches, withSwitches, type Switches } from '@/config/variant'
import { latestJudgeRound } from '@/db/repo/judges'
import { getProject } from '@/db/repo/projects'
import { loadSpecData } from '@/db/repo/versions'
import { renderSections } from '@/domain/render-spec'
import { VARIANTS } from '@/eval/variants'
import { runAll, type Deps } from '@/orchestrator/stages'
import { specStore } from '../shared/spec-store'
import { createEvalProject, questionsOf, usageOf, VariantInput, VariantOutput } from './shared'
import { specText } from './text'

/** The last judge round in the few numbers the ablations compare. */
async function judgingOf(projectId: string): Promise<VariantOutput['judging']> {
  const round = await latestJudgeRound(projectId)
  if (!round) return null
  const done = round.reports.filter((r) => !r.error)
  const findings = done.flatMap((r) => r.findings)
  const scores = done.flatMap((r) => Object.values(r.scores))
  return {
    judges: done.length,
    findings: findings.length,
    major: findings.filter((f) => f.severity === 'MAJOR').length,
    meanScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    consensus: round.consensus.length,
    disagreements: round.disagreements.length,
  }
}

/** All 10 stages unattended for one idea, with parts switched off for an ablation. */
function pipeline(variant: string, wanted: Switches) {
  const run = createStep({
    id: 'run-pipeline',
    inputSchema: VariantInput,
    outputSchema: VariantOutput,
    execute: async ({ inputData, mastra }) =>
      // Switches set by the caller (a test, a manual run) stay on top of the variant's.
      withSwitches({ ...switches(), ...wanted }, async () => {
        const startedAt = Date.now()
        const project = await createEvalProject(variant, inputData)
        const outcomes = await runAll(project.id, inputData.mode as 'auto' | 'simulated', { userProfile: inputData.userProfile }, { mastra: mastra as Deps['mastra'] })
        const failed = outcomes.find((o) => o.status !== 'success')

        const snapshot = await specStore().latestSnapshot(project.id)
        const data = await loadSpecData(snapshot?.id ?? (await getProject(project.id)).currentVersionId!)
        return {
          variant,
          projectId: project.id,
          completed: !failed,
          error: failed?.error,
          title: project.title,
          markdown: specText(renderSections(data, { neutral: true })),
          spec: data,
          usage: await usageOf(project.id, startedAt),
          questions: await questionsOf(project.id),
          judging: await judgingOf(project.id),
        }
      }),
  })
  return createWorkflow({ id: `evaluation-${variant.toLowerCase()}`, inputSchema: VariantInput, outputSchema: VariantOutput })
    .then(run)
    .commit()
}

/** `fullPipeline` and the ablations, keyed as `src/eval/variants.ts` names them. */
export const pipelineVariants = Object.fromEntries(VARIANTS.flatMap((v) => (v.switches ? [[v.workflow, pipeline(v.id, v.switches)]] : [])))
