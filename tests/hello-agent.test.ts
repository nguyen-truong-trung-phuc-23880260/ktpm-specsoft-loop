import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { resetModels, setModel } from '@/config/models'
import { helloAgent } from '@/mastra/agents/hello'
import { scriptedModel } from './helpers/scripted-model'

const Greeting = z.object({ greeting: z.string() })

describe('hello agent with a scripted model', () => {
  afterEach(resetModels)

  it('returns structured output from generate()', async () => {
    let seenPrompt = ''
    setModel(
      'fast',
      scriptedModel((prompt) => {
        seenPrompt = prompt
        return { greeting: 'hello' }
      }),
    )

    const res = await helloAgent.generate('Say hello.', { structuredOutput: { schema: Greeting } })

    expect(res.object).toEqual({ greeting: 'hello' })
    // The instructions from prompts/hello.md and the user message both reach the model.
    expect(seenPrompt).toContain('SpecSoft Loop')
    expect(seenPrompt).toContain('Say hello.')
  })

  it('works through stream()', async () => {
    setModel('fast', scriptedModel(() => ({ greeting: 'hi' })))

    const out = await helloAgent.stream('Say hello.', { structuredOutput: { schema: Greeting } })

    expect(await out.object).toEqual({ greeting: 'hi' })
  })
})
