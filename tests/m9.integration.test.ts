import 'dotenv/config'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { GET as exportRoute } from '@/app/api/projects/[id]/export/route'
import { createProposal } from '@/chat/proposals'
import { resetModels, setModel } from '@/config/models'
import { db } from '@/db/client'
import { listCards, updateCard } from '@/db/repo/cards'
import { latestJudgeRound } from '@/db/repo/judges'
import { createProject, deleteProject, getProject, updateProject } from '@/db/repo/projects'
import { listStageRuns } from '@/db/repo/runs'
import { diffVersions, latestRevision, listVersions, loadSpecData } from '@/db/repo/versions'
import { JUDGES } from '@/domain/judges'
import { renderSections } from '@/domain/render-spec'
import type { AnyDecisionAnswer, BatchDecisionRequest, DecisionMode, DecisionRequest, JudgeId, Resources } from '@/domain/schemas'
import { loadUseCases } from '@/eval/use-cases'
import { resetWeb, setWeb } from '@/lib/web'
import { answerDecision, getPendingDecision, runAll, startStage } from '@/orchestrator/stages'
import { dbAvailable } from './helpers/db'
import { fakeWeb } from './helpers/memory-research'
import { scriptedAgents } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'
import { scriptedS10, type PatcherInput } from './helpers/scripted-s10'
import { scriptedS3, s3Web } from './helpers/scripted-s3'
import { scriptedS45 } from './helpers/scripted-s45'
import { scriptedS67 } from './helpers/scripted-s67'
import { finding, scores, scriptedS89 } from './helpers/scripted-s89'

const available = await dbAvailable()
const userId = `test-m9-${Date.now()}`
const EXAMPLE: Resources = { teamSize: 2, hoursPerWeekEach: 15, deadlineWeeks: 10, monthlyBudgetUsd: 50 }
const BEFORE_STEP_10 = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'] as const
const ctx = <T>(params: T) => ({ params: Promise.resolve(params) }) as never

/** The example of planning/01-requirements.md, step 10. */
const OFFLINE = 'The spec promises offline use, but every screen needs the server'

const OPTIONS = [
  { title: 'Narrow the requirement', explanation: 'Offline shows the list of today, read-only.', example: '', recommended: true },
  { title: 'Extend the design', explanation: 'Add storage on the device and synchronisation.', example: '', recommended: false },
  { title: 'Postpone it', explanation: 'Move offline use to a later version and list it as not included.', example: '', recommended: false },
]

/** What the patcher does for each way of deciding. */
function patchFor({ decision, shown }: PatcherInput) {
  const requirement = shown.find((c) => c.key === 'FR-1')!
  if (decision.startsWith('Narrow')) return { summary: 'Offline is read-only.', update: [{ card: 'FR-1', title: 'Read the list of today offline' }] }
  if (decision.startsWith('Extend')) {
    return {
      summary: 'A local store is added.',
      add: [{ ref: 'new1', type: 'component' as const, title: 'Local store', body: 'Keeps the list of today on the device.', data: { kind: 'client', responsibilities: ['store the list'] } }],
      link: [{ from: 'FR-1', relation: 'implemented_by' as const, to: 'new1' }],
    }
  }
  if (decision.startsWith('Postpone')) {
    return {
      summary: 'Offline use waits.',
      remove: [requirement.key],
      add: [{ ref: 'new1', type: 'out_of_scope' as const, title: 'Offline use', body: 'Left for a later version.' }],
    }
  }
  return { summary: 'The direction is noted.', update: [{ card: 'FR-1', body: `${requirement.body} ${decision}` }] }
}

/** A project that has been through steps 1 to 9, with models that are all scripted. */
async function judgedProject(title: string) {
  const script = { findings: true, judged: [] as JudgeId[] }
  const s89 = scriptedS89({
    judge: (judge) => {
      script.judged.push(judge)
      const flagged = script.findings && (judge === 'design' || judge === 'readiness')
      return { findings: flagged ? [finding(OFFLINE, ['FR-1'])] : [], scores: scores(judge, 7) }
    },
  })
  const s10 = scriptedS10({
    plan: (points) => ({ questions: points.map((p) => ({ id: p.id, question: 'The spec says the receptionist can work offline, but every screen needs the server. How do you want to handle this?', options: OPTIONS })) }),
    patch: patchFor,
  })
  const base = scriptedAgents()
  const s3 = scriptedS3()
  const s45 = scriptedS45()
  const s67 = scriptedS67({ hours: 6 })
  const respond = (prompt: string) => s10.respond(prompt) ?? s89.respond(prompt) ?? s45.respond(prompt) ?? s67.respond(prompt) ?? s3.respond(prompt) ?? base.respond(prompt)
  for (const role of ['generator', 'fast', 'verifier'] as const) setModel(role, scriptedModel(respond))
  for (const judge of JUDGES) setModel(`judge:${judge}`, scriptedModel(respond))
  setWeb(fakeWeb(s3Web()).port)

  const project = await createProject(userId, { title, ideaText: loadUseCases()[0].idea, resources: EXAMPLE })
  const outcomes = await runAll(project.id, 'auto', { stages: BEFORE_STEP_10 })
  expect(outcomes.map((o) => `${o.status} ${o.error ?? ''}`.trim())).toEqual(Array(9).fill('success'))
  script.findings = false
  script.judged = []
  return { id: project.id, working: project.currentVersionId!, script, s10 }
}

