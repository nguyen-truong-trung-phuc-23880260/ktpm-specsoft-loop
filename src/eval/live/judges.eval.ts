import 'dotenv/config'
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { modelLabel } from '@/config/models'
import { JUDGES } from '@/domain/judges'
import { agentReviewer, evaluateJudges, loadSeededDataset } from '../seeded-defects'

/**
 * Runs the seeded-defect set through the configured judge models (`npm run eval:judges`).
 * It calls real models, so it is not part of `npm test`.
 * EVAL_ITEMS=id,id or EVAL_LIMIT=n runs a part; EVAL_ASK=expected asks only the judges of each defect's area.
 */
it('seeded-defect specs through the judges', async () => {
  const all = loadSeededDataset().items
  const wanted = process.env.EVAL_ITEMS?.split(',').map((s) => s.trim())
  const items = (wanted ? all.filter((i) => wanted.includes(i.id)) : all).slice(0, Number(process.env.EVAL_LIMIT) || all.length)
  const models = Object.fromEntries(JUDGES.map((j) => [j, modelLabel(`judge:${j}`)]))

  const report = await evaluateJudges(agentReviewer, {
    items,
    ask: process.env.EVAL_ASK === 'expected' ? 'expected' : 'all',
    onProgress: (line) => process.stdout.write(`${line}\n`),
  })

  mkdirSync('src/eval/report', { recursive: true })
  const file = `src/eval/report/seeded-defects-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`
  writeFileSync(file, `${JSON.stringify({ models, ...report }, null, 2)}\n`)
  process.stdout.write(`\nDefects found by a judge of their area: ${(report.recall * 100).toFixed(0)}%\n`)
  process.stdout.write(`${JSON.stringify(report.judges, null, 2)}\nReport: ${file}\n`)
  expect(report.items).toHaveLength(items.length)
})
