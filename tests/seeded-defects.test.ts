import { describe, expect, it } from 'vitest'
import { judgeInput } from '@/domain/judge-input'
import { JUDGES } from '@/domain/judges'
import { renderSections } from '@/domain/render-spec'
import { checkRequirements } from '@/domain/requirement-checks'
import { structureFindings } from '@/domain/structure'
import { buildSubject, evaluateJudges, loadSeededDataset, type Reviewer } from '@/eval/seeded-defects'
import { scores } from './helpers/scripted-s89'

const data = loadSeededDataset()

describe('the seeded-defect set', () => {
  it('has 30 to 60 items covering every kind of defect', () => {
    expect(data.items.length).toBeGreaterThanOrEqual(30)
    expect(data.items.length).toBeLessThanOrEqual(60)
    expect(new Set(data.items.map((i) => i.defect))).toEqual(
      new Set(['vague_requirement', 'missing_criteria', 'uncovered_must', 'contradiction', 'personal_data_no_rule', 'quote_mismatch', 'invented_product', 'competitor_only_opportunity', 'unrealistic_plan']),
    )
    expect(new Set(data.items.flatMap((i) => i.judges))).toEqual(new Set(JUDGES))
  })

  it('starts from specs that the checks in code accept, with a plan that fits', () => {
    for (const spec of data.specs) {
      const subject = buildSubject(spec)
      expect(structureFindings(subject.data), spec.id).toEqual([])
      expect(checkRequirements({ ...subject.data, idea: subject.idea }), spec.id).toEqual([])
      expect(subject.data.feasibility!.estimate.verdict, spec.id).toBe('fits')
      expect(renderSections(subject.data).filter((s) => s.markdown === '_Not yet generated._').map((s) => s.title), spec.id).toEqual(['Decision history'])
    }
  })

  it('changes what the judges are shown, in every item', () => {
    for (const item of data.items) {
      const spec = data.specs.find((s) => s.id === item.spec)!
      for (const judge of item.judges) {
        expect(judgeInput(judge, buildSubject(spec, item.changes)), `${item.id} ${judge}`).not.toBe(judgeInput(judge, buildSubject(spec)))
      }
    }
  })

  it('runs every item through the judges and scores them', async () => {
    let calls = 0
    // The requirements judge finds everything that names a requirement; the others find nothing.
    const review: Reviewer = async (judge) => {
      calls++
      const cards = ['FR-1', 'FR-2', 'FR-3', 'FR-4', 'FR-5', 'NFR-1', 'NFR-2']
      return { findings: judge === 'requirements' ? [{ issue: 'x', reason: 'y', severity: 'MAJOR', suggestion: 'z', cards }] : [], scores: scores(judge, 6) }
    }
    const report = await evaluateJudges(review)
    expect(report.items).toHaveLength(data.items.length)
    expect(calls).toBe((data.items.length + data.specs.length) * JUDGES.length)
    expect(report.judges.requirements).toMatchObject({ recall: 1, majorOnSound: 2, scoreOnSound: 6, failed: 0 })
    expect(report.judges.evidence).toMatchObject({ recall: 0, precision: null, majorOnSound: 0 })
    expect(report.sound.clinic.requirements).toHaveLength(1)
    // It says the same about the sound spec, which the report shows.
    expect(report.items.find((i) => i.id === 'clinic-vague')).toMatchObject({ caughtBy: ['requirements'], alsoOnSound: ['requirements'] })
  })

  it('counts a judge that fails as not asked', async () => {
    const report = await evaluateJudges(
      async (judge) => {
        if (judge === 'evidence') throw new Error('no key')
        return { findings: [], scores: scores(judge, 8) }
      },
      { items: data.items.filter((i) => i.id === 'clinic-quote'), ask: 'expected' },
    )
    expect(report.items[0]).toMatchObject({ failed: ['evidence'], caughtBy: [] })
    expect(report.judges.evidence).toBeUndefined()
  })
})