const card = async (versionId: string, key: string) => (await listCards(versionId)).find((c) => c.key === key)

async function startRevision(id: string, mode: DecisionMode = 'human') {
  const started = await startStage(id, 's10', mode)
  return { runId: started.runId, outcome: await started.done }
}

async function pendingOf<T>(id: string, runId: string) {
  return (await getPendingDecision(id, runId))!.request as T
}

async function reply(id: string, runId: string, answer: AnyDecisionAnswer) {
  const outcome = await (await answerDecision(id, runId, answer)).done
  expect(outcome.error).toBeUndefined()
  return outcome
}

const usageOfStep10 = (projectId: string) => db().usageEvent.count({ where: { projectId, stage: 's10' } })

describe.skipIf(!available)('M9: S10 revision loop against Postgres (scripted models, fake web)', () => {
  afterEach(() => {
    resetModels()
    resetWeb()
  })
  afterAll(async () => {
    for (const p of await db().project.findMany({ where: { userId } })) await deleteProject(p.id)
    await db().$disconnect()
  })

  const ways = [
    { name: 'A (narrow the requirement)', answer: { kind: 'select', optionId: 'A' } as const, judged: ['requirements', 'design', 'readiness'] },
    { name: 'B (extend the design)', answer: { kind: 'select', optionId: 'B' } as const, judged: ['requirements', 'design', 'readiness'] },
    { name: 'C (postpone it)', answer: { kind: 'select', optionId: 'C' } as const, judged: ['scope', 'requirements', 'design', 'readiness'] },
    { name: 'Other (own words)', answer: { kind: 'other', text: 'Print the list every morning.' } as const, judged: ['requirements', 'design', 'readiness'] },
  ]

  it.each(ways)('resolves the offline example by $name, shows exactly what changed, and judges only that again', async ({ name, answer, judged }) => {
    const p = await judgedProject(`M9 ${name}`)
    const first = (await latestJudgeRound(p.id))!
    const runsBefore = (await listStageRuns(p.id)).length
    const before = await listCards(p.working)
    const requirement = before.find((c) => c.key === 'FR-1')!

    const { runId, outcome } = await startRevision(p.id)
    expect(outcome.status).toBe('suspended')
    const batch = await pendingOf<BatchDecisionRequest>(p.id, runId)
    expect(batch.items).toHaveLength(1)
    expect(batch.items[0].options.map((o) => `${o.id} ${o.title}`)).toEqual(['A Narrow the requirement', 'B Extend the design', 'C Postpone it', 'D Leave it as it is'])
    expect(batch.items[0].context).toContain(OFFLINE)

    expect((await reply(p.id, runId, { answers: [{ decisionId: batch.items[0].decisionId, answer }] })).status).toBe('suspended')

    // Exactly the decided change is between the two frozen copies.
    const revision = (await latestRevision(p.id))!
    const { cards, links } = revision.diff
    const keys = (list: { key: string }[]) => list.map((c) => c.key)
    const changed = cards.changed.map((c) => c.after.key)
    if (answer.kind === 'other') {
      expect([changed, keys(cards.added), keys(cards.removed)]).toEqual([['FR-1'], [], []])
      expect(cards.changed[0].after.body).toContain('Print the list every morning.')
    } else if (answer.optionId === 'A') {
      expect([changed, keys(cards.added), keys(cards.removed), links.added.length, links.removed.length]).toEqual([['FR-1'], [], [], 0, 0])
      expect(cards.changed[0].changes.map((c) => c.field).sort()).toEqual(['status', 'title'])
    } else if (answer.optionId === 'B') {
      expect([changed, cards.added.map((c) => c.type), keys(cards.removed), links.added.length]).toEqual([[], ['component'], [], 1])
    } else {
      expect([cards.added.map((c) => c.type), keys(cards.removed)]).toEqual([['out_of_scope'], ['FR-1']])
      expect(links.removed.every((l) => l.fromCardId === requirement.id || l.toCardId === requirement.id)).toBe(true)
    }
    // What the user decided is theirs; nothing is left marked stale without an open issue.
    if (answer.kind !== 'other' && answer.optionId === 'A') expect((await card(p.working, 'FR-1'))!.status).toBe('CONFIRMED')

    // Only the judges whose area changed were asked again, and no earlier step ran again.
    expect([...p.script.judged].sort()).toEqual([...judged].sort())
    expect(await listStageRuns(p.id)).toHaveLength(runsBefore + 1)
    expect(await usageOfStep10(p.id)).toBe(1 + 1 + judged.length) // planner, patcher, judges
    const second = (await latestJudgeRound(p.id))!
    expect(second).toMatchObject({ round: 2, versionId: revision.after.id, outdated: false })
    expect(second.reports.map((r) => [r.judge, r.carriedFrom])).toEqual(JUDGES.map((j) => [j, judged.includes(j) ? null : first.round]))

    // Confirm the final version.
    const question = await pendingOf<DecisionRequest>(p.id, runId)
    expect(question.options.map((o) => o.title)).toEqual(['Confirm the final version', 'Another round', 'Stop for now'])
    const finished = await reply(p.id, runId, { kind: 'select', optionId: 'A' })
    expect(finished).toMatchObject({ status: 'success', output: { confirmed: true, rounds: 1, applied: 1 } })

    const project = await getProject(p.id)
    const final = (await listVersions(p.id)).find((v) => v.kind === 'final')!
    expect(project).toMatchObject({ status: 'confirmed', currentVersionId: final.id })
    expect(renderSections(await loadSpecData(final.id))[14].markdown).toContain('REVISION: proposed change')

    // Read-only from here on.
    await expect(updateCard(final.id, (await listCards(final.id))[0].id, { title: 'Changed' }, 'user')).rejects.toThrow(/read-only/)
    await expect(startStage(p.id, 's10', 'human')).rejects.toThrow(/final and read-only/)
    await expect(updateProject(p.id, { status: 'draft' })).rejects.toThrow(/final and read-only/)
    expect(await createProposal({ projectId: p.id, versionId: final.id, origin: 'chat', summary: 's', reason: 'r', patch: { ops: [{ op: 'remove_card', cardId: 'FR-2' }] } })).toHaveProperty('problems')

    const exported = async (format: string) => {
      const url = new URL(`http://x/export?format=${format}`)
      return exportRoute(Object.assign(new Request(url), { nextUrl: url }) as never, ctx({ id: p.id }))
    }
    const markdown = await exported('md')
    expect(markdown.headers.get('content-disposition')).toContain('-final.md')
    const text = await markdown.text()
    expect(text).toContain('## 15. Decision history')
    expect(text).not.toContain('Draft:')
    const json = await (await exported('json')).json()
    expect(json.version).toMatchObject({ kind: 'final' })
    expect(json.spec.cards.length).toBe((await listCards(final.id)).length)
  }, 60_000)

  it('asks nothing again that was left as it is, changes and judges nothing, and confirms', async () => {
    const p = await judgedProject('M9 leave it')
    const versions = (await listVersions(p.id)).length
    const { runId } = await startRevision(p.id)
    const batch = await pendingOf<BatchDecisionRequest>(p.id, runId)
    await reply(p.id, runId, { answers: [{ decisionId: batch.items[0].decisionId, answer: { kind: 'select', optionId: 'D' } }] })

    expect(await listVersions(p.id)).toHaveLength(versions)
    expect(p.script.judged).toEqual([])
    expect(await usageOfStep10(p.id)).toBe(1) // the planner only
    const question = await pendingOf<DecisionRequest>(p.id, runId)
    expect(question.context).toContain('Nothing was changed in this round.')
    expect(question.context).toContain('Major points still open: 0.')

    // Another round has nothing left to ask, and goes straight back to the confirmation.
    await reply(p.id, runId, { kind: 'select', optionId: 'B' })
    expect(p.s10.seen.planner).toHaveLength(1)
    // What the user writes instead of confirming is carried out in the next round.
    await reply(p.id, runId, { kind: 'other', text: 'Print the list every morning.' })
    expect(p.s10.seen.patcher.map((i) => i.decision)).toEqual(['Print the list every morning.'])
    expect((await card(p.working, 'FR-1'))!.body).toContain('Print the list every morning.')
  }, 60_000)

  it('an unattended run changes what is not confirmed, confirms nothing and makes no final version', async () => {
    const p = await judgedProject('M9 auto')
    const mine = (await card(p.working, 'FR-1'))!
    const { outcome } = await startRevision(p.id, 'auto')
    expect(outcome).toMatchObject({ status: 'success', output: { confirmed: false, rounds: 1, applied: 1, finalVersion: null } })
    expect(await card(p.working, 'FR-1')).toMatchObject({ title: 'Read the list of today offline', status: 'PROPOSED' })
    expect(mine.status).toBe('PROPOSED')
    expect((await getProject(p.id)).status).not.toBe('confirmed')
    expect((await listVersions(p.id)).some((v) => v.kind === 'final')).toBe(false)
  }, 60_000)

  it('never rewrites a confirmed card on its own', async () => {
    const p = await judgedProject('M9 confirmed card')
    const target = (await card(p.working, 'FR-1'))!
    await updateCard(p.working, target.id, { title: 'My own title' }, 'user')
    const { outcome } = await startRevision(p.id, 'auto')
    expect(outcome).toMatchObject({ status: 'success', output: { applied: 0 } })
    expect((outcome.output as { notes: string[] }).notes.join(' ')).toContain('FR-1')
    expect((await card(p.working, 'FR-1'))!.title).toBe('My own title')
    expect(await diffVersions(p.working, p.working)).toMatchObject({ isEmpty: true })
  }, 60_000)
})
