import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import {
  CELL_KEYS,
  CheckInput,
  QueryPlan,
  QueryPurpose,
  ResearchCells,
  ScreenOutput,
  Subject,
  groupBySubject,
  isShownAsFact,
  tidyQueries,
  type ScreenedPage,
} from '@/domain/research'
import { DecisionMode } from '@/domain/schemas'
import { dedupePages, isAllowedUrl, PageHit } from '@/domain/web-page'
import { web } from '@/lib/web'
import { buildRow, checkPages, screenPages } from '@/research/pipeline'
import { research, type RowInput } from '@/research/store'
import { queryPlanner } from '../agents/query-planner'
import { callAgent } from './shared/call-agent'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's3'
const SEARCH_LIMIT = 8
const SCREEN_BATCH = 8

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

const Rejection = z.object({ url: z.string(), reason: z.string() })

export const S3Output = z.object({
  /** Distinct pages found by the searches. */
  candidates: z.number(),
  /** Rows of the comparison table, one per product or technology. */
  rows: z.number(),
  /** Cells that may be shown as facts (a quote was found on the page) and cells that may not. */
  cellsShown: z.number(),
  cellsUnsupported: z.number(),
  /** Pages that were dropped, with the reason. */
  rejected: z.array(Rejection),
  /** Searches and calls that failed. */
  notes: z.array(z.string()),
})

const KEY_CARD_TYPES = new Set(['problem', 'target_user', 'goal', 'feature', 'constraint'])

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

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

const Planned = Ctx.extend({ queries: z.array(z.object({ text: z.string(), purpose: QueryPurpose })) })

const planQueries = createStep({
  id: 'plan-queries',
  inputSchema: Ctx,
  outputSchema: Planned,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: 'Planning what to search for' } })
    const plan = await callAgent(queryPlanner, { role: 'generator', prompt: inputData.brief, schema: QueryPlan, projectId: inputData.projectId, stage: STAGE })
    const queries = tidyQueries(plan, new Set(inputData.cards.map((c) => c.id)))
    // No fallback to the idea's own words: queries leave our server, so only generic keywords may go.
    if (queries.length === 0) throw new Error('No search queries could be planned, so nothing was searched. Run the step again.')
    await writer?.custom({ type: 'data-progress', data: { message: `Searching with ${queries.length} queries` } })
    return { ...inputData, queries: queries.map(({ text, purpose }) => ({ text, purpose })) }
  },
})

const SearchResult = z.object({ hits: z.array(PageHit), notes: z.array(z.string()) })

const search = createStep({
  id: 'search',
  inputSchema: z.object({ query: z.string() }),
  outputSchema: SearchResult,
  execute: async ({ inputData, writer, abortSignal }) => {
    const { hits, notes } = await web().search(inputData.query, { limit: SEARCH_LIMIT, signal: abortSignal })
    await writer?.custom({ type: 'data-progress', data: { message: `"${inputData.query}": ${hits.length} results` } })
    return { hits, notes }
  },
})

const Candidate = z.object({ id: z.string(), page: PageHit })
const Collected = z.object({ ctx: Ctx, candidates: z.array(Candidate), notes: z.array(z.string()) })

const collect = createStep({
  id: 'collect',
  inputSchema: z.object({ ctx: Ctx, results: z.array(SearchResult) }),
  outputSchema: Collected,
  execute: async ({ inputData, writer }) => {
    const notes = [...new Set(inputData.results.flatMap((r) => r.notes))]
    const pages = dedupePages(inputData.results.flatMap((r) => r.hits)).filter((p) => isAllowedUrl(p.url))
    if (pages.length === 0) {
      throw new Error(`The searches found no pages.${notes.length ? ` ${notes.join('; ')}` : ''}`)
    }
    for (const note of notes) await writer?.custom({ type: 'data-progress', data: { message: `A search failed: ${note}` } })
    await writer?.custom({ type: 'data-progress', data: { message: `Found ${pages.length} distinct pages` } })
    return { ctx: inputData.ctx, candidates: pages.map((page, i) => ({ id: `w${i + 1}`, page })), notes }
  },
})

