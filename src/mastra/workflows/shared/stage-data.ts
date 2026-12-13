import { getProject } from '@/db/repo/projects'
import { addCards, getCard, listCards, removeCards, replaceStageCards, setCardStatus, setFeaturePriority, updateCard, type DraftCard } from '@/db/repo/cards'
import { listCardChecks, saveCardChecks, type CardCheckInput } from '@/db/repo/evidence'
import { saveFeasibility } from '@/db/repo/feasibility'
import { createIssues, dropCardIssues, dropOpenIssues, resolveIssues } from '@/db/repo/issues'
import { listLinks } from '@/db/repo/links'
import { recordUsage } from '@/db/repo/runs'
import { db } from '@/db/client'
import { ConflictError } from '@/db/repo/errors'
import type { Priority } from '@/domain/card-data'
import { draftData, type CardDraft } from '@/domain/decompose'
import type { FeasibilityReport } from '@/domain/plan'
import { RephrasingRecord } from '@/domain/rephrase'
import { Resources, type Card } from '@/domain/schemas'

export type ProjectContext = {
  title: string
  ideaText: string
  rephrasing: RephrasingRecord | null
  /** What the user said they can spend; null when they filled in nothing. */
  resources: Resources | null
  /** The version stages write to (cards are edited on the working version). */
  workingVersionId: string
}

export type NewIssueInput = { cardId: string | null; kind: string; description: string; impact: number }
export type LinkView = { id?: string; fromCardId: string; toCardId: string; relation: string }
export type CardChange = { title?: string; body?: string; data?: Record<string, unknown> }

/**
 * Everything a stage workflow reads from and writes to the app database. A seam, like the
 * decision log: tests that run workflows without Postgres swap in an in-memory version.
 */
export type StageData = {
  loadContext(projectId: string): Promise<ProjectContext>
  saveRephrasing(projectId: string, record: RephrasingRecord): Promise<void>
  listCards(versionId: string): Promise<Card[]>
  replaceStageCards(
    versionId: string,
    stage: string,
    drafts: CardDraft[],
    links: { from: string; to: string; relation: string }[],
    generatedBy: { model: string; promptVersion: string },
  ): Promise<{ cards: Card[]; refToId: Record<string, string> }>
  /** A checker flags a card (AMBIGUOUS, MISSING, CONFLICT). Never touches a CONFIRMED card. */
  flagCard(versionId: string, cardId: string, status: Card['status']): Promise<void>
  saveIssues(versionId: string, issues: NewIssueInput[]): Promise<string[]>
  resolveIssues(versionId: string, issueIds: string[]): Promise<void>
  /**
   * Puts a clarified text on a card. Only a user's answer confirms the card; an auto or
   * simulated answer leaves it PROPOSED (the system never sets CONFIRMED).
   */
  applyClarification(versionId: string, cardId: string, body: string, decidedByUser: boolean): Promise<void>
  listLinks(versionId: string): Promise<LinkView[]>
  /** Adds cards beside the ones that are there. Link ends are draft refs or existing card ids. */
  addCards(
    versionId: string,
    stage: string,
    drafts: DraftCard[],
    links: { from: string; to: string; relation: string }[],
    generatedBy: { model: string; promptVersion: string },
  ): Promise<{ cards: Card[]; refToId: Record<string, string> }>
  /** Removes cards with their links, open issues and evidence checks. */
  removeCards(versionId: string, cardIds: string[]): Promise<void>
  /** See `setFeaturePriority`: a priority the user decided is never overwritten by a stage. */
  setPriority(versionId: string, cardId: string, priority: Priority, reason: string, byUser: boolean): Promise<void>
  /**
   * Changes a card after a question about it. A user's answer edits and confirms it; an auto or
   * simulated one leaves it PROPOSED and never touches a CONFIRMED card. Returns whether it applied.
   */
  reviseCard(versionId: string, cardId: string, change: CardChange, decidedByUser: boolean): Promise<boolean>
  saveChecks(versionId: string, checks: CardCheckInput[]): Promise<void>
  listChecks(versionId: string): Promise<(CardCheckInput & { pageKind: string })[]>
  dropIssues(versionId: string, kinds: string[], cardIds: (string | null)[]): Promise<void>
  /** Replaces the version's feasibility report. */
  saveFeasibility(versionId: string, report: Omit<FeasibilityReport, 'stale'>): Promise<void>
  recordUsage(event: {
    projectId: string
    stage: string
    model: string
    inputTokens: number
    outputTokens: number
    latencyMs: number
  }): Promise<void>
}

