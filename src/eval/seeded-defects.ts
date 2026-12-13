import { z } from 'zod'
import { judgeInput, type JudgeSubject } from '@/domain/judge-input'
import { CRITERIA, JUDGES, judgeOutput, type JudgeOutput } from '@/domain/judges'
import { CostItem, estimateOf, feasibilityInputs } from '@/domain/plan'
import { CELL_KEYS, type CellKey } from '@/domain/research'
import type { SpecCheck, SpecData } from '@/domain/render-spec'
import { CardType, EvidenceVerdict, JudgeId, LinkRelation, Resources, type Card } from '@/domain/schemas'
import { PageKind, SubjectKind } from '@/domain/web-page'
import { judges as agents } from '@/mastra/agents/judges'
import { callAgent } from '@/mastra/workflows/shared/call-agent'
import raw from './datasets/seeded-defects.v1.json'

/**
 * Seeded-defect specs (planning/06-evaluation.md): sound specifications and variants with exactly
 * one injected defect. They measure which judge finds what, and how harsh each is on a sound spec.
 */

const DatasetCard = z.object({ key: z.string(), type: CardType, title: z.string(), body: z.string(), data: z.record(z.string(), z.unknown()).optional() })
const DatasetLink = z.tuple([z.string(), LinkRelation, z.string()])
const Cell = z.object({ text: z.string(), quote: z.string() })
const Row = z.object({ id: z.string(), name: z.string(), kind: SubjectKind, source: z.string(), cells: z.partialRecord(z.enum(CELL_KEYS), Cell) })
const Check = z.object({
  id: z.string(),
  card: z.string().optional(),
  row: z.string().optional(),
  field: z.string(),
  statement: z.string(),
  source: z.string(),
  quote: z.string(),
  verdict: EvidenceVerdict,
})
const Source = z.object({ id: z.string(), url: z.string(), pageKind: PageKind })

const BaseSpec = z.object({
  id: z.string(),
  title: z.string(),
  idea: z.string(),
  plainLanguage: z.string(),
  limits: Resources,
  costs: z.array(CostItem),
  cards: z.array(DatasetCard),
  links: z.array(DatasetLink),
  sources: z.array(Source),
  research: z.array(Row),
  checks: z.array(Check),
})
type BaseSpec = z.infer<typeof BaseSpec>

