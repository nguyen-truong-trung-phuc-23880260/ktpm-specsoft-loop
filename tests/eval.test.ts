import { InMemoryStore } from '@mastra/core/storage'
import { describe, expect, it } from 'vitest'
import { ensureUseCaseDataset } from '@/eval/dataset'
import { loadUseCases } from '@/eval/use-cases'
import { createMastra } from '@/mastra/create'

describe('use-case dataset (no database)', () => {
  it('has 20 to 40 valid use cases including the brief example, with unique ids', () => {
    const cases = loadUseCases()
    expect(cases.length).toBeGreaterThanOrEqual(20)
    expect(cases.length).toBeLessThanOrEqual(40)
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length)
    expect(cases.some((c) => c.idea.includes('missed appointments'))).toBe(true)
    expect(new Set(cases.map((c) => c.domain)).size).toBeGreaterThanOrEqual(4)
  })

  it('loads into a Mastra dataset once, however often it is called', async () => {
    const mastra = createMastra({ storage: new InMemoryStore() })
    const id = await ensureUseCaseDataset(mastra)
    expect(await ensureUseCaseDataset(mastra)).toBe(id)

    const dataset = await mastra.datasets.get({ id })
    const { items, pagination } = (await dataset.listItems({ page: 0, perPage: 50 })) as {
      items: Array<{ input: { idea: string; mode: string; userProfile: string }; groundTruth: { mustHave: string[] } }>
      pagination: { total: number }
    }
    expect(pagination.total).toBe(loadUseCases().length)
    expect(items.every((i) => i.input.mode === 'simulated' && i.input.userProfile && i.groundTruth.mustHave.length > 0)).toBe(true)
  })
})
