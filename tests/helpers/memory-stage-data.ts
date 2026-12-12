import type { CardDraft } from '@/domain/decompose'
import type { RephrasingRecord } from '@/domain/rephrase'
import type { Card } from '@/domain/schemas'
import type { StageData } from '@/mastra/workflows/shared/stage-data'

export type MemoryIssue = { id: string; cardId: string; kind: string; description: string; impact: number; status: 'open' | 'resolved' }

/** In-memory stand-in for the app database, so stage workflows run in tests without Postgres. */
export function memoryStageData(project: { ideaText: string; rephrasing?: RephrasingRecord | null } = { ideaText: 'An idea' }) {
  const state = {
    rephrasing: (project.rephrasing ?? null) as RephrasingRecord | null,
    savedRephrasings: [] as RephrasingRecord[],
    cards: [] as Card[],
    links: [] as { from: string; to: string; relation: string }[],
    issues: [] as MemoryIssue[],
    usage: [] as { stage: string; model: string }[],
    generatedBy: undefined as { model: string; promptVersion: string } | undefined,
  }
  let n = 0

  const data: StageData = {
    async loadContext() {
      return { title: 'Project', ideaText: project.ideaText, rephrasing: state.rephrasing, workingVersionId: 'v1' }
    },
    async saveRephrasing(_id, record) {
      state.rephrasing = record
      state.savedRephrasings.push(record)
    },
    async listCards() {
      return state.cards
    },
    async replaceStageCards(_v, _stage, drafts: CardDraft[], links, generatedBy) {
      state.generatedBy = generatedBy
      state.cards = state.cards.filter((c) => c.status === 'CONFIRMED') // a re-run keeps what the user confirmed
      const refToId: Record<string, string> = {}
      for (const d of drafts) {
        const id = `c${++n}`
        refToId[d.ref] = id
        state.cards.push({ id, type: d.type, title: d.title, body: d.body, status: d.status, stale: false, confidence: d.confidence, sourceIds: [] })
      }
      state.links = links.filter((l) => refToId[l.from] && refToId[l.to]).map((l) => ({ ...l, from: refToId[l.from], to: refToId[l.to] }))
      return { cards: state.cards.map((c) => ({ ...c })), refToId }
    },
    async flagCard(_v, id, status) {
      const c = state.cards.find((x) => x.id === id)
      if (c && c.status !== 'CONFIRMED') c.status = status
    },
    async saveIssues(_v, issues) {
      return issues.map((i) => {
        const id = `i${state.issues.length + 1}`
        state.issues.push({ ...i, id, status: 'open' })
        return id
      })
    },
    async resolveIssues(_v, ids) {
      for (const i of state.issues) if (ids.includes(i.id)) i.status = 'resolved'
    },
    async applyClarification(_v, id, body, decidedByUser) {
      const c = state.cards.find((x) => x.id === id)
      if (!c || (c.status === 'CONFIRMED' && !decidedByUser)) return
      c.body = body
      c.status = decidedByUser ? 'CONFIRMED' : 'PROPOSED'
    },
    async recordUsage(e) {
      state.usage.push(e)
    },
  }
  return { data, state }
}
