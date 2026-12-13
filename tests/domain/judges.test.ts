import { describe, expect, it } from 'vitest'
import { aggregateJudges, judgeOutput, tidyFindings, type JudgeFinding, type JudgeResult } from '@/domain/judges'

const found = (issue: string, targetCardIds: string[], severity: JudgeFinding['severity'] = 'MAJOR'): JudgeFinding => ({
  issue, reason: 'r', severity, suggestion: 'Add it to the design.', targetCardIds,
})

const reports: JudgeResult[] = [
  { judge: 'requirements', scores: { clarity: 9, testability: 8 }, findings: [found('The reminder requirement has no retry when the message fails', ['fr1'])] },
  {
    judge: 'design',
    scores: { completeness: 8 },
    findings: [
      found('No retry is designed when a reminder message fails', ['fr1'], 'SUGGESTION'),
      found('Patient data has no retention rule', ['ent1']),
    ],
  },
  { judge: 'readiness', scores: { clarity: 3, completeness: 7, testability: 7 }, findings: [found('Who pays for the messages is open', [], 'MINOR')] },
]

describe('aggregation', () => {
  it('finds what two judges raised, what one raised alone, and where ratings differ', () => {
    const { consensus, disagreements, stats } = aggregateJudges(reports)
    expect(consensus).toHaveLength(1)
    expect(consensus[0]).toMatchObject({ judges: ['requirements', 'design'], severity: 'MAJOR', targetCardIds: ['fr1'] })
    expect(disagreements.map((d) => d.kind)).toEqual(['severity_gap', 'only_major', 'score_spread'])
    expect(disagreements[1]).toMatchObject({ cluster: { judges: ['design'], targetCardIds: ['ent1'] } })
    expect(disagreements[2]).toEqual({ kind: 'score_spread', criterion: 'clarity', scores: { requirements: 9, readiness: 3 } })
    expect(stats.spread).toEqual({ clarity: { min: 3, max: 9, spread: 6 }, completeness: { min: 7, max: 8, spread: 1 }, testability: { min: 7, max: 8, spread: 1 } })
    expect(stats.pairwise).toContainEqual({ a: 'requirements', b: 'design', agreement: 0.5 })
  })

  it('does not depend on the order the judges finished in', () => {
    expect(aggregateJudges([...reports].reverse())).toEqual(aggregateJudges(reports))
  })

  it('does not chain findings that only share the words of the subject', () => {
    const report = (judge: 'requirements' | 'design' | 'readiness', issue: string): JudgeResult => ({
      judge,
      findings: [{ issue, reason: '', severity: 'MAJOR', suggestion: '', targetCardIds: ['fr1'] }],
      scores: {},
    })
    const { consensus } = aggregateJudges([
      report('requirements', 'No time zone is given for the appointment reminder.'),
      report('design', 'The appointment reminder has no time zone.'),
      report('readiness', 'No task creates staff accounts before the appointment reminder is tested.'),
    ])
    expect(consensus.map((c) => c.judges)).toEqual([['requirements', 'design']])
  })

  it('keeps different points apart, and calls nothing a disagreement with one judge only', () => {
    const one = aggregateJudges([reports[1]])
    expect(one.consensus).toEqual([])
    expect(one.disagreements).toEqual([])
    const two = aggregateJudges([
      { judge: 'scope', scores: {}, findings: [found('The waiting list serves no goal', ['f1'])] },
      { judge: 'design', scores: {}, findings: [found('Login is missing for the receptionist screen', ['f1'])] },
    ])
    expect(two.consensus).toEqual([])
    expect(two.disagreements).toEqual([])
  })

  it('turns card keys into ids and drops keys that name no card', () => {
    const output = judgeOutput('evidence').parse({ scores: { support: 4 }, findings: [{ issue: 'x', reason: 'y', severity: 'MINOR', suggestion: 'z', cards: ['fr-1', 'FR-1', 'FR-9'] }] })
    expect(tidyFindings(output, { 'FR-1': 'id1' })[0].targetCardIds).toEqual(['id1'])
  })
})
