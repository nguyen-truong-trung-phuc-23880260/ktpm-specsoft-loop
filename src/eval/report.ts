import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MODEL_PRICES } from '@/config/pricing'
import { JUDGES } from '@/domain/judges'
import { barChart, scatterChart } from './charts'
import type { ItemRecord, RunRecord } from './experiments'
import { CRITERIA, readRatings, writeHumanCheck } from './human-check'
import type { Report as VerifierReport } from './quote-support'
import { loadSeededDataset, type SeededReport } from './seeded-defects'
import { mean, std, summarize, type Summary } from './stats'
import { loadUseCases } from './use-cases'
import { VARIANTS, type VariantId } from './variants'

/** The evaluation report (planning/06-evaluation.md, "Evaluation report outline"), from saved results. */

export type Metric = {
  id: string
  label: string
  /** Which way is good; 'none' for numbers that only describe. */
  better: 'higher' | 'lower' | 'none'
  group: 'quality' | 'process' | 'judges'
  value: (item: ItemRecord) => number | null
  format: (value: number) => string
}

const percent = (v: number) => `${Math.round(v * 100)}%`
const one = (v: number) => (Math.round(v * 10) / 10).toString()
const thousands = (v: number) => (Math.abs(v) >= 1000 ? `${one(v / 1000)}k` : one(v))
const dollars = (v: number) => `$${v.toFixed(2)}`

const scored = (id: string) => (item: ItemRecord) => item.scores[id]?.score ?? null
const finished = (item: ItemRecord) => (item.output?.completed ? item.output : null)

/** Money for the tokens of one item; null unless every model used has a price. */
export function costUsd(item: ItemRecord): number | null {
  const used = finished(item)?.usage.byModel
  if (!used?.length || used.some((m) => !MODEL_PRICES[m.model])) return null
  return used.reduce((sum, m) => sum + (m.inputTokens * MODEL_PRICES[m.model].inputPerM + m.outputTokens * MODEL_PRICES[m.model].outputPerM) / 1_000_000, 0)
}

const quality = (id: string, label: string, better: 'higher' | 'lower', format: (v: number) => string = percent): Metric => ({ id, label, better, group: 'quality', value: scored(id), format })
const process_ = (id: string, label: string, value: Metric['value'], format = one, better: Metric['better'] = 'lower'): Metric => ({ id, label, better, group: 'process', value, format })

export const METRICS: readonly Metric[] = [
  quality('unsupported-statement-rate', 'Unsupported statements', 'lower'),
  quality('source-validity', 'Source validity', 'higher'),
  quality('differentiator-support', 'Differentiator support', 'higher'),
  quality('testable-requirement-rate', 'Testable requirements', 'higher'),
  quality('traceability-coverage', 'Traceability coverage', 'higher'),
  quality('intent-match', 'Intent match', 'higher'),
  quality('open-implementer-questions', 'Open blocking questions', 'lower', one),
  process_('tokens', 'Tokens', (i) => (finished(i) ? finished(i)!.usage.inputTokens + finished(i)!.usage.outputTokens : null), thousands),
  process_('calls', 'Model calls', (i) => finished(i)?.usage.calls ?? null),
  process_('minutes', 'Wall time (min)', (i) => (finished(i) ? finished(i)!.usage.wallMs / 60_000 : null)),
  process_('cost', 'Cost', costUsd, dollars),
  process_('revision-tokens', 'Tokens of the revision step', (i) => finished(i)?.usage.byStage.s10 ?? null, thousands),
  process_('asked', 'Questions asked', (i) => finished(i)?.questions.asked ?? null),
  process_('assumed', 'Questions assumed', (i) => finished(i)?.questions.assumed ?? null, one, 'none'),
  process_('changed', 'Answers unlike the recommendation', (i) => (finished(i)?.questions.asked ? finished(i)!.questions.changed / finished(i)!.questions.asked : null), percent, 'none'),
  { id: 'judge-findings', label: 'Judge findings', better: 'none', group: 'judges', value: (i) => finished(i)?.judging?.findings ?? null, format: one },
  { id: 'judge-major', label: 'Major findings', better: 'none', group: 'judges', value: (i) => finished(i)?.judging?.major ?? null, format: one },
  { id: 'judge-score', label: 'Mean judge score', better: 'none', group: 'judges', value: (i) => finished(i)?.judging?.meanScore ?? null, format: one },
  { id: 'judge-consensus', label: 'Points of two or more judges', better: 'none', group: 'judges', value: (i) => finished(i)?.judging?.consensus ?? null, format: one },
  { id: 'judge-disagreements', label: 'Disagreements', better: 'none', group: 'judges', value: (i) => finished(i)?.judging?.disagreements ?? null, format: one },
]

