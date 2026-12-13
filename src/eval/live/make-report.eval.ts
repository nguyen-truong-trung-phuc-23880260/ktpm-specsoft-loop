import 'dotenv/config'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadRuns } from '../experiments'
import { writeReport } from '../report'

/** `npm run eval:report`: the report again from the saved results, with no model call (after rating). */
it('writes the report of a run', () => {
  const dir = join('src', 'eval', 'report', process.env.EVAL_RUN || 'main')
  const runs = loadRuns(dir)
  expect(runs.length, `No results in ${dir}. Run \`npm run eval\` first.`).toBeGreaterThan(0)
  writeReport(dir, runs)
  process.stdout.write(`Report: ${join(dir, 'report.md')}\n`)
})
