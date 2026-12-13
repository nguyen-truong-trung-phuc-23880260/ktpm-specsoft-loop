import { db } from '../client'
import { PageKind } from '@/domain/web-page'
import { EvidenceVerdict } from '@/domain/schemas'
import { assertWorking } from './cards'

/** Evidence checks of statements that sit on cards (table cells are saved with their rows). */

export type CardCheckInput = {
  id: string
  cardId: string
  /** `reason`: why a technology was chosen (S6); the others are the direction's statements (S4). */
  field: 'exists_today' | 'unmet_need' | 'reason'
  statement: string
  sourceId: string
  quote: string
  quoteFound: boolean
  verdict: EvidenceVerdict
  rationale: string
  checkerModel: string
}

export type CardCheckView = CardCheckInput & { url: string; domain: string; pageKind: PageKind }

export async function saveCardChecks(versionId: string, checks: CardCheckInput[]) {
  await assertWorking(versionId)
  if (checks.length) await db().evidenceCheck.createMany({ data: checks.map((c) => ({ ...c, versionId })) })
}

export async function listCardChecks(versionId: string): Promise<CardCheckView[]> {
  const rows = await db().evidenceCheck.findMany({
    where: { versionId, cardId: { not: null } },
    include: { source: true },
    orderBy: { createdAt: 'asc' },
  })
  return rows.map((r) => ({
    id: r.id,
    cardId: r.cardId!,
    field: r.field as CardCheckInput['field'],
    statement: r.statement,
    sourceId: r.sourceId,
    quote: r.quote,
    quoteFound: r.quoteFound,
    verdict: EvidenceVerdict.parse(r.verdict),
    rationale: r.rationale,
    checkerModel: r.checkerModel,
    url: r.source.url,
    domain: r.source.domain,
    pageKind: PageKind.parse(r.source.pageKind),
  }))
}
