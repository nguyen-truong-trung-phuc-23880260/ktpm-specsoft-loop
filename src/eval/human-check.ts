import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunRecord } from './experiments'
import type { VariantId } from './variants'

/**
 * The blind rating by people (planning/06-evaluation.md, "Human check"): pairs of final specs of
 * the same idea, FULL and B2, under letters that say nothing, and a sheet to fill in.
 */

export const RATED: readonly VariantId[] = ['FULL', 'B2']
export const CRITERIA = ['clarity', 'completeness', 'buildable'] as const
const ITEMS = 10
const HEADER = `rater,item,spec,${CRITERIA.join(',')}`

type Key = Record<string, Record<'X' | 'Y', VariantId>>

/** Which spec gets letter X: fixed by the item, so that the same run gives the same packet. */
const swapped = (useCaseId: string) => createHash('sha256').update(useCaseId).digest()[0] % 2 === 1

/** Writes the packet once the first run has both variants. A packet that is there stays. */
export function writeHumanCheck(dir: string, runs: RunRecord[]): boolean {
  const folder = join(dir, 'human-check')
  if (existsSync(join(folder, 'key.json'))) return false
  const specs = (variant: VariantId) => new Map(runs.find((r) => r.variant === variant && r.repeat === 1)?.items.flatMap((i) => (i.output?.completed ? [[i.useCaseId, i.output.markdown] as const] : [])))
  const [first, second] = RATED.map(specs)
  const ids = [...first.keys()].filter((id) => second.has(id)).slice(0, ITEMS)
  if (!ids.length) return false

  mkdirSync(folder, { recursive: true })
  const key: Key = {}
  const rows = [HEADER]
  for (const id of ids) {
    const [x, y] = swapped(id) ? [RATED[1], RATED[0]] : [RATED[0], RATED[1]]
    key[id] = { X: x, Y: y }
    for (const [letter, variant] of [['X', x], ['Y', y]] as const) {
      writeFileSync(join(folder, `${id}-${letter}.md`), `${specs(variant).get(id)}\n`)
      rows.push(`,${id},${letter},,,`)
    }
  }
  writeFileSync(join(folder, 'key.json'), `${JSON.stringify(key, null, 2)}\n`)
  writeFileSync(join(folder, 'ratings-template.csv'), `${rows.join('\n')}\n`)
  writeFileSync(
    join(folder, 'README.md'),
    `# Rating the specifications

For each idea there are two specifications, X and Y. Give each a mark from 1 (poor) to 5 (good) for
**clarity**, **completeness** and **buildable** ("could I build from this?"). Read both of an idea
before rating. Don't open \`key.json\`.

Copy \`ratings-template.csv\` to \`ratings-<your name>.csv\`, fill in your name and the marks, and
run \`npm run eval:report\`.
`,
  )
  return true
}

export type Rating = { rater: string; item: string; variant: VariantId; marks: Record<(typeof CRITERIA)[number], number> }

/** The filled-in sheets, with the letters turned back into variants. Rows without all marks are skipped. */
export function readRatings(dir: string): Rating[] {
  const folder = join(dir, 'human-check')
  if (!existsSync(join(folder, 'key.json'))) return []
  const key = JSON.parse(readFileSync(join(folder, 'key.json'), 'utf8')) as Key
  return readdirSync(folder)
    .filter((f) => /^ratings.*\.csv$/.test(f) && f !== 'ratings-template.csv')
    .flatMap((f) => readFileSync(join(folder, f), 'utf8').split(/\r?\n/).slice(1))
    .flatMap((line) => {
      const [rater, item, letter, ...marks] = line.split(/[,;]/).map((c) => c.trim())
      const variant = key[item]?.[letter?.toUpperCase() as 'X' | 'Y']
      const values = CRITERIA.map((_, i) => Number(marks[i]))
      if (!variant || values.some((v) => !(v >= 1 && v <= 5))) return []
      return [{ rater: rater || 'unnamed', item, variant, marks: Object.fromEntries(CRITERIA.map((c, i) => [c, values[i]])) as Rating['marks'] }]
    })
}
