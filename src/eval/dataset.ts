import type { Mastra } from '@mastra/core'
import { loadUseCases, USE_CASES_DATASET_NAME } from './use-cases'

/**
 * Makes sure the Mastra dataset `use-cases-v1` exists and holds the use cases, then returns its id.
 * Safe to call repeatedly: an existing dataset is reused and items are added only once.
 *
 * Item input has the shape every pipeline variant takes (`{ idea, mode, userProfile }`);
 * ground truth is the list of must-have facts.
 */
export async function ensureUseCaseDataset(mastra: Mastra): Promise<string> {
  const useCases = loadUseCases()
  const { datasets } = await mastra.datasets.list({ perPage: false, filters: { name: USE_CASES_DATASET_NAME } })
  const existing = datasets.find((d) => d.name === USE_CASES_DATASET_NAME)
  const dataset = existing
    ? await mastra.datasets.get({ id: existing.id })
    : await mastra.datasets.create({
        name: USE_CASES_DATASET_NAME,
        description: 'Research ideas with hidden user profiles and must-have spec facts (planning/06-evaluation.md).',
      })

  // Passing page/perPage returns the paginated shape (the type is a union with a deprecated bare array).
  const { items } = (await dataset.listItems({ page: 0, perPage: 500 })) as { items: Array<{ metadata?: unknown }> }
  const have = new Set(items.map((i) => (i.metadata as { useCaseId?: string } | undefined)?.useCaseId))
  const missing = useCases.filter((u) => !have.has(u.id))
  if (missing.length > 0) {
    await dataset.addItems({
      items: missing.map((u) => ({
        input: { idea: u.idea, mode: 'simulated', userProfile: u.profile },
        groundTruth: { mustHave: u.mustHave },
        metadata: { useCaseId: u.id, domain: u.domain, resources: u.resources },
      })),
    })
  }
  return dataset.id
}
