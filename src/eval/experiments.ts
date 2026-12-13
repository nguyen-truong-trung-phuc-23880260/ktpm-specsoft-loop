import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Mastra } from '@mastra/core'
import { modelLabel, type ModelRole } from '@/config/models'
import { JUDGES } from '@/domain/judges'
import { SCORER_IDS } from '@/mastra/scorers'
import type { VariantOutput } from '@/mastra/workflows/baselines/shared'
import { ensureUseCaseDataset } from './dataset'
import { loadUseCases, USE_CASES_DATASET_NAME, type UseCase } from './use-cases'
import { VARIANTS, type Variant, type VariantId } from './variants'

/** Runs the pipeline variants over the use cases as Mastra experiments and keeps what each gave. */

export type ItemRecord = {
  useCaseId: string
  /** Why the experiment item itself failed (the target threw). */
  error: string | null
  output: Omit<VariantOutput, 'spec'> | null
  /** null: nothing to score, or the scorer failed (`error`). */
  scores: Record<string, { score: number | null; reason: string | null; error: string | null }>
}

export type RunRecord = {
  variant: VariantId
  repeat: number
  experimentId: string
  finishedAt: string
  models: Record<string, string>
  items: ItemRecord[]
}

export type ExperimentOptions = {
  /** Folder of this run. A variant and repeat that are already there are not run again. */
  dir: string
  variants?: VariantId[]
  useCases?: UseCase[]
  repeats?: number
  /** Items run at once. */
  concurrency?: number
  onProgress?: (line: string) => void
}

export const runFile = (dir: string, variant: VariantId, repeat: number) => join(dir, 'raw', `${variant}-r${repeat}.json`)

const ROLES: ModelRole[] = ['generator', 'fast', 'verifier', 'evaluator', ...JUDGES.map((j) => `judge:${j}` as const)]

/** A part of the use cases gets its own dataset, since an experiment runs every item of one. */
function datasetName(useCases: UseCase[]): string {
  const ids = useCases.map((u) => u.id)
  if (ids.length === loadUseCases().length) return USE_CASES_DATASET_NAME
  return `${USE_CASES_DATASET_NAME}-${createHash('sha1').update(ids.join()).digest('hex').slice(0, 8)}`
}

export function variantsOf(ids?: string[]): Variant[] {
  if (!ids?.length) return [...VARIANTS]
  return ids.map((id) => {
    const variant = VARIANTS.find((v) => v.id === id.trim().toUpperCase())
    if (!variant) throw new Error(`Unknown variant "${id}". There are: ${VARIANTS.map((v) => v.id).join(', ')}.`)
    return variant
  })
}

/** The structured spec stays in the database; the report needs the text. */
function withoutSpec(output: VariantOutput): Omit<VariantOutput, 'spec'> {
  const rest: Partial<VariantOutput> = { ...output }
  delete rest.spec
  return rest as Omit<VariantOutput, 'spec'>
}

export async function runExperiments(mastra: Mastra, options: ExperimentOptions): Promise<void> {
  const useCases = options.useCases ?? loadUseCases()
  const variants = variantsOf(options.variants)
  const repeats = options.repeats ?? 1
  const say = options.onProgress ?? (() => {})
  mkdirSync(join(options.dir, 'raw'), { recursive: true })

  const datasetId = await ensureUseCaseDataset(mastra, useCases, datasetName(useCases))
  const dataset = await mastra.datasets.get({ id: datasetId })
  const listed = (await dataset.listItems({ page: 0, perPage: 500 })) as { items: { id: string; metadata?: { useCaseId?: string } }[] }
  const useCaseOf = new Map(listed.items.map((i) => [i.id, i.metadata?.useCaseId ?? i.id]))

  // Repeat by repeat, so that a run that is stopped early has every variant at least once.
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const variant of variants) {
      const file = runFile(options.dir, variant.id, repeat)
      if (existsSync(file)) {
        say(`${variant.id} run ${repeat}: already there (delete ${file} to run it again)`)
        continue
      }
      say(`${variant.id} run ${repeat}: ${variant.name}, ${useCases.length} items`)
      const summary = await dataset.startExperiment({
        name: `${variant.id}-${repeat}-${new Date().toISOString().slice(0, 16)}`,
        metadata: { variant: variant.id, repeat },
        targetType: 'workflow',
        targetId: variant.workflow,
        scorers: SCORER_IDS,
        maxConcurrency: options.concurrency ?? 1,
      })
      const items = summary.results.map((result): ItemRecord => {
        const output = result.output as VariantOutput | null
        return {
          useCaseId: useCaseOf.get(result.itemId) ?? result.itemId,
          error: result.error?.message ?? null,
          output: output ? withoutSpec(output) : null,
          scores: Object.fromEntries(result.scores.map((s) => [s.scorerId, { score: s.score, reason: s.reason, error: s.error }])),
        }
      })
      const record: RunRecord = {
        variant: variant.id,
        repeat,
        experimentId: summary.experimentId,
        finishedAt: new Date().toISOString(),
        models: Object.fromEntries(ROLES.map((role) => [role, modelLabel(role)])),
        items,
      }
      writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
      const done = items.filter((i) => i.output?.completed).length
      say(`${variant.id} run ${repeat}: ${done} of ${items.length} finished`)
    }
  }
}

export function loadRuns(dir: string): RunRecord[] {
  return VARIANTS.flatMap((v) => {
    const runs: RunRecord[] = []
    for (let repeat = 1; existsSync(runFile(dir, v.id, repeat)); repeat++) {
      runs.push(JSON.parse(readFileSync(runFile(dir, v.id, repeat), 'utf8')) as RunRecord)
    }
    return runs
  })
}
