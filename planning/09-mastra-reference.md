# 09. Mastra reference for this project (verified against @mastra/core 1.89.0)

The snippets here were type-checked against the installed package, and the starred (★) ones
were also executed with a scripted model. For anything not covered, read the docs bundled
with the package: `node_modules/@mastra/core/dist/docs/references/` (they match your version).
Useful files there: `docs-workflows-*.md`, `reference-workflows-*.md`,
`docs-agents-structured-output.md`, `docs-evals-*.md`, `integrations-frameworks-next-js.md`,
`docs-storage.md`.

## Packages

```
@mastra/core  @mastra/pg  mastra (CLI, dev)  zod
optional: @mastra/ai-sdk (AI SDK UI streams), @mastra/client-js, @mastra/mcp, @mastra/observability, @mastra/evals
```

## Mastra instance

```ts
import { Mastra } from '@mastra/core'
import { PostgresStore } from '@mastra/pg'

export const mastra = new Mastra({
  agents: { rephraser, decomposer, simulatedUser, assistant /* ... */ },
  workflows: { s1Rephrase, s2Decompose, s3Research /* ..., fullPipeline, baselineSingleShot, baselineResearch */ },
  scorers: { testableRequirementRate /* ... */ },
  storage: new PostgresStore({ id: 'mastra-storage', connectionString: databaseUrl(), schemaName: 'mastra' }),
})
```

The real instance is built by `createMastra()` in `src/mastra/create.ts`, a factory, so tests can
pass an in-memory store. `schemaName: 'mastra'` keeps Mastra's tables away from Prisma's.

Storage is **required** for suspend/resume, time travel, datasets and experiments.

## Agents with structured output ★

```ts
import { Agent } from '@mastra/core/agent'

const rephraser = new Agent({ id: 'rephraser', name: 'Rephraser', instructions: PROMPTS.rephraser, model: MODELS.generator })
const res = await rephraser.generate(prompt, { structuredOutput: { schema: Rephrasing } })
res.object // typed, validated
```

## Tools

```ts
import { createTool } from '@mastra/core/tools'

export const searchWeb = createTool({
  id: 'search_web',
  description: '...',
  inputSchema: z.object({ query: z.string(), limit: z.number().int().max(20).default(8) }),
  outputSchema: z.object({ hits: z.array(PageHit) }),
  execute: async ({ query, limit }, ctx) => web().search(query, { limit, signal: ctx?.abortSignal }),
})
```

`execute` receives the validated input first, context second. Always use `createTool()`
(plain objects silently fail). Tools can also be called directly from workflow steps; you
don't need an agent to use them.

## Streaming chat with tools ★

Run against 1.89.0 with a scripted model (2026-12-12): message history, a per-call system text, a
tool that reads the project id from `requestContext`, and the stream chunks.

```ts
import { RequestContext } from '@mastra/core/request-context'

const proposeChange = createTool({
  id: 'propose_change',
  description: '...',
  inputSchema: z.object({ summary: z.string(), reason: z.string(), patch: SpecPatch }),
  outputSchema: z.object({ proposalId: z.string() }),
  execute: async (input, ctx) => {
    const projectId = ctx.requestContext?.get('projectId') as string   // set by our route, not by the model
    /* check the patch, save a change_proposals row */
  },
})

const assistant = new Agent({
  id: 'assistant', name: 'ASSISTANT', instructions: loadPrompt('assistant'),
  model: () => getModel('assistant'), tools: { proposeChange /* , readCards, ... */ },
})

const requestContext = new RequestContext()
requestContext.set('projectId', projectId)
const out = await assistant.stream(
  [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: message }],
  { system: specContext, requestContext, maxSteps: 5, abortSignal: req.signal },
)
for await (const c of out.fullStream) {
  if (c.type === 'text-delta') send('text', c.payload.text)
  if (c.type === 'tool-result') onTool(c.payload.toolName, c.payload.result)
}
await out.totalUsage   // { inputTokens, outputTokens, ... } summed over all steps
```

- `system` is added **after** the agent's own instructions, as a second system message.
- `c.payload.toolName` is the key in `tools` (`proposeChange`), not the tool's `id`.
- `out.usage` and `out.totalUsage` are promises; read them after the stream has ended.
- No agent memory is involved: the history comes from our `chat_messages` table.

## Workflow building blocks

```ts
import { createStep, createWorkflow } from '@mastra/core/workflows'

const step = createStep({
  id: 'x',
  inputSchema, outputSchema,
  // optional: suspendSchema, resumeSchema, stateSchema
  execute: async ({ inputData, resumeData, suspend, getStepResult, getInitData, writer, mastra, runId, abortSignal, state, setState }) => { ... },
})

createWorkflow({ id, inputSchema, outputSchema })
  .then(stepA)                                   // sequence; output → next inputData
  .map(async ({ inputData, getStepResult, getInitData }) => ({ ... }))  // reshape data between steps
  .parallel([stepB, stepC])                      // next step gets { stepB: ..., stepC: ... }
  .foreach(stepD, { concurrency: 5 })            // previous output must be an array; result is an array, order preserved ★
  .branch([[condA, stepE], [condB, stepF]])      // ⚠ EVERY true condition runs; make conditions mutually exclusive
  .dountil(subWorkflowOrStep, async ({ inputData }) => inputData.done)   // loop ★
  .commit()
```