/** The value of a metric per use case: the mean over the repeats that have one. */
export function byItem(runs: RunRecord[], variant: VariantId, metric: Metric): Map<string, number> {
  const values = new Map<string, number[]>()
  for (const run of runs.filter((r) => r.variant === variant)) {
    for (const item of run.items) {
      const value = metric.value(item)
      if (value !== null) values.set(item.useCaseId, [...(values.get(item.useCaseId) ?? []), value])
    }
  }
  return new Map([...values].map(([id, v]) => [id, mean(v)]))
}

/** How much the mean over all items moves between repeats; null with one repeat. */
export function repeatSpread(runs: RunRecord[], variant: VariantId, metric: Metric): number | null {
  const means = runs
    .filter((r) => r.variant === variant)
    .flatMap((r) => {
      const values = r.items.flatMap((i) => metric.value(i) ?? [])
      return values.length ? [mean(values)] : []
    })
  return means.length > 1 ? std(means) : null
}

/** A variant minus FULL, on the items both have a value for. */
export function againstFull(runs: RunRecord[], variant: VariantId, metric: Metric): Summary | null {
  const full = byItem(runs, 'FULL', metric)
  return summarize([...byItem(runs, variant, metric)].flatMap(([id, value]) => (full.has(id) ? [value - full.get(id)!] : [])))
}

const table = (head: string[], rows: string[][]) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.map((c) => c.replace(/\|/g, '\\|').replace(/\s+/g, ' ')).join(' | ')} |`).join('\n')

function metricsTable(runs: RunRecord[], variants: VariantId[], group: Metric['group']): string {
  const metrics = METRICS.filter((m) => m.group === group && variants.some((v) => byItem(runs, v, m).size))
  if (!metrics.length) return '_No results yet._'
  return table(
    ['Metric', ...variants],
    metrics.map((m) => [
      `${m.label}${m.better === 'none' ? '' : m.better === 'higher' ? ' ↑' : ' ↓'}`,
      ...variants.map((v) => {
        const s = summarize([...byItem(runs, v, m).values()])
        return s ? `${m.format(s.mean)} ± ${m.format(s.std)} (n=${s.n})` : '—'
      }),
    ]),
  )
}

function differenceTable(runs: RunRecord[], variants: VariantId[]): string {
  const others = variants.filter((v) => v !== 'FULL')
  if (!variants.includes('FULL') || !others.length) return '_Needs FULL and at least one other variant._'
  const rows = METRICS.filter((m) => m.better !== 'none').flatMap((m) => {
    const cells = others.map((v) => {
      const d = againstFull(runs, v, m)
      if (!d) return '—'
      // The interval of the difference leaves out zero: the difference is unlikely to be chance.
      const clear = d.low > 0 || d.high < 0
      const sign = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${m.format(Math.abs(x))}`
      return `${clear ? '**' : ''}${sign(d.mean)}${clear ? '**' : ''} [${sign(d.low)}, ${sign(d.high)}]`
    })
    return cells.every((c) => c === '—') ? [] : [[m.label, ...cells]]
  })
  return rows.length ? table(['Variant minus FULL', ...others], rows) : '_No item has results in FULL and another variant._'
}

const read = <T>(file: string): T | null => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null)

export type SeededFile = SeededReport & { models: Record<string, string> }

