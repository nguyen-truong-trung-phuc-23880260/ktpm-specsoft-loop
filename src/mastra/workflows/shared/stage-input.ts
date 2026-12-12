import { z } from 'zod'
import { DecisionMode } from '@/domain/schemas'

/** The input every stage workflow takes (planning/04-pipeline.md). */
export const StageInput = z.object({
  projectId: z.string(),
  versionId: z.string().optional(),
  mode: DecisionMode,
  userProfile: z.string().optional(),
})
export type StageInput = z.infer<typeof StageInput>
