import type { MastraModelConfig } from '@mastra/core/llm'
import { switches } from './variant'

/** Every model ID lives here so experiments can swap them (planning/05-agents-tools-judges.md). */
export const MODELS = {
  generator: 'anthropic/claude-sonnet-5-5', // rephrase, decompose, scope, requirements, design, plan, revisions
  fast: 'anthropic/claude-haiku-5-5', // screening, extraction, simulated user, cheap checks
  verifier: 'anthropic/claude-sonnet-5-5', // does this quote support this statement?
  assistant: 'anthropic/claude-sonnet-5-5', // chat
  evaluator: 'openai/gpt-6.2-sol', // scores finished specs in evaluation: not the generator's family
  judges: {
    scope: 'openai/gpt-6.2-sol',
    requirements: 'google/gemini-3.8-flash',
    design: 'anthropic/claude-opus-5-5',
    evidence: 'openai/gpt-6-luna',
    readiness: 'deepseek/deepseek-flash',
  },
} as const

export type ModelRole = 'generator' | 'fast' | 'verifier' | 'assistant' | 'evaluator' | `judge:${keyof typeof MODELS.judges}`

/**
 * Local OpenAI-compatible servers, keyed by the model ID prefix: `strata/<model>` or
 * `ollama/<model>`. Each has its own URL, so switching between them changes only the model ID.
 */
const LOCAL_PROVIDERS = {
  ollama: { urlVar: 'OLLAMA_BASE_URL', defaultUrl: 'http://localhost:11434/v1' },
  strata: { urlVar: 'STRATA_BASE_URL', defaultUrl: 'http://127.0.0.1:8080/v1' },
} as const

const overrides = new Map<ModelRole, MastraModelConfig>()

/** Test hook: make `role` resolve to `model` (e.g. a scripted model). */
export function setModel(role: ModelRole, model: MastraModelConfig): void {
  overrides.set(role, model)
}

export function resetModels(): void {
  overrides.clear()
}

function configured(role: ModelRole): `${string}/${string}` {
  if (role.startsWith('judge:')) {
    return MODELS.judges[role.slice('judge:'.length) as keyof typeof MODELS.judges]
  }
  return MODELS[role as Exclude<ModelRole, `judge:${string}`>]
}

/**
 * Resolve a role to a model. Agents pass this as a function
 * (`model: () => getModel('fast')`) so the choice is made per call, not at import.
 */
export function getModel(role: ModelRole): MastraModelConfig {
  const injected = overrides.get(role)
  if (injected) return injected

  const id = chosen(role) as `${string}/${string}`
  const prefix = id.split('/', 1)[0]
  const local = Object.entries(LOCAL_PROVIDERS).find(([name]) => name === prefix)?.[1]
  return local ? { id, url: process.env[local.urlVar] || local.defaultUrl } : id
}

/** The model's name for logs and `generated_by` records: the configured id, or "injected" in tests. */
export function modelLabel(role: ModelRole): string {
  if (overrides.has(role)) return 'injected'
  return chosen(role)
}

/** The model ID of a role: `MODEL_OVERRIDE`, else an evaluation switch, else the configured one. */
function chosen(role: ModelRole): string {
  const sameForJudges = role.startsWith('judge:') ? switches().judgeModel : undefined
  return process.env.MODEL_OVERRIDE || sameForJudges || configured(role)
}
