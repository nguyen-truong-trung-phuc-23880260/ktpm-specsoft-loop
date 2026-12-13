import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { EditorOutput, ProseEdit, acceptedEdits, proseTargets } from '@/domain/prose'
import { editor } from '../agents/editor'
import { callAgent } from './shared/call-agent'
import { specStore } from './shared/spec-store'
import { stageData } from './shared/stage-data'
import { StageInput } from './shared/stage-input'

const STAGE = 's8'
/** Texts given to the editor in one call. */
const BATCH = 20

const Ctx = z.object({ projectId: z.string(), versionId: z.string() })
const Edited = Ctx.extend({ edits: z.array(ProseEdit), rejected: z.number(), notes: z.array(z.string()) })

export const S8Output = z.object({
  /** The snapshot that was made. */
  versionId: z.string(),
  number: z.number(),
  /** Texts the editor reworded, and rewordings the guard refused. */
  edited: z.number(),
  rejected: z.number(),
  notes: z.array(z.string()),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const loadContext = createStep({
  id: 'load-context',
  inputSchema: StageInput,
  outputSchema: Ctx,
  execute: async ({ inputData, writer }) => {
    const project = await stageData().loadContext(inputData.projectId)
    const versionId = inputData.versionId ?? project.workingVersionId
    const cards = await stageData().listCards(versionId)
    if (!cards.some((c) => c.type === 'task')) throw new Error('There is no plan to assemble. Run step 7 first.')
    await writer?.custom({ type: 'data-progress', data: { message: 'Assembling the specification' } })
    return { projectId: inputData.projectId, versionId }
  },
})

/** The editor's wording, guarded, kept beside the version. A failure leaves the spec as it is. */
const editProse = createStep({
  id: 'edit-prose',
  inputSchema: Ctx,
  outputSchema: Edited,
  execute: async ({ inputData: ctx, writer }) => {
    const targets = proseTargets(await stageData().listCards(ctx.versionId))
    const edits: ProseEdit[] = []
    const notes: string[] = []
    let rejected = 0
    for (let from = 0; from < targets.length; from += BATCH) {
      const batch = new Map(targets.slice(from, from + BATCH).map((card, i) => [`t${i + 1}`, card]))
      await writer?.custom({ type: 'data-progress', data: { message: `Smoothing the wording: ${from + batch.size} of ${targets.length} texts` } })
      try {
        const out = await callAgent(editor, {
          role: 'generator',
          prompt: `Texts:\n${JSON.stringify([...batch].map(([id, card]) => ({ id, text: card.body })), null, 2)}`,
          schema: EditorOutput,
          projectId: ctx.projectId,
          stage: STAGE,
        })
        const result = acceptedEdits(out, batch)
        edits.push(...result.edits)
        rejected += result.rejected.length
      } catch (error) {
        notes.push(`Some wording was left as it is: ${message(error)}`)
      }
    }
    await specStore().saveProse(ctx.versionId, edits)
    return { ...ctx, edits, rejected, notes }
  },
})

const snapshot = createStep({
  id: 'snapshot',
  inputSchema: Edited,
  outputSchema: S8Output,
  execute: async ({ inputData, writer }) => {
    const made = await specStore().createSnapshot(inputData.projectId, 'Assembled specification')
    await writer?.custom({ type: 'data-progress', data: { message: `The specification is saved as version ${made.number}` } })
    return { versionId: made.id, number: made.number, edited: inputData.edits.length, rejected: inputData.rejected, notes: inputData.notes }
  },
})

/** S8 Assemble: the guarded editor pass, then a snapshot. The 15 sections are rendered from it by code. */
export const s8Assemble = createWorkflow({ id: 's8-assemble', inputSchema: StageInput, outputSchema: S8Output })
  .then(loadContext)
  .then(editProse)
  .then(snapshot)
  .commit()
