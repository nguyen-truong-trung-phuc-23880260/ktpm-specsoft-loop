import 'dotenv/config'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryStore } from '@mastra/core/storage'
import { afterAll, describe, expect, it } from 'vitest'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { deleteProject } from '@/db/repo/projects'
import { JUDGES } from '@/domain/judges'
import { loadRuns, runExperiments, type ItemRecord } from '@/eval/experiments'
import { forgetMeasurements, type Extraction } from '@/eval/measure'
import { writeReport } from '@/eval/report'
import { loadUseCases } from '@/eval/use-cases'
import { VARIANTS, type VariantId } from '@/eval/variants'
import { resetWeb, setWeb } from '@/lib/web'
import { createMastra } from '@/mastra/create'
import { dbAvailable } from './helpers/db'
import { fakeWeb } from './helpers/memory-research'
import { promptText, scriptedAgents } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'
import { scriptedS10 } from './helpers/scripted-s10'
import { HOME, scriptedS3, s3Web } from './helpers/scripted-s3'
import { scriptedS45 } from './helpers/scripted-s45'
import { scriptedS67 } from './helpers/scripted-s67'
import { finding, scores, scriptedS89 } from './helpers/scripted-s89'

const available = await dbAvailable()
const useCase = loadUseCases()[0]

const SPEC: Extraction = {
  requirements: [
    { text: 'The patient gets one reminder a day before the visit.', kind: 'functional', priority: 'must', criteria: ['Given a visit tomorrow, when it is 24 hours before, then one message is sent.'], design: 'C-1', task: 'T-1' },
    { text: 'The list is fast.', kind: 'quality', priority: 'unknown', criteria: [], design: '', task: '' },
  ],
  statements: [
    { text: 'No product reminds patients of small clinics.', subject: 'Remindly', quote: 'Remindly sends SMS reminders to patients of small clinics before each appointment', url: HOME, unmetNeed: true },
    { text: 'Remindly books visits.', subject: 'Remindly', quote: 'Remindly lets every patient book a visit on its own web page', url: HOME, unmetNeed: false },
    { text: 'Phone calls are expensive.', subject: '', quote: '', url: '', unmetNeed: false },
  ],
}

/** Plays the two baseline writers and the three agents that score a spec. */
function scriptedEvaluation(prompt: string): unknown | null {
  const { system } = promptText(prompt)
  if (system.includes('SPEC WRITER')) return '## 6. Functional requirements\n\n- FR-1 (must): one reminder a day before the visit.'
  if (system.includes('You are the SPEC EXTRACTOR')) return SPEC
  if (system.includes('You are the INTENT JUDGE')) return { facts: [{ number: 1, met: true, reason: 'said' }, { number: 2, met: true, reason: 'said' }] }
  if (system.includes('You are the DEVELOPER')) return { questions: [{ question: 'Which SMS service?', blocking: true }, { question: 'Which colour?', blocking: false }] }
  return null
}

function scripted() {
  const s89 = scriptedS89({
    // Two judges flag a requirement until it has been changed, so there is one revision to make.
    judge: (judge, user) => ({
      findings: (judge === 'design' || judge === 'readiness') && !user.includes('offline, read-only') ? [finding('The spec promises offline use, but every screen needs the server', ['FR-1'])] : [],
      scores: scores(judge, 7),
    }),
  })
  const s10 = scriptedS10({ patch: () => ({ summary: 'Offline is read-only.', update: [{ card: 'FR-1', title: 'Read the list of today offline, read-only' }] }) })
  const base = scriptedAgents()
  const s3 = scriptedS3()
  const s45 = scriptedS45()
  const s67 = scriptedS67({ hours: 6 })
  const respond = (prompt: string) => scriptedEvaluation(prompt) ?? s10.respond(prompt) ?? s89.respond(prompt) ?? s45.respond(prompt) ?? s67.respond(prompt) ?? s3.respond(prompt) ?? base.respond(prompt)
  for (const role of ['generator', 'fast', 'verifier', 'evaluator'] as const) setModel(role, scriptedModel(respond))
  for (const judge of JUDGES) setModel(`judge:${judge}`, scriptedModel(respond))
  setWeb(fakeWeb(s3Web()).port)
}