/** Recall of one judge over all seeded defects, and of the judges together. */
export function judgeRecall(report: SeededReport) {
  const total = report.items.length
  const alone = Object.fromEntries(JUDGES.map((j) => [j, total ? report.items.filter((i) => i.caughtBy.includes(j)).length / total : 0]))
  return { all: total ? report.items.filter((i) => i.caughtBy.length).length / total : 0, alone }
}

function judgeSection(dir: string): string {
  const configured = read<SeededFile>(join(dir, 'judges.json'))
  if (!configured) return '_Not measured yet: `npm run eval`, without `EVAL_SKIP=judges`._'
  const num = (v: number | null) => (v === null ? '—' : one(v))
  const parts = [
    `Specs with one seeded defect each (${configured.items.length} of them, and ${Object.keys(configured.sound).length} sound specs). Recall counts the defects of a judge's own area; harshness is what it says about the sound specs.`,
    table(
      ['Judge', 'Model', 'Recall in its area', 'Precision of MAJOR', 'MAJOR on sound specs', 'Score on sound specs', 'Recall over all defects'],
      JUDGES.flatMap((j) => {
        const s = configured.judges[j]
        return s ? [[j, configured.models[j], percent(s.recall), s.precision === null ? '—' : percent(s.precision), String(s.majorOnSound), num(s.scoreOnSound), percent(judgeRecall(configured).alone[j])]] : []
      }),
    ),
    `Together the judges find ${percent(judgeRecall(configured).all)} of the defects. One judge alone (A2, Build readiness) finds ${percent(judgeRecall(configured).alone.readiness)}.`,
  ]
  const same = read<SeededFile>(join(dir, 'judges-one-model.json'))
  if (same) {
    parts.push(
      `With all five on one model (A5, ${Object.values(same.models)[0]}) the judges together find ${percent(judgeRecall(same).all)}; MAJOR findings on the sound specs: ${Object.values(same.judges).reduce((n, j) => n + j.majorOnSound, 0)}, against ${Object.values(configured.judges).reduce((n, j) => n + j.majorOnSound, 0)} with mixed models.`,
    )
  }
  return parts.join('\n\n')
}

function verifierSection(dir: string): string {
  const report = read<VerifierReport & { model: string }>(join(dir, 'verifier.json'))
  if (!report) return '_Not measured yet: `npm run eval`, without `EVAL_SKIP=verifier`._'
  return [
    `The support check (${report.model}) on ${report.total} hand-labelled statement and passage pairs: accuracy ${percent(report.accuracy)}; ${report.falseAccepts} unsupported statements accepted as supported, ${report.overclaims} overclaims accepted, ${report.missing} unanswered.`,
    table(
      ['Label', 'Precision', 'Recall'],
      (Object.keys(report.recall) as (keyof typeof report.recall)[]).map((l) => [l, percent(report.precision[l]), percent(report.recall[l])]),
    ),
  ].join('\n\n')
}

function humanSection(dir: string): string {
  const ratings = readRatings(dir)
  if (!ratings.length) {
    return 'Not rated yet. The blind packet is in `human-check/` (made once FULL and B2 have run): 2 or 3 people rate it, then `npm run eval:report`.'
  }
  const raters = new Set(ratings.map((r) => r.rater)).size
  const variants = [...new Set(ratings.map((r) => r.variant))].sort()
  return [
    `${raters} rater(s), ${ratings.length} ratings, marks from 1 to 5.`,
    table(
      ['Mark', ...variants],
      CRITERIA.map((c) => [c, ...variants.map((v) => { const s = summarize(ratings.filter((r) => r.variant === v).map((r) => r.marks[c]))!; return `${one(s.mean)} ± ${one(s.std)} (n=${s.n})` })]),
    ),
  ].join('\n\n')
}

