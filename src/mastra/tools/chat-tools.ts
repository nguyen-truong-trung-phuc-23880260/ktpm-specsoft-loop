import type { RequestContext } from '@mastra/core/request-context'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { createProposal } from '@/chat/proposals'
import { listCards } from '@/db/repo/cards'
import { listLinks } from '@/db/repo/links'
import { answerProblem } from '@/domain/decisions'
import { SpecPatch } from '@/domain/patch'
import { CELL_KEYS, CELL_LABELS, isShownAsFact } from '@/domain/research'
import { CardType, DecisionAnswer, isBatchRequest, type PendingRequest } from '@/domain/schemas'
import { research } from '@/research/store'

/**
 * The assistant's tools (planning/05-agents-tools-judges.md). None writes to the spec, confirms a
 * card, answers a decision or starts a stage. The project, the version and the pending decision
 * come from `requestContext`, which our chat service sets, never from the model's input.
 */

function scope(context: RequestContext | undefined) {
  const projectId = context?.get('projectId') as string | undefined
  const versionId = context?.get('versionId') as string | undefined
  if (!projectId || !versionId) throw new Error('Chat tools need a project in the request context')
  return { projectId, versionId }
}

export const readCards = createTool({
  id: 'read_cards',
  description: 'Read cards in full, with their typed data and links. Filter by keys ("FR-3") or types; no filter reads all.',
  inputSchema: z.object({ keys: z.array(z.string()).optional(), types: z.array(CardType).optional() }),
  execute: async ({ keys, types }, ctx) => {
    const { versionId } = scope(ctx?.requestContext)
    const [cards, links] = await Promise.all([listCards(versionId), listLinks(versionId)])
    const wanted = new Set(keys?.map((k) => k.toUpperCase()))
    const key = new Map(cards.map((c) => [c.id, c.key]))
    const found = cards.filter((c) => (!wanted.size || wanted.has(c.key)) && (!types?.length || types.includes(c.type)))
    return {
      cards: found.map((c) => ({
        key: c.key,
        type: c.type,
        status: c.status,
        stale: c.stale,
        title: c.title,
        body: c.body,
        data: c.data,
        links: links
          .filter((l) => l.fromCardId === c.id || l.toCardId === c.id)
          .map((l) => ({ linkId: l.id, from: key.get(l.fromCardId), relation: l.relation, to: key.get(l.toCardId) })),
      })),
    }
  },
})

export const readResearch = createTool({
  id: 'read_research',
  description: 'Read the comparison table of products and technologies. Only statements checked against a quote are returned.',
  inputSchema: z.object({ subject: z.string().optional() }),
  execute: async ({ subject }, ctx) => {
    const { versionId } = scope(ctx?.requestContext)
    const rows = await research().listRows(versionId)
    const wanted = subject?.trim().toLowerCase()
    return {
      rows: rows
        .filter((r) => !wanted || r.subjectName.toLowerCase().includes(wanted))
        .map((r) => ({
          subject: r.subjectName,
          kind: r.subjectKind,
          facts: CELL_KEYS.flatMap((k) => {
            const cell = r.cells[k]
            if (!isShownAsFact(cell.status)) return []
            const url = r.sources.find((s) => s.id === cell.sourceId)?.url
            return [{ about: CELL_LABELS[r.subjectKind][k], text: cell.text, quote: cell.quote, url }]
          }),
        })),
    }
  },
})

export const proposeChange = createTool({
  id: 'propose_change',
  description:
    'Propose a change to the specification. The user sees it before and after and accepts or rejects it; nothing changes until then. ' +
    'Name existing cards by key; give a new card a `ref` to link it. Returns the problems to fix when the change does not fit.',
  inputSchema: z.object({ summary: z.string().trim().min(1), reason: z.string().trim().min(1), patch: SpecPatch }),
  execute: async ({ summary, reason, patch }, ctx) => {
    const { projectId, versionId } = scope(ctx?.requestContext)
    const messageId = ctx?.requestContext?.get('messageId') as string | undefined
    const result = await createProposal({ projectId, versionId, messageId, origin: 'chat', summary, reason, patch })
    if ('problems' in result) return { problems: result.problems }
    return { proposalId: result.proposal.id, alsoAffects: result.proposal.preview.alsoAffects }
  },
})

export const suggestAnswer = createTool({
  id: 'suggest_answer',
  description:
    'Draft an answer to the question the user is being asked. It is only put into the form; the user decides whether to submit it. ' +
    '`answer` is {"kind":"select","optionId":"B"}, {"kind":"edit","optionId":"B","text":"..."} or {"kind":"other","text":"..."}.',
  inputSchema: z.object({ decisionId: z.string(), answer: DecisionAnswer }),
  execute: async ({ decisionId, answer }, ctx) => {
    scope(ctx?.requestContext)
    const pending = ctx?.requestContext?.get('pending') as PendingRequest | null | undefined
    if (!pending) return { problems: ['The user is not being asked anything right now.'] }
    const questions = isBatchRequest(pending) ? [...pending.items, ...pending.assumed.map((a) => a.request)] : [pending]
    const question = questions.find((q) => q.decisionId === decisionId)
    if (!question) return { problems: [`There is no open question "${decisionId}".`] }
    const problem = answerProblem(question, answer)
    if (problem) return { problems: [problem] }
    return { draft: { decisionId, answer } }
  },
})

export const chatTools = { readCards, readResearch, proposeChange, suggestAnswer }