describe.skipIf(!available)('M10: every variant as a Mastra experiment (scripted models, fake web)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'specsoft-eval-'))
  const projects: string[] = []

  afterAll(async () => {
    resetModels()
    resetWeb()
    forgetMeasurements()
    for (const id of projects) await deleteProject(id)
    rmSync(dir, { recursive: true, force: true })
  })

  it('runs B1, B2, FULL and A1 to A6, scores them and writes the report', async () => {
    scripted()
    const mastra = createMastra({ storage: new InMemoryStore() })
    await runExperiments(mastra, { dir, useCases: [useCase] })

    const runs = loadRuns(dir)
    const items = new Map(runs.map((r) => [r.variant, r.items[0]]))
    projects.push(...[...items.values()].flatMap((i) => i.output?.projectId ?? []))
    expect([...items.keys()]).toEqual(VARIANTS.map((v) => v.id))
    expect([...items].map(([id, i]) => `${id} ${i.error ?? i.output?.error ?? 'ok'}`)).toEqual(VARIANTS.map((v) => `${v.id} ok`))

    const score = (item: ItemRecord, id: string) => item.scores[id]?.score
    for (const [id, item] of items) {
      expect(item.output!.completed, id).toBe(true)
      expect(item.output!.usage.calls, id).toBeGreaterThan(0)
      expect(Object.values(item.scores).map((s) => s.error).filter(Boolean), id).toEqual([])
      expect(score(item, 'unsupported-statement-rate'), id).toBeCloseTo(2 / 3)
      expect(score(item, 'source-validity'), id).toBeCloseTo(1 / 2)
      expect(score(item, 'differentiator-support'), id).toBe(1)
      expect(score(item, 'testable-requirement-rate'), id).toBeCloseTo(1 / 2)
      expect(score(item, 'traceability-coverage'), id).toBe(1)
      expect(score(item, 'intent-match'), id).toBeCloseTo(2 / useCase.mustHave.length)
      expect(score(item, 'open-implementer-questions'), id).toBe(1)
    }

    const of = (id: VariantId) => items.get(id)!.output!
    // The baselines ask nothing; B1 is one call, B2 plans, writes and is judged once.
    expect([of('B1').usage.calls, of('B2').usage.calls]).toEqual([1, 3])
    expect(of('B1').questions.asked).toBe(0)
    expect(of('B2').judging?.judges).toBe(1)
    // The scored text does not say who decided what.
    expect(of('FULL').markdown).toContain('## 13. Traceability matrix')
    expect(of('FULL').markdown).not.toContain('Decision history')

    const checkers = async (id: VariantId) => new Set((await db().evidenceCheck.findMany({ where: { version: { projectId: of(id).projectId } } })).map((c) => c.checkerModel))
    expect(await checkers('A1')).toEqual(new Set(['not-checked']))
    expect(await checkers('FULL')).not.toContain('not-checked')
    expect(of('A2').judging?.judges).toBe(1)
    expect(of('FULL').judging?.judges).toBe(5)
    expect(of('A3').questions.assumed).toBeLessThan(of('FULL').questions.assumed)
    expect(of('A3').questions.asked).toBeGreaterThan(of('FULL').questions.asked)
    expect(of('A4').usage.byStage.s10).toBeGreaterThan(of('FULL').usage.byStage.s10)

    // What is there is not run again.
    const before = readFileSync(join(dir, 'raw', 'FULL-r1.json'), 'utf8')
    await runExperiments(mastra, { dir, useCases: [useCase], variants: ['FULL'] })
    expect(readFileSync(join(dir, 'raw', 'FULL-r1.json'), 'utf8')).toBe(before)

    const report = writeReport(dir, runs)
    expect(report).toContain('| Intent match ↑ |')
    expect(report).toContain('quality-vs-cost.svg')
    expect(readFileSync(join(dir, 'human-check', 'ratings-template.csv'), 'utf8')).toContain(useCase.id)
  }, 600_000)
})
