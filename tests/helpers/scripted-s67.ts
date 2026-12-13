import type { DesignOutput, TechAdviceOutput } from '@/domain/design'
import type { PlanAdviceOutput, PlanOutput } from '@/domain/plan'
import { promptText } from './scripted-agents'

type Shown = { id: string; type: string; title: string; data?: { priority?: string } }

export type S67Script = {
  /** Areas the advisor offers; receives the technology cell ids in the prompt. */
  areas?: (cellIds: string[], requirements: Shown[]) => TechAdviceOutput['areas']
  /** The design for the requirements and technology choices shown; `attempt` counts from 1. */
  design?: (requirements: Shown[], tech: Shown[], attempt: number) => DesignOutput
  /** Hours (likely) of the one task per requirement. */
  hours?: number
  plan?: (requirements: Shown[], attempt: number) => PlanOutput
  advice?: (cards: Shown[]) => PlanAdviceOutput
}

const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from) + from.length, text.indexOf(to))

const option = (name: string, recommended: boolean, reasons: { text: string; cells: string[] }[] = []) => ({
  name,
  explanation: `${name} is well known and small to run.`,
  example: 'The reminder is sent from it.',
  recommended,
  whyNot: `${name} was not needed.`,
  reasons,
})

export const areas = (cellIds: string[], requirements: Shown[]): TechAdviceOutput['areas'] => [
  {
    area: 'Database',
    question: 'Which database should keep the appointments?',
    uncertainty: 0.8,
    affectedCardIds: requirements.map((r) => r.id),
    options: [
      option('PostgreSQL', true, [
        { text: 'It is free to use.', cells: cellIds.slice(0, 1) },
        { text: 'Most hosts offer it.', cells: [] },
      ]),
      option('SQLite', false),
    ],
  },
]

/** One component and endpoint per requirement, one table of patients, and one screen. */
export function design(requirements: Shown[], tech: Shown[]): DesignOutput {
  const functional = requirements.filter((r) => r.type === 'requirement')
  const quality = requirements.filter((r) => r.type === 'quality_requirement')
  return {
    components: [
      {
        ref: 'cmp-server',
        title: 'Reminder server',
        body: 'Keeps appointments and sends reminders.',
        kind: 'server',
        responsibilities: ['send reminders'],
        implements: [...functional, ...quality].map((r) => r.id),
        uses: ['ent-patient', ...tech.map((t) => t.id)],
      },
    ],
    entities: [
      { ref: 'ent-patient', title: 'Patient', body: 'Who is reminded.', fields: [{ name: 'phone', type: 'text', required: true, notes: '' }], personalData: true, retention: 'Deleted 12 months after the last visit.' },
    ],
    endpoints: [
      {
        ref: 'api-patients',
        title: 'List patients',
        body: 'The patients with a visit soon.',
        kind: 'http',
        method: 'GET',
        path: '/patients',
        auth: 'Signed-in clinic staff',
        request: 'a date',
        response: 'a list',
        errors: [],
        implements: functional.map((r) => r.id),
        uses: ['ent-patient'],
      },
    ],
    screens: [{ ref: 'scr-list', title: 'Visits', body: 'The visits of a day.', purpose: 'See who is coming.', elements: ['a list'], states: ['empty'], implements: [], uses: ['api-patients'] }],
    techCoverage: [],
  }
}

/** A first milestone and one task per requirement, each after the one before. */
export function plan(requirements: Shown[], hours: number): PlanOutput {
  return {
    milestones: [
      {
        title: 'Walking skeleton',
        outcome: 'One reminder goes from start to end.',
        tasks: requirements.map((r, i) => ({
          ref: `t${i + 1}`,
          title: `Build ${r.title}`,
          body: 'Code and tests.',
          hours: { low: hours / 2, likely: hours, high: hours * 2 },
          doneWhen: 'Its tests pass.',
          delivers: [r.id],
          dependsOn: i ? [`t${i}`] : [],
        })),
      },
    ],
    runningCosts: [{ name: 'App server', kind: 'hosting', unitsPerMonth: 1, priceCell: '', unitPriceUsd: 0 }],
  }
}

/** Plays the four agents of S6 and S7. Returns null for other prompts, so it composes. */
export function scriptedS67(script: S67Script = {}) {
  const seen = { advisor: [] as string[], designer: [] as string[], planner: [] as string[], planAdvisor: [] as string[] }
  const respond = (promptJson: string): unknown | null => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the TECHNOLOGY ADVISOR')) {
      seen.advisor.push(user)
      const requirements = JSON.parse(between(user, 'Requirements:\n', '\n\nAlready decided:')) as Shown[]
      const cellIds = [...user.matchAll(/<page id="([^"]+)"/g)].map((m) => m[1])
      return { areas: (script.areas ?? areas)(cellIds, requirements) }
    }
    if (system.includes('You are the SOLUTION DESIGNER')) {
      seen.designer.push(user)
      const requirements = JSON.parse(between(user, 'Requirements:\n', '\n\nTechnology choices:')) as Shown[]
      const tech = JSON.parse(between(user, 'Technology choices:\n', '\n\nDesign cards already there')) as Shown[]
      return (script.design ?? design)(requirements, tech, seen.designer.length)
    }
    if (system.includes('You are the PLAN ADVISOR')) {
      seen.planAdvisor.push(user)
      const cards = JSON.parse(user.slice(user.indexOf('Cards:\n') + 'Cards:\n'.length)) as Shown[]
      return script.advice?.(cards) ?? { explanation: 'Each requirement is a large task.', options: [] }
    }
    if (system.includes('You are the PLANNER')) {
      seen.planner.push(user)
      const requirements = JSON.parse(between(user, 'Requirements:\n', '\n\nDesign:')) as Shown[]
      return script.plan?.(requirements, seen.planner.length) ?? plan(requirements, script.hours ?? 4)
    }
    return null
  }
  return { respond, seen }
}
