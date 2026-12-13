import { Agent } from '@mastra/core/agent'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { callAgent } from '@/mastra/workflows/shared/call-agent'
import { resetStageData, setStageData } from '@/mastra/workflows/shared/stage-data'
import { memoryStageData } from './helpers/memory-stage-data'
import { promptText } from './helpers/scripted-agents'
import { scriptedModel } from './helpers/scripted-model'

const schema = z.object({
  cards: z.array(
    z.object({
      title: z.string(),
      status: z.enum(['PROPOSED', 'MISSING']),
      confidence: z.number().max(1).optional(),
      recommended: z.boolean().default(false),
    }),
  ),
})

/** An agent that gives the listed replies in turn, and the prompts it was sent. */
function agentReplying(...replies: unknown[]) {
  const store = memoryStageData({ ideaText: 'idea' })
  setStageData(store.data)
  const prompts: string[] = []
  const model = scriptedModel((prompt) => {
    prompts.push(promptText(prompt).user)
    return replies[prompts.length - 1]
  })
  const agent = new Agent({ id: 'a', name: 'Decomposer', instructions: 'Make cards.', model: model as never })
  const call = () => callAgent(agent, { role: 'generator', prompt: 'Make two cards.', schema, projectId: 'p1', stage: 's2' })
  return { call, prompts, store }
}

const good = { title: 'Reminders', status: 'PROPOSED' }

describe('callAgent', () => {
  afterEach(() => resetStageData())

  it('takes a reply that matches the schema as it is', async () => {
    const { call, prompts } = agentReplying({ cards: [good] })
    await expect(call()).resolves.toEqual({ cards: [{ ...good, recommended: false }] })
    expect(prompts).toHaveLength(1)
  })

  it('asks only for the broken fields and keeps the rest of the reply', async () => {
    const { call, prompts, store } = agentReplying({ cards: [good, { title: 'Reports', confidence: 7 }] }, { f1: 'MISSING', f2: 0.5 })
    await expect(call()).resolves.toEqual({
      cards: [
        { ...good, recommended: false },
        { title: 'Reports', status: 'MISSING', confidence: 0.5, recommended: false },
      ],
    })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Make two cards.')
    expect(prompts[1]).toContain('"title":"Reports"')
    expect(prompts[1]).toContain('- f1 is cards[1].status')
    expect(prompts[1]).toContain('- f2 is cards[1].confidence')
    // Both calls count against the budget.
    expect(store.state.usage).toHaveLength(2)
  })

  it('asks again only for what a repair left broken, and drops an optional field the model leaves out', async () => {
    const { call, prompts } = agentReplying({ cards: [{ title: 'Reports', confidence: 7 }] }, {}, { f1: 'PROPOSED' })
    await expect(call()).resolves.toEqual({ cards: [{ title: 'Reports', status: 'PROPOSED', recommended: false }] })
    expect(prompts[2]).toContain('cards[0].status')
    expect(prompts[2]).not.toContain('cards[0].confidence')
  })

  it('gives up after two repairs and says which field is wrong', async () => {
    const { call, prompts } = agentReplying({ cards: [{ title: 'Reports' }] }, {}, {}, { f1: 'PROPOSED' })
    await expect(call()).rejects.toThrow(/Decomposer gave a reply that does not match.*cards\[0\]\.status/)
    expect(prompts).toHaveLength(3)
  })

  it('asks for the whole reply once more when it can not be repaired field by field', async () => {
    const { call, prompts } = agentReplying('I cannot do that.', { cards: [good] })
    await expect(call()).resolves.toMatchObject({ cards: [good] })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('did not match the required format')

    const still = agentReplying('No.', 'Still no.', { cards: [good] })
    await expect(still.call()).rejects.toThrow(/does not match the required format/)
    expect(still.prompts).toHaveLength(2)
  })

  it('asks once more when the server itself rejects the reply and sends only an error', async () => {
    setStageData(memoryStageData({ ideaText: 'idea' }).data)
    const scripted = scriptedModel(() => ({ cards: [good] }))
    let calls = 0
    const rejectFirst = async (o: { prompt: unknown }) => {
      if (calls++) return scripted.doStream(o)
      const error = Object.assign(new Error('model did not return valid JSON'), { code: 'structured_output_failed' })
      const parts = [{ type: 'stream-start', warnings: [] }, { type: 'error', error }]
      return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) }
    }
    const agent = new Agent({ id: 'a', name: 'Decomposer', instructions: 'x', model: { ...scripted, doStream: rejectFirst } as never })
    await expect(callAgent(agent, { role: 'generator', prompt: 'x', schema, projectId: 'p1', stage: 's2' })).resolves.toMatchObject({ cards: [good] })
    expect(calls).toBe(2)
  })

  it('takes a rejected reply as text the second time, and escapes the quotes left bare in it', async () => {
    setStageData(memoryStageData({ ideaText: 'idea' }).data)
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 }
    const prompts: string[] = []
    const doStream = async (o: { prompt: unknown }) => {
      prompts.push(JSON.stringify(o.prompt))
      const error = Object.assign(new Error('model did not return valid JSON'), { code: 'structured_output_failed' })
      const text = '{"cards": [{"title": "The "one tap" reply, then done", "status": "PROPOSED"}]}'
      const parts =
        prompts.length === 1
          ? [{ type: 'stream-start', warnings: [] }, { type: 'error', error }]
          : [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: text },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: 'stop', usage },
            ]
      return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) }
    }
    const agent = new Agent({ id: 'a', name: 'Decomposer', instructions: 'x', model: { ...scriptedModel(() => ({})), doStream } as never })
    const out = await callAgent(agent, { role: 'generator', prompt: 'x', schema, projectId: 'p1', stage: 's2' })
    expect(out.cards).toEqual([{ title: 'The "one tap" reply, then done', status: 'PROPOSED', recommended: false }])
    // The format is in the prompt only when the server is not asked to enforce it.
    expect(prompts[0]).not.toContain('recommended')
    expect(prompts[1]).toContain('recommended')
  })

  it('does not repeat a call that failed for another reason', async () => {
    setStageData(memoryStageData({ ideaText: 'idea' }).data)
    let calls = 0
    const down = async (): Promise<never> => {
      calls++
      throw new Error('Cannot connect to API')
    }
    const agent = new Agent({ id: 'a', name: 'Decomposer', instructions: 'x', model: { ...scriptedModel(() => ({})), doStream: down } as never })
    await expect(callAgent(agent, { role: 'generator', prompt: 'x', schema, projectId: 'p1', stage: 's2' })).rejects.toThrow('Cannot connect to API')
    expect(calls).toBe(1)
  })
})
