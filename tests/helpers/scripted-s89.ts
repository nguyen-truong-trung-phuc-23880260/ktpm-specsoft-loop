import type { JudgeOutput } from '@/domain/judges'
import { CRITERIA, JUDGES } from '@/domain/judges'
import type { JudgeId } from '@/domain/schemas'
import { promptText } from './scripted-agents'

export const JUDGE_HEADINGS: Record<JudgeId, string> = {
  scope: 'You are the SCOPE JUDGE',
  requirements: 'You are the REQUIREMENTS JUDGE',
  design: 'You are the DESIGN JUDGE',
  evidence: 'You are the EVIDENCE JUDGE',
  readiness: 'You are the BUILD READINESS JUDGE',
}

export const scores = (judge: JudgeId, value: number) => Object.fromEntries(CRITERIA[judge].map((c) => [c, value]))

export type Finding = JudgeOutput['findings'][number]

export const finding = (issue: string, cards: string[], severity: Finding['severity'] = 'MAJOR', suggestion = 'Change it.'): Finding => ({
  issue,
  reason: 'The specification shows it.',
  severity,
  suggestion,
  cards,
})

export type S89Script = {
  judge?: (judge: JudgeId, user: string) => JudgeOutput
  /** New wording per id of the texts shown to the editor. */
  edit?: (texts: { id: string; text: string }[]) => { id: string; text: string }[]
}

/** Plays the editor and the five judges. Returns null for other prompts, so it composes. */
export function scriptedS89(script: S89Script = {}) {
  const seen = { editor: [] as string[], judges: {} as Partial<Record<JudgeId, string>> }
  const respond = (promptJson: string): unknown | null => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the EDITOR')) {
      seen.editor.push(user)
      const texts = JSON.parse(user.slice(user.indexOf('Texts:\n') + 'Texts:\n'.length)) as { id: string; text: string }[]
      return { edits: script.edit?.(texts) ?? [] }
    }
    const judge = JUDGES.find((j) => system.includes(JUDGE_HEADINGS[j]))
    if (!judge) return null
    seen.judges[judge] = user
    return script.judge?.(judge, user) ?? { findings: [], scores: scores(judge, 8) }
  }
  return { respond, seen }
}
