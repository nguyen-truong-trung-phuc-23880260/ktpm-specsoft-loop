import type { Agent } from '@mastra/core/agent'
import type { z } from 'zod'
import { modelLabel, type ModelRole } from '@/config/models'
import { applyRepairs, brokenFields, readJson, repairPrompt, repairSchema, where } from '@/domain/repair'
import { promptVersion } from '../../prompts/load'
import { stageData } from './stage-data'

/** How many times the broken fields of one reply are asked for again. */
const MAX_REPAIRS = 2

/** Without a `projectId` (an evaluation run) no usage is recorded. */
type Call<S extends z.ZodType> = { role: ModelRole; prompt: string; schema: S; projectId?: string; stage: string }

/**
 * Calls an agent for structured output and records the tokens it used (usage_events), so the
 * per-project budget guard and the evaluation cost metrics have data.
 *
 * The result always matches the schema. A local model server may not hold the model to it, so a
 * reply that does not match is repaired: its valid parts are kept and only the broken fields are
 * asked for. A reply that can't be repaired (not JSON, cut off, or withheld by a server that checks
 * it itself) is asked for once more in full. A server that withheld it is then given the format in
 * the prompt only, so that the text arrives and can be repaired.
 */
export async function callAgent<S extends z.ZodType>(agent: Agent, call: Call<S>): Promise<z.infer<S>> {
  let reply = await ask(agent, call)
  if (reply.ok) return reply.object

  let value = readJson(reply.text)
  if (value === undefined || brokenFields(call.schema, value) === null) {
    const prompt = `${call.prompt}\n\nYour last reply did not match the required format. Give every required field. Inside a text, use single quotes, never double quotes.\n${reply.problem}`
    reply = await ask(agent, { ...call, prompt }, reply.withheld)
    if (reply.ok) return reply.object
    value = readJson(reply.text)
  }

  for (let round = 0; round < MAX_REPAIRS; round++) {
    const fields = brokenFields(call.schema, value)
    if (!fields?.length) break
    const answer = await ask(agent, { ...call, prompt: repairPrompt(call.prompt, value, fields), schema: repairSchema(fields) })
    // A reply with only some of the fields right still repairs those.
    applyRepairs(value, fields, answer.ok ? answer.object : readJson(answer.text))
  }

  const repaired = call.schema.safeParse(value)
  if (repaired.success) return repaired.data
  const problems = repaired.error.issues.slice(0, 10).map((i) => `${where(i.path as (string | number)[]) || 'the reply'}: ${i.message}`)
  throw new Error(`${agent.name} gave a reply that does not match the required format. ${problems.join('; ')}`)
}

/**
 * A reply in free text (the two baselines write a whole spec that way), streamed like the others
 * and recorded the same way.
 */
export async function callText(agent: Agent, call: Omit<Call<z.ZodType>, 'schema'>): Promise<string> {
  const started = Date.now()
  const stream = await agent.stream(call.prompt)
  const res = await stream.getFullOutput()
  if (res.error) throw res.error
  await recordCall(call, await stream.usage, started).catch((e) => console.error('Could not record usage:', e))
  if (!res.text.trim()) throw new Error(`${agent.name} gave an empty reply.`)
  return res.text.trim()
}

async function recordCall(call: Omit<Call<z.ZodType>, 'schema' | 'prompt'>, usage: { inputTokens?: number; outputTokens?: number } | undefined, started: number) {
  if (!call.projectId) return
  await stageData().recordUsage({
    projectId: call.projectId,
    stage: call.stage,
    model: modelLabel(call.role),
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    latencyMs: Date.now() - started,
  })
}

type Reply<T> = { ok: true; object: T } | { ok: false; text: string; problem: string; withheld?: boolean }

/**
 * One model call. A reply that does not match the schema is returned as text; anything else that
 * goes wrong (no connection, no API key) is thrown.
 *
 * The reply is streamed: a slow local model can take longer than the HTTP client waits for a
 * reply sent in one piece.
 */
async function ask<S extends z.ZodType>(agent: Agent, call: Call<S>, unchecked = false): Promise<Reply<z.infer<S>>> {
  const started = Date.now()
  // `jsonPromptInjection` puts the format in the prompt instead of asking the server to enforce it.
  const stream = await agent.stream(call.prompt, { structuredOutput: { schema: call.schema, ...(unchecked && { jsonPromptInjection: true }) } })
  // A rejected reply used tokens too.
  const record = async () => recordCall(call, await stream.usage, started)
  try {
    const res = await stream.getFullOutput()
    if (res.error) throw res.error
    if (res.object == null) return { ok: false, text: await stream.text, problem: 'The reply held no object.' }
    return { ok: true, object: res.object as z.infer<S> }
  } catch (error) {
    const { id, code, message } = error as { id?: string; code?: string; message: string }
    // Strata checks the reply itself and sends only an error for one it rejects.
    if (code === 'structured_output_failed') return { ok: false, text: '', problem: message, withheld: true }
    if (id !== 'STRUCTURED_OUTPUT_SCHEMA_VALIDATION_FAILED') throw error
    return { ok: false, text: await stream.text, problem: message.slice(0, 1500) }
  } finally {
    await record().catch((e) => console.error('Could not record usage:', e)) // accounting must not fail a stage
  }
}

/** Where an artifact came from, stored on cards (`generated_by`). */
export function provenance(role: ModelRole, prompt: string) {
  return { model: modelLabel(role), promptVersion: promptVersion(prompt) }
}
