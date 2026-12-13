import { InMemoryStore } from '@mastra/core/storage'
import { describe, expect, it } from 'vitest'
import { VERDICTS, evaluateJudge, loadQuoteSupportDataset, scoreVerdicts, type Judge } from '@/eval/quote-support'
import { ensureQuoteSupportDataset } from '@/eval/dataset'
import { createMastra } from '@/mastra/create'

describe('quote-support dataset', () => {
  const data = loadQuoteSupportDataset()

  // Loading fails when a passage is not a verbatim part of its page's excerpt.
  it('has at least 100 items, every label, and passages that are verbatim from real pages', () => {
    expect(data.items.length).toBeGreaterThanOrEqual(100)
    for (const label of VERDICTS) expect(data.items.filter((i) => i.label === label).length).toBeGreaterThanOrEqual(4)
    expect(data.sources.length).toBeGreaterThanOrEqual(8)
    expect(data.sources.every((s) => s.url.startsWith('https://'))).toBe(true)
    expect(new Set(data.items.map((i) => i.statement)).size).toBe(data.items.length)
  })

  it('has the hard negatives of planning/06-evaluation.md', () => {
    const kinds = new Set(data.items.filter((i) => i.label !== 'SUPPORTS').map((i) => i.kind))
    for (const kind of ['changed_price_or_limit', 'some_to_all', 'planned_as_existing', 'rival_claim']) expect(kinds, kind).toContain(kind)
  })

  it('is honest that no human has reviewed the labels yet', () => {
    expect(data.review).toMatch(/DRAFT.*No person has reviewed/)
  })

  it('pairs each wrong statement with a right one about the same passage (hard negatives)', () => {
    const byPassage = new Map<string, Set<string>>()
    for (const i of data.items) byPassage.set(i.passage, (byPassage.get(i.passage) ?? new Set()).add(i.label))
    const mixed = [...byPassage.values()].filter((labels) => labels.has('SUPPORTS') && labels.size > 1)
    expect(mixed.length).toBeGreaterThanOrEqual(5)
  })

  it('loads into a Mastra dataset once, however often it is called', async () => {
    const mastra = createMastra({ storage: new InMemoryStore() })
    const id = await ensureQuoteSupportDataset(mastra)
    expect(await ensureQuoteSupportDataset(mastra)).toBe(id)
    const dataset = await mastra.datasets.get({ id })
    const { pagination } = (await dataset.listItems({ page: 0, perPage: 10 })) as { pagination: { total: number } }
    expect(pagination.total).toBe(data.items.length)
  })
})

describe('scoring', () => {
  const oracle: Judge = async (batch) => batch.map((b) => ({ id: b.id, verdict: data().find((i) => i.id === b.id)!.label }))
  const data = () => loadQuoteSupportDataset().items

  it('a perfect judge scores 100% with no false accepts', async () => {
    const report = await evaluateJudge(oracle)
    expect(report).toMatchObject({ accuracy: 1, falseAccepts: 0, overclaims: 0, missing: 0 })
    expect(Object.values(report.recall).every((r) => r === 1)).toBe(true)
  })

  it('a judge that approves everything is caught: perfect recall on SUPPORTS but many false accepts and overclaims', async () => {
    const report = await evaluateJudge(async (batch) => batch.map((b) => ({ id: b.id, verdict: 'SUPPORTS' as const })))
    const items = data()
    expect(report.recall.SUPPORTS).toBe(1)
    expect(report.falseAccepts).toBe(items.filter((i) => i.label === 'NOT_ENOUGH_INFO' || i.label === 'CONTRADICTS').length)
    expect(report.overclaims).toBe(items.filter((i) => i.label === 'PARTIAL').length)
    expect(report.accuracy).toBeLessThan(0.5)
  })

  it('counts items the judge skipped as wrong', () => {
    const items = data().slice(0, 4)
    const report = scoreVerdicts(items, new Map([[items[0].id, items[0].label]]))
    expect(report).toMatchObject({ total: 4, missing: 3, accuracy: 0.25 })
  })

  it('ignores answers for ids that were not asked', async () => {
    const report = await evaluateJudge(async () => [{ id: 'nope', verdict: 'SUPPORTS' }], { items: data().slice(0, 3) })
    expect(report.missing).toBe(3)
  })
})
