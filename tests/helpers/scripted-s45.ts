import type { OpportunityOutput, ScopeOutput } from '@/domain/scope'
import type { CheckerOutput, QualityOutput, RequirementsOutput } from '@/domain/requirements'
import { promptText } from './scripted-agents'

export type S45Script = {
  /** Replaces the default candidates; receives the ids of the research cells in the prompt. */
  opportunities?: (cellIds: string[]) => OpportunityOutput['candidates']
  /** Priority and uncertainty by feature title; a feature not listed is a sure "must". */
  scope?: Record<string, { priority: 'must' | 'should' | 'could' | 'not_now'; uncertainty: number }>
  requirements?: (feature: string, attempt: number) => RequirementsOutput['requirements']
  quality?: (user: string) => QualityOutput['qualityRequirements']
  checker?: (findings: { id: string; cardId: string; text: string }[], user: string) => Partial<CheckerOutput>
}

/** One candidate resting on every given cell, and one that claims nothing. */
export const candidates = (cellIds: string[]): OpportunityOutput['candidates'] => [
  {
    title: 'Reply to reschedule',
    body: 'Patients move their visit by answering the reminder.',
    existsToday: cellIds.filter((id) => id.endsWith('what_it_does')).map((id) => ({ text: 'Remindly sends SMS reminders.', cells: [id] })),
    unmetNeed: cellIds.filter((id) => id.endsWith('limitation')).map((id) => ({ text: 'Remindly patients cannot reschedule by replying.', cells: [id] })),
    whyItMatters: 'An empty slot can be offered again.',
    forWhom: 'Patients of small clinics.',
    testableBy: 'Ask five receptionists how patients move visits today.',
    addressesCardIds: ['p', 'ghost'],
  },
]

export const requirement = (title: string, over: Partial<RequirementsOutput['requirements'][number]> = {}): RequirementsOutput['requirements'][number] => ({
  title,
  story: { role: 'receptionist', want: `the app to handle "${title}"`, benefit: 'I do not have to call' },
  priority: 'must',
  acceptanceCriteria: [{ given: 'an appointment tomorrow at 10:00', when: 'it is 24 hours before', then: 'the patient receives 1 message' }],
  edgeCases: ['the number is invalid'],
  ...over,
})

export const privacy: QualityOutput['qualityRequirements'][number] = {
  title: 'Patient data is private',
  body: 'Only signed-in clinic staff can see patient data.',
  category: 'privacy',
  target: '0 patient records readable without signing in',
  howVerified: 'Try every page signed out.',
  refinesCardId: '',
}

export const rewrite = (resolution: string, recommended = false) => ({ title: resolution.slice(0, 40), explanation: 'A way to check it.', example: 'Time it.', resolution, recommended })

/** Plays the four agents of S4 and S5 and the verifier. Returns null for other prompts, so it composes. */
export function scriptedS45(script: S45Script = {}, verdict = 'SUPPORTS') {
  const seen = { finder: [] as string[], planner: [] as string[], writer: [] as string[], checker: [] as string[], verifier: [] as string[] }
  const attempts: Record<string, number> = {}
  const respond = (promptJson: string): unknown | null => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the OPPORTUNITY FINDER')) {
      seen.finder.push(user)
      const cellIds = [...user.matchAll(/<page id="([^"]+)"/g)].map((m) => m[1])
      return { candidates: (script.opportunities ?? candidates)(cellIds), ownUse: { explanation: 'Build it for your own clinic.', example: 'Use it for a month.' } }
    }
    if (system.includes('You are the SCOPE PLANNER')) {
      seen.planner.push(user)
      const features = JSON.parse(user.slice(user.indexOf('Features to plan:\n') + 'Features to plan:\n'.length)) as { id: string; title: string }[]
      const out: ScopeOutput = {
        features: features.map((f) => ({ cardId: f.id, reason: `It serves the goal of fewer missed visits.`, ...(script.scope?.[f.title] ?? { priority: 'must', uncertainty: 0.1 }) })),
      }
      return out
    }
    if (system.includes('You are the REQUIREMENT WRITER')) {
      seen.writer.push(user)
      if (user.includes('Write the quality requirements')) return { qualityRequirements: script.quality?.(user) ?? [privacy] }
      const feature = /Feature: (.*)/.exec(user)![1]
      attempts[feature] = (attempts[feature] ?? 0) + 1
      return { requirements: script.requirements?.(feature, attempts[feature]) ?? [requirement(`Handle ${feature}`)] }
    }
    if (system.includes('You are the REQUIREMENT CHECKER')) {
      seen.checker.push(user)
      const findings = JSON.parse(user.slice(user.indexOf('Vague findings:\n') + 'Vague findings:\n'.length)) as { id: string; cardId: string; text: string }[]
      return {
        issues: [],
        rewrites: findings.map((f) => ({
          findingId: f.id,
          options: [rewrite('It must load fast.'), rewrite('Every screen loads within 2 seconds on a 4G phone.', true), rewrite('Every screen loads within 5 seconds.')],
        })),
        ...script.checker?.(findings, user),
      }
    }
    if (system.includes('You are the VERIFIER') && user.includes('Remindly patients cannot')) {
      seen.verifier.push(user)
      const checks = JSON.parse(user.slice(user.indexOf('Checks:\n') + 'Checks:\n'.length)) as { id: string }[]
      return { checks: checks.map((c) => ({ id: c.id, verdict, rationale: 'scripted' })) }
    }
    return null
  }
  return { respond, seen }
}
