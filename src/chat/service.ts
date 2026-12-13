import { randomUUID } from 'node:crypto'
import { RequestContext } from '@mastra/core/request-context'
import { z } from 'zod'
import { modelLabel } from '@/config/models'
import { addMessage, listMessages } from '@/db/repo/chat'
import { ConflictError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'
import { listStageRuns, recordUsage } from '@/db/repo/runs'
import type { DecisionAnswer, PendingRequest } from '@/domain/schemas'
import type { createMastra } from '@/mastra/create'
import { assertWithinBudget, describe, getPendingDecision } from '@/orchestrator/stages'
import { buildChatContext } from './context'
import { listProposals, type ProposalView } from './proposals'

export const ChatInput = z.object({
  message: z.string().trim().min(1).max(4000),
  focus: z.object({ cardId: z.string().optional(), decisionId: z.string().optional() }).optional(),
})
export type ChatInput = z.infer<typeof ChatInput>

/** What streams back to the sender of a message. */
export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'proposal'; proposal: ProposalView }
  | { type: 'answer-suggestion'; runId: string; decisionId: string; answer: DecisionAnswer }
  | { type: 'done'; messageId: string; interrupted: boolean }
  | { type: 'error'; message: string }

const HISTORY = 20
const MAX_STEPS = 5

/** Projects with a reply in progress: one at a time. */
const busy = new Set<string>()

export type ChatDeps = { mastra?: ReturnType<typeof createMastra> }

type Chunk = { type: string; payload?: Record<string, unknown> }
type Usage = { inputTokens?: number; outputTokens?: number }
type ToolOutput = { proposalId?: string; draft?: { decisionId: string; answer: DecisionAnswer } }

/**
 * Takes a message: checks the budget, saves it and builds the context. The returned `run` streams
 * the reply through `emit` and saves it, also when `signal` stops it. Call `run` exactly once.
 */
export async function startChatReply(projectId: string, input: ChatInput, deps: ChatDeps = {}) {
  const project = await getProject(projectId)
  await assertWithinBudget(project)
  const versionId = project.currentVersionId
  if (!versionId) throw new ConflictError('The project has no working version.')
  if (busy.has(projectId)) throw new ConflictError('A reply is still being written. Stop it or wait for it.')
  busy.add(projectId)

  try {
    const mastra = deps.mastra ?? (await import('@/mastra')).mastra
    const history = await listMessages(projectId, HISTORY)
    await addMessage({ projectId, role: 'user', content: input.message, focus: input.focus })

    const waiting = (await listStageRuns(projectId)).find((r) => r.status === 'suspended')
    const pending: PendingRequest | null = waiting ? ((await getPendingDecision(projectId, waiting.runId, { mastra }))?.request ?? null) : null
    const system = await buildChatContext({ project, versionId, pending, focus: input.focus, proposals: await listProposals(projectId) })

    const turn = (role: 'user' | 'assistant', content: string) =>
      role === 'user' ? { role: 'user' as const, content } : { role: 'assistant' as const, content }
    const messages = [...history.filter((m) => m.content).map((m) => turn(m.role, m.content)), turn('user', input.message)]
    const messageId = randomUUID()
    const requestContext = new RequestContext()
    requestContext.set('projectId', projectId)
    requestContext.set('versionId', versionId)
    requestContext.set('messageId', messageId)
    requestContext.set('pending', pending)

    /** Sends on what a tool made; true when there was something to send. */
    const forward = async (toolName: string, output: ToolOutput, emit: (event: ChatEvent) => void) => {
      if (toolName === 'proposeChange' && output.proposalId) {
        const proposal = (await listProposals(projectId)).find((p) => p.id === output.proposalId)
        if (proposal) emit({ type: 'proposal', proposal })
        return true
      }
      if (toolName === 'suggestAnswer' && output.draft && waiting) {
        emit({ type: 'answer-suggestion', runId: waiting.runId, ...output.draft })
        return true
      }
      return false
    }

    const run = async (emit: (event: ChatEvent) => void, signal?: AbortSignal) => {
      const started = Date.now()
      let reply = ''
      let newStep = false
      let acted = false
      let failure: string | undefined
      const usage = { inputTokens: 0, outputTokens: 0 }
      try {
        try {
          const out = await mastra.getAgent('assistant').stream(messages, { system, requestContext, maxSteps: MAX_STEPS, abortSignal: signal })
          for await (const chunk of out.fullStream as AsyncIterable<Chunk>) {
            if (signal?.aborted) break
            const payload = chunk.payload ?? {}
            if (chunk.type === 'text-delta') {
              const delta = (newStep && reply ? '\n\n' : '') + String(payload.text ?? '')
              newStep = false
              reply += delta
              emit({ type: 'text', delta })
            } else if (chunk.type === 'step-finish') {
              newStep = true
              const step = (payload.output as { usage?: Usage } | undefined)?.usage
              usage.inputTokens += step?.inputTokens ?? 0
              usage.outputTokens += step?.outputTokens ?? 0
            } else if (chunk.type === 'tool-result') {
              if (await forward(String(payload.toolName), (payload.result ?? {}) as ToolOutput, emit)) acted = true
            } else if (chunk.type === 'error') {
              failure = describe(payload.error) ?? 'The model could not answer.'
            }
          }
        } catch (error) {
          if (!signal?.aborted) failure = describe(error) ?? 'The model could not answer.'
        }

        const interrupted = signal?.aborted ?? false
        // Some models stop after reasoning, with nothing to show for it. Say so instead of staying silent.
        if (!failure && !interrupted && !reply && !acted) failure = 'The model gave no answer. Send your message again.'
        // Not every provider reports tokens (none for a stopped call): estimate, so the budget still counts.
        if (!usage.inputTokens) {
          usage.inputTokens = Math.ceil((system.length + JSON.stringify(messages).length) / 4)
          usage.outputTokens = Math.ceil(reply.length / 4)
        }
        await recordUsage({ projectId, stage: 'chat', model: modelLabel('assistant'), ...usage, costUsd: 0, latencyMs: Date.now() - started })
        // Saved even without text after a tool call, so a proposal keeps its place in the conversation.
        const made = (await listProposals(projectId)).some((p) => p.messageId === messageId)
        if (reply || made) {
          await addMessage({ id: messageId, projectId, role: 'assistant', content: reply, interrupted: interrupted || Boolean(failure) })
        }
        if (failure) {
          console.error(`Chat reply for project ${projectId} failed:`, failure)
          emit({ type: 'error', message: failure })
        } else emit({ type: 'done', messageId, interrupted })
      } finally {
        busy.delete(projectId)
      }
    }

    return { run }
  } catch (error) {
    busy.delete(projectId)
    throw error
  }
}
