/**
 * Running-cost prices used when no price was verified on a page (planning/05-agents-tools-judges.md,
 * "Plan estimator"). They are planning assumptions, shown to the user as "assumed price".
 */
export const ASSUMED_PRICES = {
  hosting: { unit: 'month of a small app server', unitPriceUsd: 10 },
  database: { unit: 'month of a small managed database', unitPriceUsd: 15 },
  file_storage: { unit: 'GB stored for a month', unitPriceUsd: 0.03 },
  email: { unit: 'email', unitPriceUsd: 0.001 },
  sms: { unit: 'text message', unitPriceUsd: 0.05 },
  push_notification: { unit: 'push notification', unitPriceUsd: 0 },
  llm_tokens: { unit: 'million model tokens', unitPriceUsd: 3 },
  domain: { unit: 'month of a domain name', unitPriceUsd: 1.5 },
  other_service: { unit: 'month of an outside service', unitPriceUsd: 10 },
} as const

export type CostKind = keyof typeof ASSUMED_PRICES
export const COST_KINDS = Object.keys(ASSUMED_PRICES) as [CostKind, ...CostKind[]]

/**
 * What a model costs, in dollars per million tokens, for the cost column of the evaluation report.
 * Keys are model IDs as in `models.ts`. Copy the providers' current prices here before a run: with a
 * model missing, its cost is left out.
 */
export const MODEL_PRICES: Record<string, { inputPerM: number; outputPerM: number }> = {}
