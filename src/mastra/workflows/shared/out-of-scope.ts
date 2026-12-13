import { CardData } from '@/domain/card-data'
import { featurePriority } from '@/domain/requirement-checks'
import type { Card } from '@/domain/schemas'
import { stageData } from './stage-data'

/** Out-of-scope cards by the feature they leave out. */
export async function leftOut(versionId: string): Promise<Map<string, Card>> {
  const cards = new Map((await stageData().listCards(versionId)).filter((c) => c.type === 'out_of_scope').map((c) => [c.id, c]))
  const links = await stageData().listLinks(versionId)
  return new Map(links.flatMap((l) => (l.relation === 'depends_on' && cards.has(l.fromCardId) ? [[l.toCardId, cards.get(l.fromCardId)!] as const] : [])))
}

/** One out-of-scope card for each feature left for later, none for the others. */
export async function syncOutOfScope(versionId: string, stage: string, generatedBy: { model: string; promptVersion: string }) {
  const data = stageData()
  const features = (await data.listCards(versionId)).filter((c) => c.type === 'feature')
  const excluded = await leftOut(versionId)
  const notNow = new Set(features.filter((f) => featurePriority(f) === 'not_now').map((f) => f.id))
  const outdated = [...excluded].filter(([featureId]) => !notNow.has(featureId)).map(([, card]) => card.id)
  const linked = new Set([...excluded.values()].map((c) => c.id))
  const orphans = (await data.listCards(versionId)).filter((c) => c.type === 'out_of_scope' && c.status !== 'CONFIRMED' && !linked.has(c.id))
  await data.removeCards(versionId, [...outdated, ...orphans.map((c) => c.id)])

  const missing = features.filter((f) => notNow.has(f.id) && !excluded.has(f.id))
  if (!missing.length) return
  const saved = await data.addCards(
    versionId,
    stage,
    missing.map((f, i) => ({
      ref: `x${i}`,
      type: 'out_of_scope' as const,
      title: `Not now: ${f.title}`,
      body: CardData.feature.safeParse(f.data).data?.reason ?? '',
      status: 'PROPOSED' as const,
    })),
    missing.map((f, i) => ({ from: `x${i}`, to: f.id, relation: 'depends_on' })),
    generatedBy,
  )
  for (const [i, f] of missing.entries()) {
    if (CardData.feature.safeParse(f.data).data?.byUser) await data.reviseCard(versionId, saved.refToId[`x${i}`], {}, true)
  }
}