const Screened = z.object({ results: ScreenOutput.shape.results, failed: z.string().optional() })

const screenBatch = createStep({
  id: 'screen-batch',
  inputSchema: z.object({ projectId: z.string(), brief: z.string(), items: z.array(Candidate) }),
  outputSchema: Screened,
  execute: async ({ inputData, writer }) => {
    await writer?.custom({ type: 'data-progress', data: { message: `Screening ${inputData.items.length} pages` } })
    const { projectId, brief } = inputData
    const items = inputData.items.map(({ id, page }) => ({ id, url: page.url, title: page.title, snippet: page.snippet }))
    try {
      return await screenPages({ projectId, brief, stage: STAGE }, items)
    } catch (error) {
      return { results: [], failed: message(error) }
    }
  },
})

const Selected = z.object({
  ctx: Ctx,
  subjects: z.array(Subject),
  candidates: z.number(),
  rejected: z.array(Rejection),
  notes: z.array(z.string()),
})

const select = createStep({
  id: 'select',
  inputSchema: z.object({ screened: z.array(Screened) }),
  outputSchema: Selected,
  execute: async ({ inputData, getStepResult, writer, abortSignal }) => {
    const { ctx, candidates, notes } = getStepResult(collect)
    const failures = inputData.screened.flatMap((s) => (s.failed ? [s.failed] : []))
    if (failures.length === inputData.screened.length) throw new Error(`No page could be screened. ${failures[0]}`)

    const byId = new Map(inputData.screened.flatMap((s) => s.results).map((r) => [r.id, r]))
    const screened: ScreenedPage[] = candidates.flatMap(({ id, page }) => {
      const r = byId.get(id)
      return r ? [{ ...page, relevance: r.relevance, subjectName: r.subjectName, subjectKind: r.subjectKind }] : []
    })
    const context = [ctx.idea, ...getStepResult(planQueries).queries.map((q) => q.text)]
    const grouped = groupBySubject(screened, new Date(), context)
    await writer?.custom({ type: 'data-progress', data: { message: `Reading the pages of ${grouped.length} products and technologies` } })
    const checked = await checkPages(grouped, abortSignal)
    const all = [...notes, ...failures.map((f) => `Some pages were not screened: ${f}`), ...checked.notes]
    for (const r of checked.rejected) await writer?.custom({ type: 'data-progress', data: { message: `Dropped ${r.url}: ${r.reason}` } })
    for (const note of checked.notes) await writer?.custom({ type: 'data-progress', data: { message: note } })
    return { ctx, subjects: checked.subjects, candidates: candidates.length, rejected: checked.rejected, notes: all }
  },
})

const RowResult = z.object({
  subject: Subject,
  cells: ResearchCells.nullable(),
  checks: z.array(CheckInput),
  failed: z.string().optional(),
})

const extractRow = createStep({
  id: 'extract-row',
  inputSchema: z.object({ projectId: z.string(), idea: z.string(), subject: Subject }),
  outputSchema: RowResult,
  execute: async ({ inputData, writer, abortSignal }) => {
    const { subject } = inputData
    await writer?.custom({ type: 'data-progress', data: { message: `Reading about ${subject.name}` } })
    try {
      // The pages were read a moment ago, so this comes from the cache; the texts stay out of the run's state.
      const read = await web().readPages(subject.pages.map((p) => p.url), { signal: abortSignal })
      const texts = new Map(read.pages.map((p) => [p.url, p.text]))
      const pages = subject.pages.flatMap((p) => (texts.has(p.url) ? [{ url: p.url, title: p.title, pageKind: p.pageKind, text: texts.get(p.url)! }] : []))
      const row = await buildRow({ projectId: inputData.projectId, idea: inputData.idea, stage: STAGE }, { name: subject.name, kind: subject.kind, pages })
      return { subject, cells: row.cells, checks: row.checks }
    } catch (error) {
      // One row that can't be filled must not fail the stage; it is reported instead.
      return { subject, cells: null, checks: [], failed: message(error) }
    }
  },
})

