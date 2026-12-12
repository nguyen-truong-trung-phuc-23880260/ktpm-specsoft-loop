import type { Agent } from '@mastra/core/agent'
import type { z } from 'zod'
import { modelLabel, type ModelRole } from '@/config/models'
import { promptVersion } from '../../prompts/load'
import { stageData } from './stage-data'

/**
 * Calls an agent for structured output and records the tokens it used (usage_events), so the
 * per-project budget guard and the evaluation cost metrics have data.
 */
export async function callAgent<S extends z.ZodType>(
  agent: Agent,
  call: { role: ModelRole; prompt: string; schema: S; projectId: string; stage: string },
): Promise<z.infer<S>> {
  const started = Date.now()
  const res = await agent.generate(call.prompt, { structuredOutput: { schema: call.schema } })
  await stageData()
    .recordUsage({
      projectId: call.projectId,
      stage: call.stage,
      model: modelLabel(call.role),
      inputTokens: res.usage?.inputTokens ?? 0,
      outputTokens: res.usage?.outputTokens ?? 0,
      latencyMs: Date.now() - started,
    })
    .catch((e) => console.error('Could not record usage:', e)) // accounting must not fail a stage
  if (res.object == null) throw new Error(`${agent.name} returned no structured output`)
  return res.object as z.infer<S>
}

/** Where an artifact came from, stored on cards (`generated_by`). */
export function provenance(role: ModelRole, prompt: string) {
  return { model: modelLabel(role), promptVersion: promptVersion(prompt) }
}
