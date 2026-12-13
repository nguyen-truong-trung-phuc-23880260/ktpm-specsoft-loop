import { z } from 'zod'
import { diffTable } from '@/domain/diff'
import { AgreementStats, Cluster, Disagreement, JUDGES, type Aggregate, type JudgeFinding } from '@/domain/judges'
import { Finding, JudgeId } from '@/domain/schemas'
import type { Prisma } from '@/generated/prisma/client'
import { db } from '../client'

/** Judge rounds: they belong to the version that was judged and are never copied. */

export type NewJudgeReport = {
  judge: JudgeId
  model: string
  promptVersion: string
  findings: JudgeFinding[]
  scores: Record<string, number>
  raw: unknown
  /** Why this judge gave no report. */
  error?: string
  /** The round this report is kept from: the judge was not asked again. */
  carriedFrom?: number
}

export type NewJudgeRound = { startedAt: Date; reports: NewJudgeReport[]; aggregate: Aggregate }

export async function saveJudgeRound(versionId: string, round: NewJudgeRound): Promise<number> {
  const version = await db().specVersion.findUniqueOrThrow({ where: { id: versionId } })
  const number = (await db().judgeRound.count({ where: { version: { projectId: version.projectId } } })) + 1
  await db().judgeRound.create({
    data: {
      versionId,
      round: number,
      startedAt: round.startedAt,
      finishedAt: new Date(),
      reports: {
        create: round.reports.map((r) => ({
          judge: r.judge,
          model: r.model,
          promptVersion: r.promptVersion,
          findings: r.findings,
          scores: r.scores,
          raw: (r.error ? { error: r.error } : r.carriedFrom ? { carriedFrom: r.carriedFrom } : r.raw) as Prisma.InputJsonValue,
        })),
      },
      aggregates: {
        create: {
          consensus: round.aggregate.consensus as Prisma.InputJsonValue,
          disagreements: round.aggregate.disagreements as Prisma.InputJsonValue,
          agreementStats: round.aggregate.stats as Prisma.InputJsonValue,
        },
      },
    },
  })
  return number
}

export type JudgeRoundView = {
  round: number
  versionId: string
  versionNumber: number
  finishedAt: string | null
  reports: {
    judge: JudgeId
    model: string
    promptVersion: string
    findings: JudgeFinding[]
    scores: Record<string, number>
    error: string | null
    carriedFrom: number | null
  }[]
  consensus: Cluster[]
  disagreements: Disagreement[]
  stats: AgreementStats
  /** The working version differs from the judged one. */
  outdated: boolean
  /** Judged cards that were edited or deleted since. */
  changedCardIds: string[]
}

/** What changed in the content since a version was judged; who confirmed what does not count. */
async function changesSince(judgedVersionId: string, workingVersionId: string) {
  const [cards, links, nowCards, nowLinks] = await Promise.all([
    db().card.findMany({ where: { versionId: judgedVersionId } }),
    db().cardLink.findMany({ where: { versionId: judgedVersionId } }),
    db().card.findMany({ where: { versionId: workingVersionId } }),
    db().cardLink.findMany({ where: { versionId: workingVersionId } }),
  ])
  const cardDiff = diffTable(cards, nowCards, ['title', 'body', 'data'])
  const linkDiff = diffTable(links, nowLinks, ['fromCardId', 'toCardId', 'relation'])
  const changedCardIds = [...cardDiff.removed, ...cardDiff.changed].map((c) => c.id)
  const outdated = changedCardIds.length + cardDiff.added.length + linkDiff.added.length + linkDiff.removed.length > 0
  return { outdated, changedCardIds }
}

/** The newest round of a project, or null before step 9 has run. */
export async function latestJudgeRound(projectId: string): Promise<JudgeRoundView | null> {
  const project = await db().project.findUnique({ where: { id: projectId } })
  const round = await db().judgeRound.findFirst({
    where: { version: { projectId } },
    orderBy: { round: 'desc' },
    include: { reports: true, aggregates: true, version: true },
  })
  if (!project?.currentVersionId || !round) return null
  const aggregate = round.aggregates[0]
  const reports = round.reports
    .map((r) => ({
      judge: JudgeId.parse(r.judge),
      model: r.model,
      promptVersion: r.promptVersion,
      findings: z.array(Finding).parse(r.findings),
      scores: z.record(z.string(), z.number()).parse(r.scores),
      error: z.object({ error: z.string() }).safeParse(r.raw).data?.error ?? null,
      carriedFrom: z.object({ carriedFrom: z.number() }).safeParse(r.raw).data?.carriedFrom ?? null,
    }))
    .sort((a, b) => JUDGES.indexOf(a.judge) - JUDGES.indexOf(b.judge))
  return {
    round: round.round,
    versionId: round.versionId,
    versionNumber: round.version.number,
    finishedAt: round.finishedAt?.toISOString() ?? null,
    reports,
    consensus: z.array(Cluster).parse(aggregate?.consensus ?? []),
    disagreements: z.array(Disagreement).parse(aggregate?.disagreements ?? []),
    stats: AgreementStats.parse(aggregate?.agreementStats ?? { judges: 0, pairwise: [], spread: {} }),
    ...(await changesSince(round.versionId, project.currentVersionId)),
  }
}