const databaseStageData: StageData = {
  async loadContext(projectId) {
    const project = await getProject(projectId)
    if (!project.currentVersionId) throw new ConflictError('The project has no working version.')
    const parsed = RephrasingRecord.safeParse(project.rephrasing)
    return {
      title: project.title,
      ideaText: project.ideaText,
      rephrasing: parsed.success ? parsed.data : null,
      resources: Resources.safeParse(project.resources).data ?? null,
      workingVersionId: project.currentVersionId,
    }
  },

  async saveRephrasing(projectId, record) {
    await db().project.update({ where: { id: projectId }, data: { rephrasing: record } })
  },

  listCards: (versionId) => listCards(versionId),

  async replaceStageCards(versionId, stage, drafts, links, generatedBy) {
    await dropOpenIssues(versionId, ['ambiguous', 'missing', 'conflict'])
    return replaceStageCards(versionId, stage, drafts.map((d) => ({ ...d, data: draftData(d) })), links, generatedBy)
  },

  async flagCard(versionId, cardId, status) {
    const card = await getCard(versionId, cardId)
    if (card.status === 'CONFIRMED') return
    await setCardStatus(versionId, cardId, status, 'system')
  },

  saveIssues: (versionId, issues) => createIssues(versionId, issues),
  resolveIssues: (versionId, ids) => resolveIssues(versionId, ids),

  async applyClarification(versionId, cardId, body, decidedByUser) {
    if (decidedByUser) {
      await updateCard(versionId, cardId, { body }, 'user') // a user edit confirms the card
      return
    }
    const card = await getCard(versionId, cardId)
    if (card.status === 'CONFIRMED') return
    await updateCard(versionId, cardId, { body }, 'system')
    await setCardStatus(versionId, cardId, 'PROPOSED', 'system')
  },

  listLinks: (versionId) => listLinks(versionId),
  addCards: (versionId, stage, drafts, links, generatedBy) => addCards(versionId, stage, drafts, links, generatedBy),
  removeCards: (versionId, ids) => removeCards(versionId, ids),

  async setPriority(versionId, cardId, priority, reason, byUser) {
    await setFeaturePriority(versionId, cardId, priority, reason, byUser)
  },

  async reviseCard(versionId, cardId, change, decidedByUser) {
    if (decidedByUser) {
      await updateCard(versionId, cardId, change, 'user') // also confirms it, even with nothing to change
      return true
    }
    const card = await getCard(versionId, cardId)
    if (card.status === 'CONFIRMED') return false
    if (Object.keys(change).length) await updateCard(versionId, cardId, change, 'system')
    await setCardStatus(versionId, cardId, 'PROPOSED', 'system')
    return true
  },

  saveChecks: (versionId, checks) => saveCardChecks(versionId, checks),
  listChecks: (versionId) => listCardChecks(versionId),
  dropIssues: (versionId, kinds, cardIds) => dropCardIssues(versionId, kinds, cardIds),
  saveFeasibility: (versionId, report) => saveFeasibility(versionId, report),

  async recordUsage(event) {
    await recordUsage({ ...event, costUsd: 0 }) // no price table yet: the token budget works, the dollar one does not
  },
}

let current: StageData = databaseStageData

/** Tests without a database swap in an in-memory implementation. */
export function setStageData(data: StageData): void {
  current = data
}

export function resetStageData(): void {
  current = databaseStageData
}

export function stageData(): StageData {
  return current
}
