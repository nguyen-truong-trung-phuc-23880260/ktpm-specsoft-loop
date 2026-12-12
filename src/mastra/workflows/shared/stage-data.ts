import { getProject } from '@/db/repo/projects'
import { getCard, listCards, replaceStageCards, setCardStatus, updateCard } from '@/db/repo/cards'
import { createIssues, dropOpenIssues, resolveIssues } from '@/db/repo/issues'
import { recordUsage } from '@/db/repo/runs'
import { db } from '@/db/client'
import { ConflictError } from '@/db/repo/errors'
import { draftData, type CardDraft } from '@/domain/decompose'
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

export type NewIssueInput = { cardId: string; kind: string; description: string; impact: number }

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