- A **workflow can be used as a step** (nested), e.g. the body of a `dountil` loop ★.
- `getStepResult(stepRef)` reads an earlier step's output; `getInitData<T>()` reads the
  workflow input ★.
- **Workflow state:** `stateSchema` on the workflow and on the steps that use it; read
  `state`, update with `await setState({...})`; persists across suspend/resume. Pass the
  starting value with `run.start({ inputData, initialState: { ... } })` (also `startAsync`).
- Progress events: `await writer?.custom({ type: 'data-progress', data: { ... } })` ★ (type-checked).

## Suspend / resume ★

```ts
// inside execute
if (!resumeData) return await suspend(payload)   // payload must match suspendSchema
// resumeData is typed by resumeSchema
```

Starting and resuming across requests:

```ts
const workflow = mastra.getWorkflow('s1Rephrase')       // the key in `workflows`, not the id
const run = await workflow.createRun({ resourceId: userId })      // optional runId
const result = await run.start({ inputData })                    // or run.startAsync(...) / run.stream(...)
result.status  // 'success' | 'suspended' | 'failed' | 'canceled' | 'tripwire' | ...

// later, any process:
import { createWorkflowStateReader } from '@mastra/core/workflows'
const state = await workflow.getWorkflowRunById(runId)
const reader = createWorkflowStateReader(state!)
const s = reader.getSuspendedStep()        // s.path e.g. ['rephrase-round','confirm-rephrase']; s.suspendPayload
const { __workflow_meta, ...payload } = s!.suspendPayload   // strip Mastra's internal key before sending to the UI
const resumed = await (await workflow.createRun({ runId })).resume({ step: s!.path, resumeData: answer })
```

- Suspended inside a nested workflow inside `dountil`: resume with `step: s.path` works,
  repeatedly ★.
- `.foreach` suspensions: use `reader.getResumeLabel(label)` / `getSuspendedSteps()`, and pass
  `forEachIndex` to `resume`.
- `bail()` ends a run early as success; `sleep`/`sleepUntil` set status `waiting`.

## Time travel

```ts
const run = await workflow.createRun()
await run.timeTravel({ step: 'stepId', inputData: { ... } })   // nested: 'nested.step' or ['nested','step']
```

Re-executes from a step using stored snapshot data or provided input. Fails if the workflow
definition changed since the run. In this project we mostly re-run whole **stage** workflows
from DB state, so time travel is a convenience, mainly for debugging in Studio.

## Streaming

```ts
const out = run.stream({ inputData })
for await (const event of out) { /* forward to SSE */ }
await out.result
```

`closeOnSuspend` (default true) ends the stream when the run suspends.

## Scorers, datasets, experiments ★ (type-checked)

```ts
import { createScorer } from '@mastra/core/evals'
const scorer = createScorer({ id, description /*, judge: { model, instructions } for LLM steps */ })
  .preprocess(({ run }) => ...)          // run.input, run.output
  .analyze(...)                          // optional; function or prompt object { description, outputSchema, createPrompt }
  .generateScore(({ results }) => number)
  .generateReason(...)                   // optional

const ds = await mastra.datasets.create({ name })
await ds.addItems({ items: [{ input, groundTruth }] })
const summary = await ds.startExperiment({ name, targetType: 'workflow', targetId: 'fullPipeline', scorers: ['scorer-id'] })
```

Experiments **cannot answer suspended steps or tool approvals**; use `auto`/`simulated`
decision modes for experiment targets. Compare experiments in Studio → Experiments → Compare.

## Next.js integration

- `next.config.ts`: `serverExternalPackages: ['@mastra/*']`.
- Import `mastra` in route handlers / server code; never in client components.
- Studio: `npx mastra dev` (port 4111) against the same Postgres.
- If you ever use LibSQL file storage, use an absolute file path: `next dev` and `mastra dev`
  have different working directories.

## Pitfalls seen in practice

1. `.branch()` runs **all** true conditions (not first match).
2. `.foreach()` requires the previous step's output to be an array.
3. Without storage: "snapshot not found" on resume/approval; time travel and datasets fail.
4. Agent tools must be `createTool()` objects.
5. Agents with observational memory need a thread on every call; this project doesn't use agent
   memory, not even for chat: pass context explicitly.
6. `suspendPayload` read from storage contains an internal `__workflow_meta` key; strip it.
7. The Mastra CLI tries to send anonymous telemetry; set `MASTRA_TELEMETRY_DISABLED=1` in
   offline/CI environments.
8. Node ≥ 22.13 is required.
9. Mastra moves fast: check `node_modules/@mastra/core/dist/docs/references/` when an API
   doesn't match these notes, and pin versions in `package.json`.
