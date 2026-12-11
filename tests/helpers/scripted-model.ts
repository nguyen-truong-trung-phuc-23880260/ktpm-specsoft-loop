/**
 * Deterministic stand-in for an LLM (planning/08-milestones.md, testing strategy).
 * `respond` receives the prompt as JSON; its return value is sent back as JSON text,
 * which is also how structured output arrives.
 */
export function scriptedModel(respond: (promptJson: string) => unknown) {
  const usage = { inputTokens: 10, outputTokens: 10, totalTokens: 20 }
  const reply = (prompt: unknown) => JSON.stringify(respond(JSON.stringify(prompt)))

  return {
    specificationVersion: 'v2' as const,
    provider: 'scripted',
    modelId: 'scripted',
    supportedUrls: {},
    async doGenerate(o: { prompt: unknown }) {
      return {
        content: [{ type: 'text' as const, text: reply(o.prompt) }],
        finishReason: 'stop' as const,
        usage,
        warnings: [],
      }
    },
    async doStream(o: { prompt: unknown }) {
      const parts = [
        { type: 'stream-start' as const, warnings: [] },
        { type: 'text-start' as const, id: 't' },
        { type: 'text-delta' as const, id: 't', delta: reply(o.prompt) },
        { type: 'text-end' as const, id: 't' },
        { type: 'finish' as const, finishReason: 'stop' as const, usage },
      ]
      return {
        stream: new ReadableStream<(typeof parts)[number]>({
          start(c) {
            parts.forEach((p) => c.enqueue(p))
            c.close()
          },
        }),
      }
    },
  }
}
