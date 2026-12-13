import { z } from 'zod'

/**
 * Repairing a model's reply that does not match its schema (the harness around every stage call):
 * what is valid is kept, and only the broken fields are asked for again. A local model server may
 * not hold the model to the schema, so this is where the rules are enforced.
 */

type Path = (string | number)[]

export type BrokenField = {
  /** The key the model answers under: f1, f2, … */
  key: string
  path: Path
  /** What this field alone must look like. */
  schema: z.ZodType
  problem: string
}

/** What may follow the quote that closes a string: punctuation, then the next key or value. */
const AFTER_STRING = /^\s*(?:$|[:}\]]|,\s*(?:["{[\d\-}\]]|true\b|false\b|null\b))/

/**
 * Escapes the quotes and line breaks that models leave bare inside a text, the usual reason a long
 * reply is not JSON. A guess, so it is only tried on a reply that does not parse as it is.
 */
function escapeStrayQuotes(json: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < json.length; i++) {
    const char = json[i]
    if (!inString) {
      inString = char === '"'
      out += char
    } else if (char === '\\') {
      out += char + (json[++i] ?? '')
    } else if (char === '"') {
      inString = !AFTER_STRING.test(json.slice(i + 1, i + 40))
      out += inString ? '\\"' : char
    } else {
      out += char === '\n' ? '\\n' : char === '\r' ? '\\r' : char === '\t' ? '\\t' : char
    }
  }
  return out
}

/** The JSON value in a reply, which may be wrapped in a code fence or in prose. */
export function readJson(text: string): unknown {
  const from = text.indexOf('{')
  const to = text.lastIndexOf('}')
  const object = from < 0 ? '' : text.slice(from, to + 1)
  for (const candidate of [text.trim(), object, escapeStrayQuotes(object)]) {
    try {
      return JSON.parse(candidate)
    } catch {
      // try the next one
    }
  }
  return undefined
}

function schemaAt(schema: z.ZodType, path: Path): z.ZodType | undefined {
  let at: unknown = schema
  for (const step of path) {
    while (at instanceof z.ZodOptional || at instanceof z.ZodNullable || at instanceof z.ZodDefault) at = at.unwrap()
    if (at instanceof z.ZodObject) at = (at.shape as Record<string, unknown>)[step]
    else if (at instanceof z.ZodArray) at = at.element
    else return undefined
  }
  return at as z.ZodType | undefined
}

export const where = (path: Path) => path.reduce<string>((out, step) => (typeof step === 'number' ? `${out}[${step}]` : out ? `${out}.${step}` : step), '')

/**
 * The fields to ask for again. None: the value matches. Null: it can't be repaired field by field
 * (not an object at all, or a shape whose parts have no schema of their own).
 */
export function brokenFields(schema: z.ZodType, value: unknown): BrokenField[] | null {
  const result = schema.safeParse(value)
  if (result.success) return []
  const fields = new Map<string, BrokenField>()
  for (const issue of result.error.issues) {
    const path = issue.path as Path
    const own = path.length ? schemaAt(schema, path) : undefined
    if (!own) return null
    const name = where(path)
    const seen = fields.get(name)
    if (seen) seen.problem += `; ${issue.message}`
    else fields.set(name, { key: `f${fields.size + 1}`, path, schema: own, problem: issue.message })
  }
  return [...fields.values()]
}

/** What the model is asked to reply with: one property per broken field. */
export function repairSchema(fields: BrokenField[]): z.ZodType {
  return z.object(Object.fromEntries(fields.map((f) => [f.key, f.schema])))
}

export function repairPrompt(prompt: string, value: unknown, fields: BrokenField[]): string {
  return [
    prompt,
    `Your reply was:\n${JSON.stringify(value)}`,
    `The fields below are missing or invalid in it. Give a value for each of them under its key, and nothing else. The rest of your reply is kept.\n${fields.map((f) => `- ${f.key} is ${where(f.path)}: ${f.problem}`).join('\n')}`,
  ].join('\n\n')
}

/** Writes each answer that is valid for its field into the value; the others stay broken. */
export function applyRepairs(value: unknown, fields: BrokenField[], answers: unknown): void {
  const given = (answers ?? {}) as Record<string, unknown>
  for (const field of fields) {
    const answer = field.schema.safeParse(given[field.key])
    if (!answer.success) continue
    const parent = field.path.slice(0, -1).reduce((at, step) => (at as Record<string | number, unknown>)[step], value) as Record<string | number, unknown>
    const last = field.path.at(-1)!
    if (answer.data === undefined) delete parent[last]
    else parent[last] = answer.data
  }
}
