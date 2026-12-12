import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { CredibilitySchema } from '@/domain/credibility'
import { dedupePapers, PaperMeta } from '@/domain/paper'
import {
  CheckInput,
  MAX_PAPERS,
  MIN_RELEVANCE,
  MatrixCells,
  QueryPlan,
  ScreenOutput,
  isShownAsFact,
  tidyQueries,
  CELL_KEYS,
} from '@/domain/related-work'
import { DecisionMode } from '@/domain/schemas'
import { scholar } from '@/lib/scholar'
import { buildPaperRow, credibilityOf, verifyExistence } from '@/related-work/pipeline'
import { relatedWork, type RowInput } from '@/related-work/store'
import { queryPlanner } from '../agents/query-planner'
import { screener } from '../agents/screener'
import { callAgent } from './shared/call-agent'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's3'
const SEARCH_LIMIT = 8
const SCREEN_BATCH = 8
const ABSTRACT_FOR_SCREENING = 900

const Ctx = z.object({
  projectId: z.string(),
  versionId: z.string(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
  idea: z.string(),
  /** The idea, its confirmed reading and the key cards, as the prompts see them. */
  brief: z.string(),
  cards: z.array(z.object({ id: z.string(), type: z.string(), title: z.string() })),
})
type Ctx = z.infer<typeof Ctx>

const Candidate = z.object({ id: z.string(), paper: PaperMeta, credibility: CredibilitySchema })
const Rejection = z.object({ title: z.string(), reason: z.string() })

export const S3Output = z.object({
  /** Distinct papers found by the searches. */
  candidates: z.number(),
  /** Papers read in full, one matrix row each. */
  rows: z.number(),
  /** Cells that may be shown as facts (a quote was found in the paper) and cells that may not. */
  cellsShown: z.number(),
  cellsUnsupported: z.number(),
  rejected: z.array(Rejection),
  /** Providers that were rate-limited or down, and papers that could not be read. */
  notes: z.array(z.string()),
})

const KEY_CARD_TYPES = new Set(['problem', 'research_question', 'gap_candidate', 'contribution', 'claim', 'constraint'])

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const data = stageData()
    const project = await data.loadContext(inputData.projectId)
    const versionId = inputData.versionId ?? project.workingVersionId
    const cards = (await data.listCards(versionId)).filter((c) => KEY_CARD_TYPES.has(c.type) && c.status !== 'MISSING')
    await writer?.custom({ type: 'data-progress', data: { message: 'Reading your idea and cards' } })
    const brief = [
      `The user's idea:\n${project.ideaText}`,
      project.rephrasing ? `The agreed plain-language reading:\n${project.rephrasing.plainLanguage}` : '',
      cards.length ? `Cards (id, type, title: text):\n${cards.map((c) => `- ${c.id} (${c.type}) ${c.title}: ${c.body}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    return {
      projectId: inputData.projectId,
      versionId,
      mode: inputData.mode,
      userProfile: inputData.userProfile,
      idea: project.ideaText,
      brief,
      cards: cards.map((c) => ({ id: c.id, type: c.type, title: c.title })),
    }
  },
})

const Planned = Ctx.extend({ queries: z.array(z.object({ text: z.string(), forCardId: z.string().optional() })) })

const planQueries = createStep({
  id: 'plan-queries',
  inputSchema: Ctx,
  outputSchema: Planned,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Planning what to search for' } })
    const plan = await callAgent(queryPlanner, { role: 'generator', prompt: inputData.brief, schema: QueryPlan, projectId: inputData.projectId, stage: STAGE })
    let queries = tidyQueries(plan, new Set(inputData.cards.map((c) => c.id)))
    // A planner that returns nothing usable must not leave the stage with nothing to search.
    if (queries.length === 0) queries = [{ text: inputData.idea.split(/\s+/).slice(0, 12).join(' '), why: 'the idea itself' }]
    await writer?.custom({ type: 'data-progress', data: { message: `Searching with ${queries.length} queries` } })
    return { ...inputData, queries: queries.map(({ text, forCardId }) => ({ text, forCardId })) }
  },
})

const SearchJob = z.object({ query: z.string() })
const SearchResult = z.object({ query: z.string(), papers: z.array(PaperMeta), notes: z.array(z.string()) })

const search = createStep({
  id: 'search',
  inputSchema: SearchJob,
  outputSchema: SearchResult,
  execute: async ({ inputData, writer, abortSignal }) => {
    const { papers, notes } = await scholar().searchAll(inputData.query, SEARCH_LIMIT, abortSignal)
    await writer?.custom({ type: 'data-progress', data: { message: `"${inputData.query}": ${papers.length} results` } })
    return { query: inputData.query, papers, notes }
  },
})

