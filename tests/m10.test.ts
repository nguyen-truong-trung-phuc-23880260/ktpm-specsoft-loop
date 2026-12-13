import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { MODELS, modelLabel } from '@/config/models'
import { switches, withSwitches } from '@/config/variant'
import { barChart, scatterChart } from '@/eval/charts'
import type { ItemRecord, RunRecord } from '@/eval/experiments'
import { readRatings } from '@/eval/human-check'
import { againstFull, byItem, METRICS, repeatSpread } from '@/eval/report'
import { summarize } from '@/eval/stats'
import { variantsOf } from '@/eval/experiments'

const item = (useCaseId: string, intent: number | null): ItemRecord => ({
  useCaseId,
  error: null,
  output: null,
  scores: { 'intent-match': { score: intent, reason: null, error: null } },
})
const run = (variant: RunRecord['variant'], repeat: number, items: ItemRecord[]): RunRecord => ({ variant, repeat, experimentId: 'e', finishedAt: '2026-12-13', models: {}, items })
const intent = METRICS.find((m) => m.id === 'intent-match')!

describe('M10: switches', () => {
  it('are off unless a variant turns them on, and stay inside its run', async () => {
    expect(switches()).toEqual({})
    await withSwitches({ askEverything: true }, async () => expect(switches().askEverything).toBe(true))
    expect(switches()).toEqual({})
  })

  it('puts the judges on one model (A5), which MODEL_OVERRIDE has already done', async () => {
    const before = process.env.MODEL_OVERRIDE
    try {
      delete process.env.MODEL_OVERRIDE
      await withSwitches({ judgeModel: MODELS.generator }, async () => expect(modelLabel('judge:scope')).toBe(MODELS.generator))
      process.env.MODEL_OVERRIDE = 'ollama/local'
      await withSwitches({ judgeModel: MODELS.generator }, async () => expect(modelLabel('judge:scope')).toBe('ollama/local'))
    } finally {
      if (before === undefined) delete process.env.MODEL_OVERRIDE
      else process.env.MODEL_OVERRIDE = before
    }
  })

  it('picks variants by id and refuses an unknown one', () => {
    expect(variantsOf(['b1', ' full ']).map((v) => v.id)).toEqual(['B1', 'FULL'])
    expect(variantsOf().length).toBe(9)
    expect(() => variantsOf(['A7'])).toThrow('Unknown variant')
  })
})

describe('M10: statistics of the report', () => {
  const runs = [
    run('FULL', 1, [item('a', 1), item('b', 0.5), item('c', null)]),
    run('FULL', 2, [item('a', 0.8), item('b', 0.5)]),
    run('B1', 1, [item('a', 0.4), item('c', 0.9)]),
  ]

  it('averages the repeats of an item first and skips what has no score', () => {
    expect([...byItem(runs, 'FULL', intent)]).toEqual([['a', 0.9], ['b', 0.5]])
    expect(repeatSpread(runs, 'FULL', intent)).toBeCloseTo(0.0707, 3)
    expect(repeatSpread(runs, 'B1', intent)).toBeNull()
  })

  it('compares a variant with FULL only on the items both have', () => {
    expect(againstFull(runs, 'B1', intent)).toMatchObject({ n: 1, mean: -0.5 })
  })

  it('gives the same interval every time, around the mean', () => {
    const values = [0, 0.25, 0.5, 0.75, 1]
    const s = summarize(values)!
    expect(summarize(values)).toEqual(s)
    expect(s.mean).toBe(0.5)
    expect(s.low).toBeLessThan(0.5)
    expect(s.high).toBeGreaterThan(0.5)
    expect(summarize([])).toBeNull()
  })
})

describe('M10: charts', () => {
  const percent = (v: number) => `${Math.round(v * 100)}%`

  it('labels a share axis in percent and escapes text', () => {
    const chart = barChart('A < B', [{ label: 'B1', value: 0.5, low: 0.4, high: 0.6 }], percent)
    expect(chart).toContain('A &lt; B')
    expect(chart).toContain('>25%<')
    expect(chart).not.toContain('>0.25<')
  })

  it('gives points that lie on top of each other one label', () => {
    const chart = scatterChart('q', [{ label: 'FULL', x: 100, y: 0.8 }, { label: 'A1', x: 101, y: 0.8 }, { label: 'B1', x: 5, y: 0.2 }], { x: 'Tokens', y: 'Intent' })
    expect(chart).toContain('>FULL, A1<')
    expect(chart).toContain('>B1<')
    expect(chart.match(/<circle/g)).toHaveLength(3)
  })
})

describe('M10: human ratings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'specsoft-ratings-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('turns letters back into variants and skips rows without all marks', () => {
    mkdirSync(join(dir, 'human-check'))
    writeFileSync(join(dir, 'human-check', 'key.json'), JSON.stringify({ uc: { X: 'B2', Y: 'FULL' } }))
    writeFileSync(join(dir, 'human-check', 'ratings-template.csv'), 'rater,item,spec,clarity,completeness,buildable\n,uc,X,,,\n')
    writeFileSync(join(dir, 'human-check', 'ratings-an.csv'), 'rater,item,spec,clarity,completeness,buildable\nAn,uc,X,3,2,2\nAn;uc;y;5;4;4\nAn,uc,X,9,1,1\nAn,uc,Y,,,\n')
    expect(readRatings(dir)).toEqual([
      { rater: 'An', item: 'uc', variant: 'B2', marks: { clarity: 3, completeness: 2, buildable: 2 } },
      { rater: 'An', item: 'uc', variant: 'FULL', marks: { clarity: 5, completeness: 4, buildable: 4 } },
    ])
  })
})
