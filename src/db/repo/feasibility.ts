import { randomUUID } from 'node:crypto'
import { Estimate } from '@/domain/estimate'
import { FeasibilityInputs, SmallerPlan, type FeasibilityReport } from '@/domain/plan'
import type { Prisma } from '@/generated/prisma/client'
import { z } from 'zod'
import { db } from '../client'
import { assertWorking } from './cards'

/** The estimate of the plan of one version (planning/03-data-model.md, `feasibility_reports`). */

/** One report per version: a new one replaces the old. */
export async function saveFeasibility(versionId: string, report: Omit<FeasibilityReport, 'stale'>) {
  await assertWorking(versionId)
  await db().$transaction([
    db().feasibilityReport.deleteMany({ where: { versionId } }),
    db().feasibilityReport.create({
      data: {
        id: randomUUID(),
        versionId,
        inputs: report.inputs as Prisma.InputJsonValue,
        estimates: report.estimate as Prisma.InputJsonValue,
        verdict: report.estimate.verdict,
        suggestions: report.suggestions as Prisma.InputJsonValue,
      },
    }),
  ])
}

export async function getFeasibility(versionId: string): Promise<FeasibilityReport | null> {
  const row = await db().feasibilityReport.findFirst({ where: { versionId } })
  if (!row) return null
  return {
    inputs: FeasibilityInputs.parse(row.inputs),
    estimate: Estimate.parse(row.estimates),
    suggestions: z.array(SmallerPlan).parse(row.suggestions),
    stale: row.stale,
  }
}
