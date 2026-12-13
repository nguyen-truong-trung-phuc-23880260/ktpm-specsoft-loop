import { InMemoryStore } from '@mastra/core/storage'
import { afterEach, describe, expect, it } from 'vitest'
import { MODELS, resetModels, setModel } from '@/config/models'
import type { NewJudgeRound } from '@/db/repo/judges'
import { JUDGES } from '@/domain/judges'
import type { ProseEdit } from '@/domain/prose'
import { renderSpec, type SpecData } from '@/domain/render-spec'
import type { Card, CardType, JudgeId } from '@/domain/schemas'
import { createMastra } from '@/mastra/create'
import { resetSpecStore, setSpecStore } from '@/mastra/workflows/shared/spec-store'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { promptText } from './helpers/scripted-agents'
import { memoryStageData } from './helpers/memory-stage-data'
import { finding, JUDGE_HEADINGS, scores, scriptedS89, type S89Script } from './helpers/scripted-s89'
import { scriptedModel } from './helpers/scripted-model'

const card = (id: string, key: string, type: CardType, title: string, body: string, data?: unknown): Card => ({
  id, key, type, title, body, data, status: 'PROPOSED', stale: false, sourceIds: [],
})

const CARDS = [
  card('f1', 'F-1', 'feature', 'Reminder', 'The patient does get a message before the visit starts.', { priority: 'must' }),
  card('r1', 'FR-1', 'requirement', 'Send reminder', 'As a patient, I want a reminder.', {
    story: { role: 'patient', want: 'a reminder', benefit: 'I come' },
    priority: 'must',
    acceptanceCriteria: [{ given: 'a visit', when: 'it is 24 hours away', then: '1 message is sent' }],
    edgeCases: [],
  }),
  card('t1', 'TASK-1', 'task', 'Build it', 'Code.', { hours: { low: 1, likely: 2, high: 3 }, doneWhen: 'Tests pass.' }),
]

function setup(script: S89Script = {}, cards = CARDS) {
  const store = memoryStageData({ ideaText: 'An app that reminds patients.' })
  store.state.cards = cards
  store.state.links = [
    { from: 'r1', to: 'f1', relation: 'refines' },
    { from: 'r1', to: 't1', relation: 'delivered_by' },
  ]
  setStageData(store.data)

  const saved = { prose: [] as ProseEdit[], rounds: [] as NewJudgeRound[], snapshots: [] as SpecData[] }
  const data = (): SpecData => ({ cards: store.state.cards, links: store.state.links.map((l, i) => ({ id: `l${i}`, fromCardId: l.from, toCardId: l.to, relation: l.relation })), prose: saved.prose })
  setSpecStore({
    load: async () => saved.snapshots.at(-1)!,
    saveProse: async (_v, edits) => {
      saved.prose = edits
    },
    createSnapshot: async () => {
      saved.snapshots.push(data())
      return { id: `s${saved.snapshots.length}`, number: saved.snapshots.length + 1 }
    },
    latestSnapshot: async () => (saved.snapshots.length ? { id: `s${saved.snapshots.length}`, number: saved.snapshots.length + 1 } : null),
    saveJudgeRound: async (_v, round) => saved.rounds.push(round),
    // Only the revision loop uses these; its test runs against Postgres.
    latestRound: async () => null,
    applyRevision: async () => ({ updated: [], added: [], removed: [], stale: [], further: 0 }),
    clearStale: async () => [],
  })
  const agents = scriptedS89(script)
  setModel('generator', scriptedModel(agents.respond))
  for (const judge of JUDGES) setModel(`judge:${judge}`, scriptedModel(agents.respond))
  const mastra = createMastra({ storage: new InMemoryStore() })
  const run = async (key: 's8Assemble' | 's9Judges') => (await mastra.getWorkflow(key).createRun()).start({ inputData: { projectId: 'p1', mode: 'auto' } })
  return { store, saved, agents, run }
}

afterEach(() => {
  resetSpecStore()
  resetStageData()
  resetModels()
})