const Collected = z.object({ ctx: Ctx, candidates: z.array(Candidate), notes: z.array(z.string()) })

const collect = createStep({
  id: 'collect',
  inputSchema: z.object({ ctx: Ctx, results: z.array(SearchResult) }),
  outputSchema: Collected,
  execute: async ({ inputData, writer }) => {
    const notes = [...new Set(inputData.results.flatMap((r) => r.notes))]
    const unique = dedupePapers(inputData.results.flatMap((r) => r.papers)).filter((p) => p.title && !p.retracted)
    if (unique.length === 0) {
      throw new Error(`The searches found no papers.${notes.length ? ` ${notes.join('; ')}` : ''}`)
    }
    const candidates = unique.map((paper, i) => ({ id: `p${i + 1}`, paper, credibility: credibilityOf(paper) }))
    for (const note of notes) await writer?.custom({ type: 'data-progress', data: { message: `Skipped: ${note}` } })
    await writer?.custom({ type: 'data-progress', data: { message: `Found ${candidates.length} distinct papers` } })
    return { ctx: inputData.ctx, candidates, notes }
  },
})

const ScreenJob = z.object({
  projectId: z.string(),
  brief: z.string(),
  items: z.array(z.object({ id: z.string(), title: z.string(), year: z.number().nullable(), abstract: z.string().nullable() })),
})

const screenBatch = createStep({
  id: 'screen-batch',
  inputSchema: ScreenJob,
  outputSchema: ScreenOutput,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: `Screening ${inputData.items.length} papers` } })
    return callAgent(screener, {
      role: 'fast',
      prompt: `${inputData.brief}\n\nPapers:\n${JSON.stringify(inputData.items, null, 2)}`,
      schema: ScreenOutput,
      projectId: inputData.projectId,
      stage: STAGE,
    })
  },
})

const Selected = z.object({
  ctx: Ctx,
  selected: z.array(z.object({ paper: PaperMeta, credibility: CredibilitySchema, relevance: z.number(), reason: z.string() })),
  candidates: z.number(),
  rejected: z.array(Rejection),
  notes: z.array(z.string()),
})

const select = createStep({
  id: 'select',
  inputSchema: z.object({ screened: z.array(ScreenOutput) }),
  outputSchema: Selected,
  execute: async ({ inputData, getStepResult, abortSignal, writer }) => {
    const { ctx, candidates, notes } = getStepResult(collect)
    const scores = new Map(inputData.screened.flatMap((s) => s.results).map((r) => [r.id, r]))
    const ranked = candidates
      .map((c) => ({ ...c, relevance: scores.get(c.id)?.relevance ?? 0, reason: scores.get(c.id)?.reason ?? 'not screened' }))
      .sort((a, b) => b.relevance - a.relevance || b.credibility.score - a.credibility.score)

    // Relevant papers first; if the idea is niche and few pass, widen to relevance 1 so the matrix is not empty.
    let pool = ranked.filter((r) => r.relevance >= MIN_RELEVANCE)
    if (pool.length < 6) pool = ranked.filter((r) => r.relevance >= 1).slice(0, 6)

    // Layer 1: every paper that goes in the matrix must exist, with the metadata we hold.
    const selected: z.infer<typeof Selected>['selected'] = []
    const rejected: z.infer<typeof Selected>['rejected'] = []
    for (const r of pool) {
      if (selected.length >= MAX_PAPERS) break
      const existence = await verifyExistence(r.paper, { signal: abortSignal })
      if (existence.ok) selected.push({ paper: existence.paper, credibility: r.credibility, relevance: r.relevance, reason: r.reason })
      else rejected.push({ title: r.paper.title, reason: existence.reason })
    }
    for (const r of rejected) await writer?.custom({ type: 'data-progress', data: { message: `Rejected "${r.title.slice(0, 60)}": ${r.reason}` } })
    await writer?.custom({ type: 'data-progress', data: { message: `Reading ${selected.length} papers${rejected.length ? ` (${rejected.length} rejected)` : ''}` } })
    return { ctx, selected, candidates: candidates.length, rejected, notes }
  },
})

const ExtractJob = z.object({
  projectId: z.string(),
  idea: z.string(),
  paper: PaperMeta,
  credibility: CredibilitySchema,
  relevance: z.number(),
})
const ExtractResult = z.object({
  paper: PaperMeta,
  credibility: CredibilitySchema,
  relevance: z.number(),
  cells: MatrixCells.nullable(),
  checks: z.array(CheckInput),
  failed: z.string().optional(),
  note: z.string().optional(),
})