const Change = z.discriminatedUnion('op', [
  /** New title or body, and fields of `data` to replace. */
  z.object({ op: z.literal('edit'), card: z.string(), title: z.string().optional(), body: z.string().optional(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal('remove'), card: z.string() }),
  z.object({ op: z.literal('add'), card: DatasetCard, links: z.array(DatasetLink) }),
  z.object({ op: z.literal('unlink'), link: DatasetLink }),
  /** A statement that no longer matches its quote; the recorded verdict stays, as if the check had erred. */
  z.object({ op: z.literal('cell'), row: z.string(), cell: z.enum(CELL_KEYS), text: z.string() }),
  z.object({ op: z.literal('row'), row: Row, check: Check }),
  z.object({ op: z.literal('source'), source: z.string(), pageKind: PageKind, url: z.string() }),
])

export const SeededItem = z.object({
  id: z.string(),
  spec: z.string(),
  defect: z.string(),
  description: z.string(),
  /** The judges whose area the defect is in. */
  judges: z.array(JudgeId).min(1),
  /** A finding hits the defect when it names one of these cards or uses one of these words. */
  expect: z.object({ cards: z.array(z.string()).optional(), mentions: z.array(z.string()).optional() }),
  changes: z.array(Change).min(1),
})
export type SeededItem = z.infer<typeof SeededItem>

export const SeededDataset = z.object({
  name: z.string(),
  version: z.number(),
  created: z.string(),
  description: z.string(),
  specs: z.array(BaseSpec),
  items: z.array(SeededItem),
})

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} is not there`)
  return value
}

const CHECK_FIELD: Record<CellKey, string> = { whatItDoes: 'what_it_does', audience: 'audience', pricing: 'pricing', limitation: 'limitation' }

/** The spec with the changes of one item, as the judges are shown a real one. */
export function buildSubject(base: BaseSpec, changes: SeededItem['changes'] = []): JudgeSubject {
  const spec = structuredClone(base)
  const card = (key: string) => must(spec.cards.find((c) => c.key === key), `${spec.id}: card ${key}`)
  for (const change of changes) {
    if (change.op === 'edit') {
      const target = card(change.card)
      target.title = change.title ?? target.title
      target.body = change.body ?? target.body
      if (change.data) target.data = { ...target.data, ...change.data }
    } else if (change.op === 'remove') {
      card(change.card)
      spec.cards = spec.cards.filter((c) => c.key !== change.card)
      spec.links = spec.links.filter(([from, , to]) => from !== change.card && to !== change.card)
    } else if (change.op === 'add') {
      spec.cards.push(change.card)
      spec.links.push(...change.links)
    } else if (change.op === 'unlink') {
      const index = spec.links.findIndex((l) => l.join(' ') === change.link.join(' '))
      if (index < 0) throw new Error(`${spec.id}: link ${change.link.join(' ')} is not there`)
      spec.links.splice(index, 1)
    } else if (change.op === 'cell') {
      const row = must(spec.research.find((r) => r.id === change.row), `${spec.id}: row ${change.row}`)
      must(row.cells[change.cell], `${spec.id}: cell ${change.cell}`).text = change.text
      must(spec.checks.find((c) => c.row === change.row && c.field === CHECK_FIELD[change.cell]), `${spec.id}: check of ${change.cell}`).statement = change.text
    } else if (change.op === 'row') {
      spec.research.push(change.row)
      spec.checks.push(change.check)
    } else {
      const source = must(spec.sources.find((s) => s.id === change.source), `${spec.id}: source ${change.source}`)
      source.pageKind = change.pageKind
      source.url = change.url
    }
  }

  const source = (id: string) => must(spec.sources.find((s) => s.id === id), `${spec.id}: source ${id}`)
  const cards: Card[] = spec.cards.map((c) => ({ ...c, id: c.key, status: 'PROPOSED', stale: false, sourceIds: [] }))
  const links = spec.links.map(([from, relation, to], i) => ({ id: `l${i}`, fromCardId: from, toCardId: to, relation }))
  const checks: SpecCheck[] = spec.checks.map((c) => ({
    id: c.id,
    cardId: c.card ?? null,
    rowId: c.row ?? null,
    field: c.field,
    statement: c.statement,
    quote: c.quote,
    quoteFound: true,
    verdict: c.verdict,
    url: source(c.source).url,
    pageKind: source(c.source).pageKind,
  }))
  const research: NonNullable<SpecData['research']> = spec.research.map((row) => {
    const url = source(row.source).url
    const cells = {} as NonNullable<SpecData['research']>[number]['cells']
    for (const key of CELL_KEYS) {
      const cell = row.cells[key]
      cells[key] = cell ? { ...cell, status: 'VERIFIED', url, warnings: [] } : { text: '', quote: '', status: 'NONE', warnings: [] }
    }
    return { id: row.id, name: row.name, kind: row.kind, url, cells }
  })
  const data: SpecData = {
    cards,
    links,
    checks,
    research,
    feasibility: {
      inputs: feasibilityInputs(spec.limits, spec.costs),
      estimate: estimateOf({ cards, links, limits: spec.limits, costs: spec.costs }),
      suggestions: [],
      stale: false,
    },
    rephrasing: { plainLanguage: spec.plainLanguage, confirmed: true, glossary: [] },
  }
  return { title: spec.title, idea: spec.idea, data }
}

/** The dataset, validated: unique ids, and every change applies to the spec it names. */
export function loadSeededDataset() {
  const data = SeededDataset.parse(raw)
  const ids = new Set<string>()
  for (const item of data.items) {
    if (ids.has(item.id)) throw new Error(`Duplicate item id ${item.id}`)
    ids.add(item.id)
    buildSubject(must(data.specs.find((s) => s.id === item.spec), `${item.id}: spec ${item.spec}`), item.changes)
  }
  return data
}

export type Reviewer = (judge: JudgeId, prompt: string) => Promise<JudgeOutput>

/** The production judges. */
export const agentReviewer: Reviewer = async (judge, prompt) =>
  (await callAgent(agents[judge], { role: `judge:${judge}`, prompt, schema: judgeOutput(judge), stage: 'eval' })) as JudgeOutput

/** Whether a finding is about the seeded defect. A suggestion does not count as finding it. */
export function hits(finding: JudgeOutput['findings'][number], expect: SeededItem['expect']): boolean {
  if (finding.severity === 'SUGGESTION') return false
  const named = finding.cards.some((c) => expect.cards?.includes(c.trim().toUpperCase()))
  const text = `${finding.issue} ${finding.reason} ${finding.suggestion}`.toLowerCase()
  return named || !!expect.mentions?.some((m) => text.includes(m.toLowerCase()))
}

export type ItemResult = {
  id: string
  defect: string
  expected: JudgeId[]
  caughtBy: JudgeId[]
  /** Judges that hit it although they say the same about the sound spec. */
  alsoOnSound: JudgeId[]
  failed: JudgeId[]
  /** What each judge said, to check the scoring by eye. */
  findings: Findings
}

type Findings = Partial<Record<JudgeId, JudgeOutput['findings']>>

export type JudgeScore = {
  /** Defects in its area that it reviewed, and how many of those it found. */
  expected: number
  caught: number
  recall: number
  /** Share of its MAJOR findings on seeded specs that are about the seeded defect. */
  precision: number | null
  /** How harsh it is on the sound specs. */
  majorOnSound: number
  scoreOnSound: number | null
  failed: number
}

export type SeededReport = {
  items: ItemResult[]
  /** Share of the defects found by at least one judge of their area. */
  recall: number
  judges: Partial<Record<JudgeId, JudgeScore>>
  /** The findings on each sound spec: a MAJOR one there is harshness, or a flaw in the spec. */
  sound: Record<string, Findings>
}

export type SeededOptions = {
  items?: SeededItem[]
  /** `expected` asks only the judges whose area the defect is in; `all` also measures the others. */
  ask?: 'all' | 'expected'
  onProgress?: (line: string) => void
}

/** Runs the judges over the sound specs and then over each seeded one. */
export async function evaluateJudges(review: Reviewer, options: SeededOptions = {}): Promise<SeededReport> {
  const data = loadSeededDataset()
  const items = options.items ?? data.items
  const asked = (item: SeededItem) => (options.ask === 'expected' ? item.judges : [...JUDGES])

  const run = async (subject: JudgeSubject, ids: JudgeId[], label: string) => {
    const results = await Promise.all(
      ids.map(async (judge) => {
        try {
          return [judge, await review(judge, judgeInput(judge, subject))] as const
        } catch (error) {
          options.onProgress?.(`${label}: the ${judge} judge failed: ${error instanceof Error ? error.message : error}`)
          return [judge, null] as const
        }
      }),
    )
    return new Map(results)
  }

  const sound = new Map<string, Awaited<ReturnType<typeof run>>>()
  for (const spec of data.specs) {
    const needed = [...new Set(items.filter((i) => i.spec === spec.id).flatMap(asked))]
    if (!needed.length) continue
    sound.set(spec.id, await run(buildSubject(spec), needed, spec.id))
    options.onProgress?.(`sound spec "${spec.id}" reviewed`)
  }

  const results: ItemResult[] = []
  const major = new Map<JudgeId, { hit: number; all: number }>()
  for (const [i, item] of items.entries()) {
    const spec = data.specs.find((s) => s.id === item.spec)!
    const outputs = await run(buildSubject(spec, item.changes), asked(item), item.id)
    const result: ItemResult = { id: item.id, defect: item.defect, expected: item.judges, caughtBy: [], alsoOnSound: [], failed: [], findings: {} }
    for (const [judge, output] of outputs) {
      if (!output) {
        result.failed.push(judge)
        continue
      }
      result.findings[judge] = output.findings
      const count = major.get(judge) ?? { hit: 0, all: 0 }
      for (const f of output.findings.filter((f) => f.severity === 'MAJOR')) {
        count.all++
        if (hits(f, item.expect)) count.hit++
      }
      major.set(judge, count)
      if (!output.findings.some((f) => hits(f, item.expect))) continue
      result.caughtBy.push(judge)
      if (sound.get(item.spec)?.get(judge)?.findings.some((f) => hits(f, item.expect))) result.alsoOnSound.push(judge)
    }
    results.push(result)
    options.onProgress?.(`${i + 1}/${items.length} ${item.id}: found by ${result.caughtBy.join(', ') || 'nobody'}`)
  }

  const judges: SeededReport['judges'] = {}
  for (const judge of JUDGES) {
    const onSound = [...sound.values()].flatMap((outputs) => outputs.get(judge) ?? [])
    const count = major.get(judge)
    if (!onSound.length && !count) continue
    const own = results.filter((r) => r.expected.includes(judge) && !r.failed.includes(judge))
    const values = onSound.flatMap((o) => CRITERIA[judge].map((c) => (o.scores as Record<string, number>)[c]))
    const caught = own.filter((r) => r.caughtBy.includes(judge)).length
    judges[judge] = {
      expected: own.length,
      caught,
      recall: own.length ? caught / own.length : 0,
      precision: count?.all ? count.hit / count.all : null,
      majorOnSound: onSound.reduce((n, o) => n + o.findings.filter((f) => f.severity === 'MAJOR').length, 0),
      scoreOnSound: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      failed: results.filter((r) => r.failed.includes(judge)).length,
    }
  }

  const found = results.filter((r) => r.caughtBy.some((j) => r.expected.includes(j))).length
  const onSound = Object.fromEntries(
    [...sound].map(([spec, outputs]) => [spec, Object.fromEntries([...outputs].flatMap(([judge, o]) => (o ? [[judge, o.findings]] : [])))]),
  )
  return { items: results, recall: results.length ? found / results.length : 0, judges, sound: onSound }
}
