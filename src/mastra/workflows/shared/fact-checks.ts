import { modelLabel } from '@/config/models'
import { switches } from '@/config/variant'
import type { CardCheckInput } from '@/db/repo/evidence'
import { CELL_KEYS, CELL_LABELS, FIELD_NAMES, SupportOutput, isShownAsFact } from '@/domain/research'
import type { EvidenceVerdict } from '@/domain/schemas'
import type { PageKind, SubjectKind } from '@/domain/web-page'
import { pageBlock } from '@/research/pipeline'
import { research } from '@/research/store'
import { verifier } from '../../agents/verifier'
import { callAgent } from './call-agent'

/** Statements on cards that rest on the research table (S4 and S6). */

/** A research cell that may be shown as a fact: what a statement can rest on. */
export type FactCell = {
  id: string
  subject: string
  kind: SubjectKind
  field: string
  label: string
  text: string
  quote: string
  passage: string
  url: string
  sourceId: string
  pageKind: PageKind
}

export async function factCells(versionId: string): Promise<FactCell[]> {
  const rows = await research().listRows(versionId)
  return rows.flatMap((row, i) =>
    CELL_KEYS.flatMap((key) => {
      const cell = row.cells[key]
      const source = row.sources.find((s) => s.id === cell.sourceId)
      if (!source || !isShownAsFact(cell.status)) return []
      return [
        {
          id: `r${i + 1}.${FIELD_NAMES[key]}`,
          subject: row.subjectName,
          kind: row.subjectKind,
          field: FIELD_NAMES[key],
          label: CELL_LABELS[row.subjectKind][key],
          text: cell.text,
          quote: cell.quote,
          passage: cell.passage ?? cell.quote,
          url: source.url,
          sourceId: source.id,
          pageKind: source.pageKind,
        },
      ]
    }),
  )
}

export const cellBlocks = (cells: FactCell[]) =>
  cells.map((c) => pageBlock(c.id, c.url, `${c.subject}, ${c.label}: ${c.text}\nQuote: "${c.quote}"\nPage kind: ${c.pageKind.replace('_', ' ')}`)).join('\n')

export type PendingCheck = { id: string; statement: string; cell: FactCell }

export type CheckOutcome = Pick<CardCheckInput, 'id' | 'statement' | 'sourceId' | 'quote' | 'quoteFound' | 'verdict' | 'rationale' | 'checkerModel'> & { pageKind: PageKind }

/**
 * The support check of each (statement, cell). Without an answer from the verifier a check says
 * NOT_ENOUGH_INFO, so nothing is shown as a fact.
 */
export async function verifyStatements(projectId: string, stage: string, pending: PendingCheck[]): Promise<CheckOutcome[]> {
  const verdicts = new Map<string, { verdict: EvidenceVerdict; rationale: string }>()
  const unchecked = switches().skipEvidenceChecks
  if (unchecked) for (const p of pending) verdicts.set(p.id, { verdict: 'SUPPORTS', rationale: 'Not checked.' })
  if (pending.length && !unchecked) {
    // Short ids for the model: it has to copy them back.
    const byShortId = new Map(pending.map((p, i) => [`k${i + 1}`, p]))
    const checks = [...byShortId].map(([id, p]) => ({ id, subject: p.cell.subject, statement: p.statement, quote: p.cell.quote, passage: p.cell.passage }))
    try {
      const out = await callAgent(verifier, { role: 'verifier', prompt: `Checks:\n${JSON.stringify(checks, null, 2)}`, schema: SupportOutput, projectId, stage })
      for (const c of out.checks) {
        const check = byShortId.get(c.id)
        if (check) verdicts.set(check.id, { verdict: c.verdict, rationale: c.rationale })
      }
    } catch (error) {
      console.error(`Support check of stage ${stage} failed:`, error)
    }
  }
  return pending.map((p) => ({
    id: p.id,
    statement: p.statement,
    sourceId: p.cell.sourceId,
    quote: p.cell.quote,
    quoteFound: true,
    verdict: verdicts.get(p.id)?.verdict ?? 'NOT_ENOUGH_INFO',
    rationale: verdicts.get(p.id)?.rationale ?? 'No support check was available.',
    checkerModel: unchecked ? 'not-checked' : verdicts.has(p.id) ? modelLabel('verifier') : 'quote-match',
    pageKind: p.cell.pageKind,
  }))
}

/** A check as it is stored; the kind of page is the source's, not the check's. */
export function checkRecord({ id, statement, sourceId, quote, quoteFound, verdict, rationale, checkerModel }: CheckOutcome) {
  return { id, statement, sourceId, quote, quoteFound, verdict, rationale, checkerModel }
}
