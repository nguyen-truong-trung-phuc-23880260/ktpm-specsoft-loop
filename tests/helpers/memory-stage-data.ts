import type { CardCheckInput } from '@/db/repo/evidence'
import { KEY_PREFIX } from '@/domain/card-data'
import { draftData, type CardDraft } from '@/domain/decompose'
import type { FeasibilityReport } from '@/domain/plan'
import type { RephrasingRecord } from '@/domain/rephrase'
import type { Card, CardType, Resources } from '@/domain/schemas'
import type { StageData } from '@/mastra/workflows/shared/stage-data'

export type MemoryIssue = { id: string; cardId: string | null; kind: string; description: string; impact: number; status: 'open' | 'resolved' }

/** In-memory stand-in for the app database, so stage workflows run in tests without Postgres. */
export function memoryStageData(project: { ideaText: string; rephrasing?: RephrasingRecord | null; resources?: Resources } = { ideaText: 'An idea' }) {
  const state = {
    rephrasing: (project.rephrasing ?? null) as RephrasingRecord | null,
    savedRephrasings: [] as RephrasingRecord[],
    cards: [] as Card[],
    links: [] as { from: string; to: string; relation: string }[],
    issues: [] as MemoryIssue[],
    usage: [] as { stage: string; model: string }[],
    generatedBy: undefined as { model: string; promptVersion: string } | undefined,
    checks: [] as CardCheckInput[],
    /** Kind of page behind each source id, for `listChecks`. */
    pageKinds: {} as Record<string, string>,
    feasibility: null as Omit<FeasibilityReport, 'stale'> | null,
  }
  let n = 0
  const counters: Record<string, number> = {}
  const nextKey = (type: CardType) => `${KEY_PREFIX[type]}-${(counters[type] = (counters[type] ?? 0) + 1)}`

  const data: StageData = {
    async loadContext() {
      return { title: 'Project', ideaText: project.ideaText, rephrasing: state.rephrasing, resources: project.resources ?? null, workingVersionId: 'v1' }
    },
    async saveRephrasing(_id, record) {
      state.rephrasing = record
      state.savedRephrasings.push(record)
    },
    async listCards() {
      return state.cards.map((c) => ({ ...c }))
    },
    async replaceStageCards(_v, _stage, drafts: CardDraft[], links, generatedBy) {
      state.generatedBy = generatedBy
      state.cards = state.cards.filter((c) => c.status === 'CONFIRMED') // a re-run keeps what the user confirmed
      const refToId: Record<string, string> = {}
      const created: Card[] = []
      for (const d of drafts) {
        const id = `c${++n}`
        refToId[d.ref] = id
        created.push({ id, key: nextKey(d.type), type: d.type, title: d.title, body: d.body, data: draftData(d), status: d.status, stale: false, confidence: d.confidence, sourceIds: [] })
      }
      state.cards.push(...created)
      state.links = links.filter((l) => refToId[l.from] && refToId[l.to]).map((l) => ({ ...l, from: refToId[l.from], to: refToId[l.to] }))
      return { cards: created.map((c) => ({ ...c })), refToId }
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
    async listLinks() {
      return state.links.map((l) => ({ fromCardId: l.from, toCardId: l.to, relation: l.relation }))
    },
    async addCards(_v, _stage, drafts, links, generatedBy) {
      state.generatedBy = generatedBy
      const refToId: Record<string, string> = {}
      const created: Card[] = drafts.map((d) => {
        const id = `c${++n}`
        refToId[d.ref] = id
        return { id, key: nextKey(d.type), type: d.type, title: d.title, body: d.body, data: d.data, status: d.status, stale: false, confidence: d.confidence, sourceIds: [] }
      })
      state.cards.push(...created)
      const present = new Set(state.cards.map((c) => c.id))
      for (const l of links) {
        const link = { from: refToId[l.from] ?? l.from, to: refToId[l.to] ?? l.to, relation: l.relation }
        if (present.has(link.from) && present.has(link.to)) state.links.push(link)
      }
      return { cards: created.map((c) => ({ ...c })), refToId }
    },
    async removeCards(_v, ids) {
      state.cards = state.cards.filter((c) => !ids.includes(c.id))
      state.links = state.links.filter((l) => !ids.includes(l.from) && !ids.includes(l.to))
      state.checks = state.checks.filter((c) => !ids.includes(c.cardId))
      state.issues = state.issues.filter((i) => !(i.status === 'open' && i.cardId !== null && ids.includes(i.cardId)))
    },
    async setPriority(_v, id, priority, reason, byUser) {
      const c = state.cards.find((x) => x.id === id)
      if (!c || ((c.data as { byUser?: boolean } | undefined)?.byUser && !byUser)) return
      c.data = { priority, reason, ...(byUser && { byUser: true }) }
    },
    async reviseCard(_v, id, change, decidedByUser) {
      const c = state.cards.find((x) => x.id === id)
      if (!c || (c.status === 'CONFIRMED' && !decidedByUser)) return false
      Object.assign(c, change)
      c.status = decidedByUser ? 'CONFIRMED' : 'PROPOSED'
      return true
    },
    async saveChecks(_v, checks) {
      state.checks.push(...checks)
    },
    async listChecks() {
      return state.checks.map((c) => ({ ...c, pageKind: state.pageKinds[c.sourceId] ?? 'other' }))
    },
    async saveFeasibility(_v, report) {
      state.feasibility = report
    },
    async dropIssues(_v, kinds, cardIds) {
      state.issues = state.issues.filter((i) => !(i.status === 'open' && kinds.includes(i.kind) && cardIds.includes(i.cardId)))
    },
  }
  return { data, state }
}
