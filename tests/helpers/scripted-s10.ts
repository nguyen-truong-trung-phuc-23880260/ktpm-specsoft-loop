import type { PatcherOutput, RevisionPlanOutput } from '@/domain/revision'
import { promptText } from './scripted-agents'

export type ShownCard = { key: string; type: string; status: string; title: string; body: string; data?: Record<string, unknown> }
export type PatcherInput = { decision: string; shown: ShownCard[]; user: string }

export const NO_CHANGE: PatcherOutput = { summary: 'Nothing changes.', add: [], update: [], remove: [], link: [], unlink: [] }

const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from) + from.length
  const end = text.indexOf(to, start)
  return text.slice(start, end < 0 ? undefined : end)
}

export type S10Script = {
  plan?: (points: { id: string }[]) => RevisionPlanOutput
  patch?: (input: PatcherInput) => Partial<PatcherOutput>
}

/** Plays the revision planner and the patcher. Returns null for other prompts, so it composes. */
export function scriptedS10(script: S10Script = {}) {
  const seen = { planner: [] as string[], patcher: [] as PatcherInput[] }
  const respond = (promptJson: string): unknown | null => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the REVISION PLANNER')) {
      seen.planner.push(user)
      const points = JSON.parse(user.slice(user.indexOf('Points:\n') + 'Points:\n'.length)) as { id: string }[]
      return script.plan?.(points) ?? { questions: [] }
    }
    if (!system.includes('You are the PATCHER')) return null
    const input: PatcherInput = {
      decision: between(user, 'The owner decided:\n', '\n\n'),
      shown: JSON.parse(between(user, 'Cards you may change:\n', '\n\nLinks of these cards:')),
      user,
    }
    seen.patcher.push(input)
    return { ...NO_CHANGE, ...script.patch?.(input) }
  }
  return { respond, seen }
}
