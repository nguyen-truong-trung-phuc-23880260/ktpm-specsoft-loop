import 'dotenv/config'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MODELS, modelLabel } from '@/config/models'
import { withSwitches } from '@/config/variant'
import { db } from '@/db/client'
import { JUDGES } from '@/domain/judges'
import { createMastra } from '@/mastra/create'
import { loadRuns, runExperiments, variantsOf } from '../experiments'
import { evaluateJudge, verifierJudge } from '../quote-support'
import { writeReport } from '../report'
import { agentReviewer, evaluateJudges } from '../seeded-defects'
import { loadUseCases } from '../use-cases'

/**
 * `npm run eval`: every variant over the use cases, the support check and the judges on their own
 * datasets, then the report in `src/eval/report/<EVAL_RUN>/`. It calls real models and searches the
 * web, so it is not part of `npm test`. What is already in the folder is not run again.
 *
 * EVAL_RUN=name (default "main"), EVAL_VARIANTS=B1,FULL, EVAL_ITEMS=id,id, EVAL_LIMIT=n,
 * EVAL_REPEATS=2, EVAL_CONCURRENCY=n, EVAL_SKIP=verifier,judges
 */
const list = (value: string | undefined) => value?.split(',').map((s) => s.trim()).filter(Boolean)

const line = (text: string) => process.stdout.write(`${text}\n`)

it('the pipeline variants, the support check and the judges', async () => {
  process.env.WEB_CACHE_KEEP = '1'
  const dir = join('src', 'eval', 'report', process.env.EVAL_RUN || 'main')
  mkdirSync(dir, { recursive: true })
  const skip = new Set(list(process.env.EVAL_SKIP))
  const all = loadUseCases()
  const wanted = list(process.env.EVAL_ITEMS)
  const useCases = (wanted ? all.filter((u) => wanted.includes(u.id)) : all).slice(0, Number(process.env.EVAL_LIMIT) || all.length)
  if (!useCases.length) throw new Error('No use case matches EVAL_ITEMS.')
  await db().$queryRaw`SELECT 1` // fails at once when Postgres is not up

  const save = (file: string, value: unknown) => writeFileSync(join(dir, file), `${JSON.stringify(value, null, 2)}\n`)

  if (!skip.has('verifier') && !existsSync(join(dir, 'verifier.json'))) {
    line('The support check on the quote-support pairs')
    save('verifier.json', { model: modelLabel('verifier'), ...(await evaluateJudge(verifierJudge)) })
  }

  const judges = async (file: string) => {
    if (existsSync(join(dir, file))) return
    const models = Object.fromEntries(JUDGES.map((j) => [j, modelLabel(`judge:${j}`)]))
    save(file, { models, ...(await evaluateJudges(agentReviewer, { onProgress: line })) })
  }
  if (!skip.has('judges')) {
    await judges('judges.json')
    // A5 differs only when the judges are not on one model already.
    if (new Set(JUDGES.map((j) => modelLabel(`judge:${j}`))).size > 1) await withSwitches({ judgeModel: MODELS.generator }, () => judges('judges-one-model.json'))
  }

  const variants = variantsOf(list(process.env.EVAL_VARIANTS)).map((v) => v.id)
  await runExperiments(createMastra(), {
    dir,
    variants,
    useCases,
    repeats: Number(process.env.EVAL_REPEATS) || 1,
    concurrency: Number(process.env.EVAL_CONCURRENCY) || 1,
    onProgress: line,
  })

  const runs = loadRuns(dir)
  writeReport(dir, runs)
  line(`\nReport: ${join(dir, 'report.md')}`)
  expect(runs.length).toBeGreaterThan(0)
})
