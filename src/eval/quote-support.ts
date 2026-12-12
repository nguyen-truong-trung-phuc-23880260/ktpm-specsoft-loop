import { z } from 'zod'
import { EvidenceVerdict } from '@/domain/schemas'
import { SupportOutput } from '@/domain/research'
import { verifier } from '@/mastra/agents/verifier'
import raw from './datasets/quote-support.v1.json'

/**
 * Quote-support pairs (planning/06-evaluation.md): a statement, a passage from a real product or
 * documentation page and whether the passage supports the statement. It measures the verifier that
 * decides which table cells may be shown as facts.
 */
export const QuoteSupportItem = z.object({
  id: z.string(),
  sourceId: z.string(),
  passage: z.string().min(20),
  statement: z.string().min(5),
  label: EvidenceVerdict,
  /** How a wrong statement was made wrong (number_changed, overgeneralised, ...), or "faithful". */
  kind: z.string(),
})
export type QuoteSupportItem = z.infer<typeof QuoteSupportItem>

export const QuoteSupportDataset = z.object({
  name: z.string(),
  version: z.number(),
  created: z.string(),
  description: z.string(),
  labels: z.record(z.string(), z.string()),
  review: z.string(),
  sources: z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), text: z.string() })),
  items: z.array(QuoteSupportItem),
})
export type QuoteSupportDataset = z.infer<typeof QuoteSupportDataset>

export const QUOTE_SUPPORT_DATASET_NAME = 'quote-support-v1'

/** The dataset, validated: unique ids, every item points at a listed source, and every passage is verbatim from it. */
export function loadQuoteSupportDataset(): QuoteSupportDataset {
  const data = QuoteSupportDataset.parse(raw)
  const sources = new Map(data.sources.map((s) => [s.id, s]))
  const ids = new Set<string>()
  for (const item of data.items) {
    if (ids.has(item.id)) throw new Error(`Duplicate item id ${item.id}`)
    ids.add(item.id)
    const source = sources.get(item.sourceId)
    if (!source) throw new Error(`${item.id}: unknown source ${item.sourceId}`)
    if (!source.text.includes(item.passage)) throw new Error(`${item.id}: the passage is not a verbatim part of ${source.title}`)
  }
  return data
}

export type Verdict = z.infer<typeof EvidenceVerdict>
export const VERDICTS: readonly Verdict[] = ['SUPPORTS', 'PARTIAL', 'NOT_ENOUGH_INFO', 'CONTRADICTS']

export type Report = {
  total: number
  accuracy: number
  /** Per true label: how many of its items were given that label. */
  recall: Record<Verdict, number>
  /** Per predicted label: how many of the items given that label truly have it. */
  precision: Record<Verdict, number>
  /** confusion[label][predicted] */
  confusion: Record<Verdict, Record<Verdict, number>>
  /** SUPPORTS given to a statement the passage does not back or contradicts: the harm to avoid. */
  falseAccepts: number
  /** SUPPORTS given to a PARTIAL statement: an overclaim. */
  overclaims: number
  /** Items the judge did not answer for. Counted as wrong. */
  missing: number
}

const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b)

export function scoreVerdicts(items: QuoteSupportItem[], predicted: Map<string, Verdict>): Report {
  const confusion = Object.fromEntries(VERDICTS.map((l) => [l, Object.fromEntries(VERDICTS.map((p) => [p, 0]))])) as Report['confusion']
  let correct = 0
  let missing = 0
  for (const item of items) {
    const p = predicted.get(item.id)
    if (!p) {
      missing++
      continue
    }
    confusion[item.label][p]++
    if (p === item.label) correct++
  }
  const count = (l: Verdict) => items.filter((i) => i.label === l).length
  const predictedAs = (p: Verdict) => VERDICTS.reduce((n, l) => n + confusion[l][p], 0)
  const recall = Object.fromEntries(VERDICTS.map((l) => [l, ratio(confusion[l][l], count(l))])) as Report['recall']
  const precision = Object.fromEntries(VERDICTS.map((p) => [p, ratio(confusion[p][p], predictedAs(p))])) as Report['precision']
  return {
    total: items.length,
    accuracy: ratio(correct, items.length),
    recall,
    precision,
    confusion,
    falseAccepts: confusion.NOT_ENOUGH_INFO.SUPPORTS + confusion.CONTRADICTS.SUPPORTS,
    overclaims: confusion.PARTIAL.SUPPORTS,
    missing,
  }
}

export type Judge = (batch: { id: string; statement: string; quote: string; passage: string }[]) => Promise<{ id: string; verdict: Verdict }[]>

/** Runs a judge over the dataset in batches of four, the cells of a table row, and scores it. */
export async function evaluateJudge(judge: Judge, options: { items?: QuoteSupportItem[]; batchSize?: number } = {}): Promise<Report> {
  const items = options.items ?? loadQuoteSupportDataset().items
  const size = options.batchSize ?? 4
  const predicted = new Map<string, Verdict>()
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size)
    const answers = await judge(batch.map((b) => ({ id: b.id, statement: b.statement, quote: b.passage, passage: b.passage })))
    for (const a of answers) if (batch.some((b) => b.id === a.id)) predicted.set(a.id, a.verdict)
  }
  return scoreVerdicts(items, predicted)
}

/** The production verifier agent as a judge. The passage stands in for both the quote and its surroundings. */
export const verifierJudge: Judge = async (batch) => {
  const res = await verifier.generate(`Checks:\n${JSON.stringify(batch, null, 2)}`, { structuredOutput: { schema: SupportOutput } })
  return (res.object?.checks ?? []).map((c) => ({ id: c.id, verdict: c.verdict }))
}