function failureSection(runs: RunRecord[]): string {
  const failed = runs.flatMap((r) =>
    r.items.flatMap((i) => (i.output?.completed ? [] : [`- ${r.variant} run ${r.repeat}, ${i.useCaseId}: ${i.error ?? i.output?.error ?? 'did not finish'}`])),
  )
  const broken = runs.flatMap((r) =>
    r.items.flatMap((i) => Object.entries(i.scores).flatMap(([id, s]) => (s.error ? [`- ${r.variant}, ${i.useCaseId}, scorer ${id}: ${s.error}`] : []))),
  )
  const worst = runs
    .filter((r) => r.variant === 'FULL' && r.repeat === 1)
    .flatMap((r) => r.items)
    .filter((i) => (i.scores['intent-match']?.score ?? 1) < 1)
    .sort((a, b) => a.scores['intent-match'].score! - b.scores['intent-match'].score!)
    .slice(0, 5)
    .map((i) => `- ${i.useCaseId} (${percent(i.scores['intent-match'].score!)}): ${i.scores['intent-match'].reason}`)
  return [
    `**Runs that did not finish** (left out of the averages):\n\n${failed.join('\n') || 'None.'}`,
    `**Scores that could not be computed:**\n\n${broken.join('\n') || 'None.'}`,
    `**Where FULL missed what the user wanted:**\n\n${worst.join('\n') || (runs.some((r) => r.variant === 'FULL') ? 'No finished FULL run missed a fact.' : 'FULL has not been run.')}`,
  ].join('\n\n')
}

const LIMITATIONS = `- The user is simulated from a written profile; a real user would answer, change their mind and use the chat.
- Intent match, open questions, the extraction of requirements and statements and the support check are judged by models, which can be wrong or lean towards their own family.
- Every variant is measured from its text, so a measure also depends on how well the extractor reads that text.
- Web pages change. Pages are kept once per run; another run may find other pages.
- The seeded-defect specs are about invented products and hold one defect each; real specs hold several, less clear ones.
- The dataset is small: read the intervals, not only the means.`

function questionTable(runs: RunRecord[], variants: VariantId[]): string {
  const rows = (['FULL', 'A3'] as const).filter((v) => variants.includes(v))
  if (!rows.length) return '_Needs FULL or A3._'
  return table(
    ['Variant', 'Asked', 'Assumed', 'Intent match'],
    rows.map((v) => [
      v,
      ...['asked', 'assumed', 'intent-match'].map((id) => {
        const metric = METRICS.find((m) => m.id === id)!
        const s = summarize([...byItem(runs, v, metric).values()])
        return s ? metric.format(s.mean) : '—'
      }),
    ]),
  )
}