describe('S8 Assemble (scripted model, no database)', () => {
  it('keeps the wording that passes the guard beside the version, changes no card, and takes a snapshot', async () => {
    const better = 'Before the visit starts, the patient does get a message.'
    const s = setup({ edit: (texts) => texts.map((t) => ({ id: t.id, text: better })) })
    const result = await s.run('s8Assemble')
    expect(result.status === 'success' && result.result).toMatchObject({ number: 2, edited: 1, rejected: 0, notes: [] })
    expect(s.store.state.cards[0].body).toBe('The patient does get a message before the visit starts.')
    expect(renderSpec('Demo', s.saved.snapshots[0])).toContain(better)
  })

  it('refuses an edit that changes a fact', async () => {
    const s = setup({ edit: (texts) => texts.map((t) => ({ id: t.id, text: 'The patient does get 2 messages before the visit starts.' })) })
    const result = await s.run('s8Assemble')
    expect(result.status === 'success' && result.result).toMatchObject({ edited: 0, rejected: 1 })
    expect(s.saved.prose).toEqual([])
  })

  it('needs a plan', async () => {
    const s = setup({}, CARDS.filter((c) => c.type !== 'task'))
    expect((await s.run('s8Assemble')).status).toBe('failed')
    expect(s.saved.snapshots).toEqual([])
  })
})

describe('S9 Independent judges (scripted model, no database)', () => {
  /** A model that answers only once all five judges have asked, so a judge run one after another never answers. */
  function meetingModels(answer: (judge: JudgeId) => unknown) {
    const prompts = {} as Record<JudgeId, string>
    let waiting = 0
    let open!: () => void
    const everyone = new Promise<void>((resolve) => (open = resolve))
    for (const judge of JUDGES) {
      const model = scriptedModel(() => answer(judge))
      setModel(`judge:${judge}`, {
        ...model,
        async doStream(options: { prompt: unknown }) {
          const { system, user } = promptText(JSON.stringify(options.prompt))
          expect(system).toContain(JUDGE_HEADINGS[judge])
          prompts[judge] = user
          if (++waiting === JUDGES.length) open()
          await everyone
          return model.doStream(options)
        },
      })
    }
    return prompts
  }

  it('runs the judges in parallel, and no judge sees what another one says', async () => {
    const s = setup()
    await s.run('s8Assemble')
    const prompts = meetingModels((judge) => ({ findings: [finding(`Verdict of the ${judge} judge only`, ['FR-1'])], scores: scores(judge, 7) }))
    const result = await s.run('s9Judges')
    expect(result.status === 'success' && result.result).toMatchObject({ round: 1, version: 2, reports: 5, failed: [], findings: 5 })
    expect(Object.keys(prompts).sort()).toEqual([...JUDGES].sort())
    for (const prompt of Object.values(prompts)) {
      expect(prompt).not.toContain('Verdict of the')
      expect(prompt).toContain('## 13. Traceability matrix')
      expect(prompt).not.toContain('(PROPOSED)')
    }
    expect(prompts.design).toContain('Results of the design and plan checks in code')
    expect(prompts.design).not.toContain('Evidence checks')
    expect(prompts.evidence).toContain('All evidence checks')
    expect(prompts.readiness).toContain('Latest estimate')
    // Stored with card ids, not the keys the judges saw.
    expect(s.saved.rounds[0].reports.map((r) => r.findings[0].targetCardIds)).toEqual(Array(5).fill(['r1']))
    expect(s.saved.rounds[0].aggregate.consensus[0].judges).toHaveLength(5)
  }, 20_000)

  it('gives the judges models of several families', () => {
    const models = Object.values(MODELS.judges)
    expect(new Set(models).size).toBe(JUDGES.length)
    expect(new Set(models.map((m) => m.split('/')[0])).size).toBeGreaterThanOrEqual(3)
  })

  it('reports a judge that fails and keeps the others', async () => {
    const s = setup({
      judge: (judge) => {
        if (judge === 'design') throw new Error('No API key for this model')
        return { findings: [], scores: scores(judge, 8) }
      },
    })
    await s.run('s8Assemble')
    const result = await s.run('s9Judges')
    expect(result.status === 'success' && result.result).toMatchObject({ reports: 4, failed: ['design'] })
    expect(s.saved.rounds[0].reports.find((r) => r.judge === 'design')!.error).toContain('No API key')
  })

  it('fails when no judge can review, and needs a saved specification', async () => {
    const s = setup({ judge: () => { throw new Error('provider down') } })
    expect((await s.run('s9Judges')).status).toBe('failed')
    await s.run('s8Assemble')
    expect((await s.run('s9Judges')).status).toBe('failed')
    expect(s.saved.rounds).toEqual([])
  })
})
