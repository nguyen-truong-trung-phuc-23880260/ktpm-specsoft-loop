import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { JUDGE_NAMES } from '@/domain/judges'
import type { JudgeId } from '@/domain/schemas'
import { loadPrompt } from '../prompts/load'

/** S9: one agent per judge, each with its own prompt and model, and no memory or tools. */
const judge = (id: JudgeId) =>
  new Agent({
    id: `judge-${id}`,
    name: `${JUDGE_NAMES[id]} judge`,
    instructions: loadPrompt(`judge-${id}`),
    model: () => getModel(`judge:${id}`),
  })

export const judges: Record<JudgeId, Agent> = {
  scope: judge('scope'),
  requirements: judge('requirements'),
  design: judge('design'),
  evidence: judge('evidence'),
  readiness: judge('readiness'),
}
