import { switches } from '@/config/variant'
import { structureFindings, structureIssueScope } from '@/domain/structure'
import { stageData } from './stage-data'

/** Replaces the open design and plan issues with what the checks find now. */
export async function refreshStructureIssues(versionId: string) {
  const data = stageData()
  const [cards, links] = [await data.listCards(versionId), await data.listLinks(versionId)]
  const scope = structureIssueScope(cards)
  await data.dropIssues(versionId, ['uncovered'], scope.uncovered)
  await data.dropIssues(versionId, ['conflict'], scope.conflict)
  const findings = structureFindings({ cards, links }, { design: !switches().skipRuleChecks })
  await data.saveIssues(versionId, findings.map(({ cardId, kind, description, impact }) => ({ cardId, kind, description, impact })))
  return { cards, links, findings }
}
