import { InMemoryStore } from '@mastra/core/storage'
import { afterEach, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import { setScholar, resetScholar } from '@/lib/scholar'
import { createMastra } from '@/mastra/create'
import { resetDecisionLog, setDecisionLog } from '@/mastra/workflows/shared/decision-log'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { resetRelatedWorkStore, setRelatedWorkStore } from '@/related-work/store'
import { memoryDecisionLog } from './helpers/memory-decision-log'
import { memoryStageData } from './helpers/memory-stage-data'
import { fakeScholar, memoryRelatedWork, paper } from './helpers/memory-related-work'
import { rephrasing } from './helpers/scripted-agents'
import { OPRO_TEXT, fabricated, noIds, opro, scriptedS3 } from './helpers/scripted-s3'
import { scriptedModel } from './helpers/scripted-model'

const IDEA = 'I want to optimise prompts over multiple rounds to reduce hallucination when an LLM extracts information from papers.'

function setup(options: { results?: Record<string, ReturnType<typeof paper>[]>; texts?: Record<string, string>; notes?: string[]; extraction?: (title: string) => unknown; verdict?: string } = {}) {
  const decisions = memoryDecisionLog()
  const stage = memoryStageData({ ideaText: IDEA, rephrasing: { ...rephrasing(1), confirmed: true, attempts: 1 } })
  stage.state.cards = [
    { id: 'c1', key: 'P-1', type: 'problem', title: 'LLMs invent facts', body: 'Output contains unsupported claims.', status: 'CONFIRMED', stale: false, confidence: 0.8, sourceIds: [] },
  ]
  setDecisionLog(decisions.log)
  setStageData(stage.data)
  const matrix = memoryRelatedWork()
  setRelatedWorkStore(matrix.store)
  const scholar = fakeScholar({
    results: options.results ?? { 'prompt optimization': [opro, fabricated, noIds], 'hallucination extraction': [opro] },
    known: { '10.48550/arxiv.2309.03409': opro, '2309.03409': opro },
    texts: options.texts ?? { '10.48550/arxiv.2309.03409': OPRO_TEXT },
    notes: options.notes,
  })
  setScholar(scholar.port)

  const script = scriptedS3(options)
  const seen = script.seen
  const respond = (promptJson: string) => script.respond(promptJson) ?? (() => { throw new Error('Unexpected prompt') })()
  for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
  const workflow = createMastra({ storage: new InMemoryStore() }).getWorkflow('s3RelatedWork')
  return { workflow, matrix, scholar, stage, seen }
}

async function run(workflow: ReturnType<typeof setup>['workflow']) {
  const r = await workflow.createRun()
  return r.start({ inputData: { projectId: 'p1', mode: 'auto' } })
}

describe('S3 Related work (scripted model, fake scholar, no database)', () => {
  afterEach(() => {
    resetDecisionLog()
    resetStageData()
    resetModels()
    resetScholar()
    resetRelatedWorkStore()
  })

  it('builds the matrix from real papers, with a found quote for every displayed cell', async () => {
    const { workflow, matrix, scholar } = setup()
    const result = await run(workflow)
    expect(result.status).toBe('success')
    if (result.status !== 'success') return

    // Duplicate and unknown-card queries were tidied before searching.
    expect(scholar.calls.search).toEqual(['prompt optimization', 'hallucination extraction'])
    expect(result.result).toMatchObject({ candidates: 3, rows: 1, cellsShown: 3, cellsUnsupported: 0 })

    expect(matrix.rows).toHaveLength(1)
    const row = matrix.rows[0]
    expect(row.source.title).toBe('Large Language Models as Optimizers')
    expect(row.source.credibility?.level).toBeDefined()
    for (const cell of Object.values(row.cells)) {
      expect(cell.found).toBe(true)
      expect(cell.status).toBe('VERIFIED')
      expect(cell.passage).toBeTruthy()
    }
  })

  it('REJECTS a fabricated reference: its DOI is unknown to the registry, so it never reaches the matrix', async () => {
    const { workflow, matrix } = setup()
    const result = await run(workflow)
    if (result.status !== 'success') throw new Error('stage failed')
    expect(result.result.rejected).toEqual([{ title: fabricated.title, reason: 'No registry knows 10.9999/fake.2024.001.' }])
    expect(matrix.rows.map((r) => r.source.title)).not.toContain(fabricated.title)
  })

  it('drops the papers the screener finds irrelevant', async () => {
    const { workflow, scholar } = setup()
    await run(workflow)
    expect(scholar.calls.resolve).not.toContain('Unrelated paper about cooking')
  })

  it('marks a cell UNSUPPORTED, not a fact, when its quote is not in the paper', async () => {
    const { workflow, matrix } = setup({
      extraction: () => ({
        whatItDid: { text: 'It trains a reward model with human labels.', quote: 'a reward model trained on thousands of human preference labels guides the search' },
        feedbackUsed: { text: '', quote: '' },
        openProblem: { text: 'The authors name the context window as a limit.', quote: 'Our method is limited by the context window, and we do not tune the optimizer prompt for every task.' },
      }),
    })
    const result = await run(workflow)
    if (result.status !== 'success') throw new Error('stage failed')
    const { cells } = matrix.rows[0]
    expect(cells.whatItDid).toMatchObject({ found: false, status: 'UNSUPPORTED', problem: 'The quote was not found in the paper.' })
    expect(cells.feedbackUsed.status).toBe('NONE')
    expect(cells.openProblem.status).toBe('VERIFIED')
    expect(result.result).toMatchObject({ cellsShown: 1, cellsUnsupported: 1 })
  })

  it('does not show a cell whose quote is real but does not support the statement', async () => {
    const { workflow, matrix } = setup({ verdict: 'NOT_ENOUGH_INFO' })
    const result = await run(workflow)
    if (result.status !== 'success') throw new Error('stage failed')
    expect(Object.values(matrix.rows[0].cells).map((c) => c.status)).toEqual(['UNSUPPORTED', 'UNSUPPORTED', 'UNSUPPORTED'])
    expect(result.result.cellsShown).toBe(0)
  })

  it('sends the extractor passages including the limitations, and never the whole paper', async () => {
    const { workflow, seen } = setup({ texts: { '10.48550/arxiv.2309.03409': `${OPRO_TEXT} ${'More filler text here. '.repeat(2000)} References [1] A. Author.` } })
    await run(workflow)
    expect(seen.extractorPrompts[0]).toContain('limited by the context window')
    expect(seen.extractorPrompts[0].length).toBeLessThan(25_000)
  })

  it('fails with a clear reason when no search found anything, naming the rate-limited provider', async () => {
    const { workflow } = setup({ results: {}, notes: ['Semantic Scholar: api.semanticscholar.org is rate-limiting requests (HTTP 429)'] })
    const result = await run(workflow)
    expect(result.status).toBe('failed')
    expect(String((result as { error?: { message?: string } }).error?.message ?? (result as { error?: unknown }).error)).toMatch(/found no papers.*rate-limiting/)
  })

  it('survives a provider being down: the stage succeeds and reports it', async () => {
    const { workflow } = setup({ notes: ['Semantic Scholar: api.semanticscholar.org is rate-limiting requests (HTTP 429)'] })
    const result = await run(workflow)
    if (result.status !== 'success') throw new Error('stage failed')
    expect(result.result.notes).toEqual(['Semantic Scholar: api.semanticscholar.org is rate-limiting requests (HTTP 429)'])
  })

  it('keeps rows the user added when the stage runs again, and replaces the system rows', async () => {
    const { workflow, matrix } = setup()
    await run(workflow)
    const user = { ...matrix.rows[0], id: 'user-row', addedBy: 'user' as const, source: { ...matrix.rows[0].source, title: 'Added by the user', externalIds: { doi: '10.1/user' } } }
    matrix.rows.push(user)
    await run(workflow)
    expect(matrix.rows.map((r) => r.id)).toContain('user-row')
    expect(matrix.rows.filter((r) => r.addedBy === 'system')).toHaveLength(1)
  })
})
