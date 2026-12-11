import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const PROMPTS_DIR = join('src', 'mastra', 'prompts')

// `next dev`, `mastra dev` and vitest run from different working directories
// (mastra dev runs from inside the project), so search upwards for the folder.
function findPromptsDir(): string {
  let dir = process.cwd()
  for (;;) {
    const candidate = join(/* turbopackIgnore: true */ dir, PROMPTS_DIR)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`Could not find ${PROMPTS_DIR} from ${process.cwd()}`)
    dir = parent
  }
}

/** Read `src/mastra/prompts/<name>.md`. */
export function loadPrompt(name: string): string {
  return readFileSync(join(/* turbopackIgnore: true */ findPromptsDir(), `${name}.md`), 'utf8').trim()
}