/** Writes report.md, the charts, results.json and, once, the human-check packet into the run's folder. */
export function writeReport(dir: string, runs: RunRecord[]): string {
  mkdirSync(dir, { recursive: true })
  writeHumanCheck(dir, runs)
  const variants = VARIANTS.map((v) => v.id).filter((v) => runs.some((r) => r.variant === v))
  const useCases = loadUseCases()
  const used = new Set(runs.flatMap((r) => r.items.map((i) => i.useCaseId)))
  const models = runs[0]?.models ?? {}
  const sameModel = new Set(Object.values(models)).size === 1

  const charts: string[] = []
  const chart = (file: string, title: string, content: string) => {
    writeFileSync(join(dir, file), content)
    charts.push(`![${title}](${file})`)
  }
  for (const m of METRICS.filter((x) => x.group === 'quality' || x.id === 'tokens')) {
    const bars = variants.flatMap((v) => {
      const s = summarize([...byItem(runs, v, m).values()])
      return s ? [{ label: v, value: s.mean, low: s.low, high: s.high }] : []
    })
    if (bars.length) chart(`${m.id}.svg`, m.label, barChart(`${m.label}${m.better === 'higher' ? ' (higher is better)' : ' (lower is better)'}`, bars, m.format))
  }
  const metric = (id: string) => METRICS.find((m) => m.id === id)!
  const points = variants.flatMap((v) => {
    const x = summarize([...byItem(runs, v, metric('tokens')).values()])
    const y = summarize([...byItem(runs, v, metric('intent-match')).values()])
    return x && y ? [{ label: v, x: x.mean, y: y.mean }] : []
  })
  if (points.length > 1) chart('quality-vs-cost.svg', 'Quality against cost', scatterChart('Quality against cost', points, { x: 'Tokens per spec', y: 'Intent match', yFormat: percent }))

  const spread = METRICS.filter((m) => m.group === 'quality').flatMap((m) => {
    const cells = variants.map((v) => repeatSpread(runs, v, m))
    return cells.every((c) => c === null) ? [] : [[m.label, ...cells.map((c) => (c === null ? '—' : m.format(c)))]]
  })

  const report = `# Evaluation report

${runs.length ? `${used.size} of ${useCases.length} use cases, up to ${Math.max(...runs.map((r) => r.repeat))} run(s) of each variant; last one finished ${runs.map((r) => r.finishedAt).sort().at(-1)!.slice(0, 10)}.` : 'No experiment has been run yet.'}

## 1. System overview and claimed contributions

SpecSoft Loop turns a rough app idea into a specification through 10 steps in which the user decides. What it claims to do better than a single model call, and how each claim is tested:

${table(['Claim', 'Mechanism', 'Tested by'], [
  ['Fewer statements without evidence', 'Every statement names a page and quotes it; code finds the quote, a second agent checks support', 'B1, B2, A1: unsupported statements, source validity'],
  ['Better-supported opportunity', 'No direction is recommended on a competitor’s page alone', 'Differentiator support; seeded defects'],
  ['Fewer unnecessary questions', 'Question budget by impact and uncertainty', 'A3: questions asked, intent match'],
  ['Less judge bias', 'Five independent judges on different model families', 'A2, A5: judge calibration'],
  ['More testable and complete specs', 'Requirement and design checks in code', 'B1, A6: testable requirements, traceability'],
  ['Less time and cost on revision', 'Only the judges whose area changed read again', 'A4: tokens of the revision step'],
])}

## 2. Datasets, variants, models and budgets

- **Use cases** (${useCases.length}): ideas with resources, a hidden user profile and facts the spec must contain. Example: "${useCases[0].idea}" (${useCases[0].domain}).
- **Seeded-defect specs** (${loadSeededDataset().items.length}) for the judges, **quote-support pairs** for the support check.

${table(['ID', 'Variant'], VARIANTS.map((v) => [v.id, v.name]))}

**Models:**

${table(['Role', 'Model'], Object.entries(models).map(([role, model]) => [role, model]))}
${sameModel ? '\n**All roles ran on one model.** The judges and the evaluator are then not of another family than the generator, and A5 does not differ from FULL.\n' : ''}
## 3. Results

Mean ± standard deviation over use cases (repeats averaged first). ↑ higher is better, ↓ lower is better.

### Quality

${metricsTable(runs, variants, 'quality')}

### Time, tokens and questions

${metricsTable(runs, variants, 'process')}

### Differences from the full pipeline

Paired by use case, with a 95% bootstrap interval; bold when the interval leaves out zero.

${differenceTable(runs, variants)}

### Spread between repeated runs

${spread.length ? table(['Standard deviation of the run means', ...variants], spread) : '_Needs at least two runs (`EVAL_REPEATS=2`)._'}

### Plots

${charts.join('\n\n') || '_No results yet._'}

## 4. Judge analysis

${judgeSection(dir)}

### On the specs of the experiments

${metricsTable(runs, variants, 'judges')}

### The support check

${verifierSection(dir)}

### Human check

${humanSection(dir)}

## 5. Question budget

${questionTable(runs, variants)}

## 6. Error analysis

${failureSection(runs)}

## 7. Limitations and threats to validity

${LIMITATIONS}
`
  writeFileSync(join(dir, 'report.md'), report)
  const results = Object.fromEntries(variants.map((v) => [v, Object.fromEntries(METRICS.map((m) => [m.id, summarize([...byItem(runs, v, m).values()])]))]))
  writeFileSync(join(dir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`)
  return report
}