const saveRows = createStep({
  id: 'save-rows',
  inputSchema: z.object({ extracted: z.array(RowResult) }),
  outputSchema: S3Output,
  execute: async ({ inputData, getStepResult, writer }) => {
    const { ctx, candidates, rejected, notes } = getStepResult(select)
    const failures = inputData.extracted.filter((e) => e.failed)
    const good = inputData.extracted.filter((e): e is typeof e & { cells: ResearchCells } => !e.failed && e.cells !== null)
    if (good.length === 0 && failures.length > 0) {
      throw new Error(`No row could be filled. ${failures[0].failed}`)
    }
    const rows: RowInput[] = good.map((e) => ({
      subjectName: e.subject.name,
      subjectKind: e.subject.kind,
      relevance: e.subject.relevance,
      addedBy: 'system',
      pages: e.subject.pages.map((p) => ({ url: p.url, title: p.title, pageKind: p.pageKind, publishedAt: p.publishedAt, trust: p.trust })),
      cells: e.cells,
      checks: e.checks,
    }))
    // A run that found nothing because something failed must not wipe the table an earlier run made.
    const keepOld = rows.length === 0 && (notes.length > 0 || rejected.length > 0)
    await research().saveRows(ctx.projectId, ctx.versionId, rows, { replaceSystem: !keepOld })

    const statuses = good.flatMap((e) => CELL_KEYS.map((k) => e.cells[k].status)).filter((s) => s !== 'NONE')
    await writer?.custom({ type: 'data-progress', data: { message: keepOld ? 'Nothing could be read; earlier rows are kept' : `Saved ${rows.length} rows` } })
    return {
      candidates,
      rows: rows.length,
      cellsShown: statuses.filter(isShownAsFact).length,
      cellsUnsupported: statuses.filter((s) => s === 'UNSUPPORTED').length,
      rejected,
      notes: [...notes, ...failures.map((f) => `Could not read about ${f.subject.name}: ${f.failed}`)],
    }
  },
})

/**
 * S3 Market and technology research (planning/04-pipeline.md): query planner -> web search -> clean
 * up -> screener -> group by subject -> read pages -> extractor with quotes -> quote check and support
 * check -> save. Runs the same in every mode: it asks the user nothing.
 */
export const s3Research = createWorkflow({ id: 's3-research', inputSchema: StageInput, outputSchema: S3Output })
  .then(loadContext)
  .then(planQueries)
  .map(async ({ inputData }) => inputData.queries.map((q) => ({ query: q.text })))
  .foreach(search, { concurrency: 3 })
  .map(async ({ inputData, getStepResult }) => ({ ctx: getStepResult(loadContext), results: inputData }))
  .then(collect)
  .map(async ({ inputData }) => {
    const { ctx, candidates } = inputData
    const batches = []
    for (let i = 0; i < candidates.length; i += SCREEN_BATCH) {
      batches.push({ projectId: ctx.projectId, brief: ctx.brief, items: candidates.slice(i, i + SCREEN_BATCH) })
    }
    return batches
  })
  .foreach(screenBatch, { concurrency: 3 })
  .map(async ({ inputData }) => ({ screened: inputData }))
  .then(select)
  .map(async ({ inputData }) => inputData.subjects.map((subject) => ({ projectId: inputData.ctx.projectId, idea: inputData.ctx.idea, subject })))
  .foreach(extractRow, { concurrency: 3 })
  .map(async ({ inputData }) => ({ extracted: inputData }))
  .then(saveRows)
  .commit()