const extractRow = createStep({
  id: 'extract-row',
  inputSchema: ExtractJob,
  outputSchema: ExtractResult,
  execute: async ({ inputData, writer, abortSignal }) => {
    const { paper, credibility, relevance } = inputData
    await writer?.custom({ type: 'data-progress', data: { message: `Reading "${paper.title.slice(0, 70)}"` } })
    try {
      const row = await buildPaperRow({ projectId: inputData.projectId, idea: inputData.idea, stage: STAGE }, paper, { signal: abortSignal })
      return { paper, credibility, relevance, cells: row.cells, checks: row.checks, note: row.note }
    } catch (error) {
      // One unreadable paper must not fail the stage; it is reported instead.
      return { paper, credibility, relevance, cells: null, checks: [], failed: error instanceof Error ? error.message : String(error) }
    }
  },
})

const saveMatrix = createStep({
  id: 'save-matrix',
  inputSchema: z.object({ extracted: z.array(ExtractResult) }),
  outputSchema: S3Output,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { ctx, candidates, rejected, notes } = getStepResult(select)
    const failures = inputData.extracted.filter((e) => e.failed)
    const good = inputData.extracted.filter((e): e is typeof e & { cells: MatrixCells } => !e.failed && e.cells !== null)
    if (good.length === 0 && failures.length > 0) {
      throw new Error(`No paper could be read. ${failures[0].failed}`)
    }
    const rows: RowInput[] = good.map((e) => ({
      paper: e.paper,
      credibility: e.credibility,
      relevance: e.relevance,
      cells: e.cells,
      checks: e.checks,
      addedBy: 'system',
    }))
    await relatedWork().saveRows(ctx.projectId, ctx.versionId, rows, { replaceSystem: true })

    const statuses = good.flatMap((e) => CELL_KEYS.map((k) => e.cells[k].status)).filter((s) => s !== 'NONE')
    await writer?.custom({ type: 'data-progress', data: { message: `Saved ${rows.length} rows` } })
    return {
      candidates,
      rows: rows.length,
      cellsShown: statuses.filter(isShownAsFact).length,
      cellsUnsupported: statuses.filter((s) => s === 'UNSUPPORTED').length,
      rejected,
      notes: [...notes, ...failures.map((f) => `Could not read "${f.paper.title.slice(0, 60)}": ${f.failed}`), ...good.filter((e) => e.note).map((e) => `"${e.paper.title.slice(0, 60)}": ${e.note}`)],
    }
  },
})

/**
 * S3 Related work (planning/04-pipeline.md): query planner -> search three providers -> dedupe and
 * credibility -> screener -> existence check -> extractor with quotes -> quote verification and
 * support check -> save. Runs the same in every mode: it asks the user nothing.
 */
export const s3RelatedWork = createWorkflow({ id: 's3-related-work', inputSchema: StageInput, outputSchema: S3Output })
  .then(loadContext)
  .then(planQueries)
  .map(async ({ inputData }) => inputData.queries.map((q) => ({ query: q.text })))
  .foreach(search, { concurrency: 3 })
  .map(async ({ inputData, getStepResult }) => ({ ctx: getStepResult(loadContext), results: inputData }))
  .then(collect)
  .map(async ({ inputData }) => {
    const items = inputData.candidates.map((c) => ({
      id: c.id,
      title: c.paper.title,
      year: c.paper.year,
      abstract: c.paper.abstract ? c.paper.abstract.slice(0, ABSTRACT_FOR_SCREENING) : null,
    }))
    const jobs: z.infer<typeof ScreenJob>[] = []
    for (let i = 0; i < items.length; i += SCREEN_BATCH) {
      jobs.push({ projectId: inputData.ctx.projectId, brief: inputData.ctx.brief, items: items.slice(i, i + SCREEN_BATCH) })
    }
    return jobs
  })
  .foreach(screenBatch, { concurrency: 3 })
  .map(async ({ inputData }) => ({ screened: inputData }))
  .then(select)
  .map(async ({ inputData }) =>
    inputData.selected.map((s) => ({ projectId: inputData.ctx.projectId, idea: inputData.ctx.idea, paper: s.paper, credibility: s.credibility, relevance: s.relevance })),
  )
  .foreach(extractRow, { concurrency: 3 })
  .map(async ({ inputData }) => ({ extracted: inputData }))
  .then(saveMatrix)
  .commit()
