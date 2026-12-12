import { createProject } from '@/db/repo/projects'
import { listDecisions } from '@/db/repo/decisions'
import { implementedPipelineStages, runAll, type Deps, type StageId, type StageOutcome } from '@/orchestrator/stages'
import { loadUseCases, type UseCase } from './use-cases'

export type UseCaseRun = {
  useCaseId: string
  projectId: string
  outcomes: StageOutcome[]
  /** Decisions answered during the run, by who answered them. */
  decisions: { total: number; byActor: Record<string, number> }
  ok: boolean
}

/**
 * Stub of the evaluation runner: one fresh project per use case, then the pipeline unattended.
 * Without an explicit stage list it runs every pipeline stage implemented so far (S1 and S2 at M3).
 * M9 replaces this with Mastra experiments.
 */
export async function runAllUseCases(
  options: {
    mode?: 'auto' | 'simulated'
    userId?: string
    useCases?: UseCase[]
    stages?: readonly StageId[]
  } = {},
  deps: Deps = {},
): Promise<UseCaseRun[]> {
  const { mode = 'simulated', userId = 'eval', useCases = loadUseCases(), stages = implementedPipelineStages() } = options
  const runs: UseCaseRun[] = []
  for (const useCase of useCases) {
    const project = await createProject(userId, {
      title: `Eval: ${useCase.id}`,
      ideaText: useCase.idea,
      budgetUsd: useCase.resources.apiBudgetUsd > 0 ? useCase.resources.apiBudgetUsd : undefined,
    })
    const outcomes = await runAll(project.id, mode, { userProfile: useCase.profile, stages }, deps)
    const decisions = await listDecisions(project.id)
    const byActor: Record<string, number> = {}
    for (const d of decisions) byActor[d.decidedBy ?? 'pending'] = (byActor[d.decidedBy ?? 'pending'] ?? 0) + 1
    runs.push({
      useCaseId: useCase.id,
      projectId: project.id,
      outcomes,
      decisions: { total: decisions.length, byActor },
      ok: outcomes.length === stages.length && outcomes.every((o) => o.status === 'success'),
    })
  }
  return runs
}
