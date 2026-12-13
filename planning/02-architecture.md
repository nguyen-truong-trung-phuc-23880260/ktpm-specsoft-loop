# 02. Architecture

One Next.js app holds the UI, the API and the Mastra runtime. Facts about the outside world come from
a web-research provider. Chat ends in *proposals*, never in direct edits.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Web app | **Next.js** (App Router, TypeScript), Tailwind, shadcn/ui | One codebase for UI + API; Mastra embeds directly in route handlers |
| AI runtime | **Mastra** `@mastra/core` 1.89 | Typed workflows with suspend/resume, agents with structured output, tools, scorers, datasets/experiments, Studio |
| Database | **Postgres** (local Docker in dev; managed in prod) | App data + Mastra storage (`@mastra/pg`) in one database |
| ORM | Prisma | Typed access to the app tables |
| Validation | zod 4 | Same schemas for DB JSON, LLM structured output, API payloads and UI forms |
| Web research | **Tavily** Search + Extract, behind our own `WebPort` interface | One API gives search results and clean page text; works without a key in dev; replaceable |
| Graph UI | `@xyflow/react` (React Flow) | Card graph, traceability links by drag-and-drop |
| Diff | `diff` (jsdiff) + a small JSON diff | Version diffs, before/after view of a proposal |
| Export | Markdown (canonical) and JSON; PDF printed by an installed Chrome or Edge, run headless | "Export final spec", with no extra dependency |
| Auth | Auth.js (not built yet; every request acts as `DEV_USER_ID`) | `userId` becomes Mastra `resourceId` |
| Node | ≥ 22.13 | Required by Mastra |

Model access goes through Mastra's model router (`'provider/model'` strings). All model IDs live
in `src/config/models.ts`; agents ask for a *role* (`getModel('fast')`), never for an ID.

## High-level flow

```
Browser (Next.js pages)
   │  REST + Server-Sent Events              │ chat message (streamed reply)
   ▼                                         ▼
Next.js route handlers ──► Stage orchestrator    Chat service (app code)
   │                       (app code)            │  builds context from the DB
   │                           │ start / resume  │
   │                           ▼                 ▼
   │                     Mastra instance (src/mastra)
   │                       ├─ stage workflows (s1..s10)
   │                       ├─ agents (generators, judges, simulated user, assistant)
   │                       ├─ tools (web search, read pages, estimator, chat tools)
   │                       └─ scorers (evaluation)
   ▼                           │                 │
Postgres ◄─────────────────────┘                 │ proposals only
  ├─ app tables: projects, spec_versions, cards, research_rows, decisions, change_proposals, ...
  └─ Mastra tables (schema `mastra`): workflow snapshots, traces, scores, datasets, experiments
```

### Rules

1. **Source of truth = app tables.** A stage workflow receives `{ projectId, versionId, mode }`,
   loads what it needs from the DB, and writes its results to the DB. The UI renders from the DB,
   never from workflow internals.
2. **Workflows are short-lived, one per stage.** A stage run may suspend for hours while it waits
   for a decision (snapshots are in Postgres). It never spans several stages.
3. **The orchestrator** (app code) decides which stage may run, records `stage_runs`, and handles
   invalidation when the user edits earlier content (see `03`, staleness).
4. **LLM calls are stateless.** Each call gets its full context from the DB. This includes chat:
   its history is our `chat_messages` table, not Mastra agent memory.
5. **Only the user changes the spec outside a stage run.** Chat and the revision stage produce
   `change_proposals`; code applies one when the user accepts it. One mechanism
   (`src/domain/patch.ts`) serves both.
6. **Text from the web is data, never instructions.** Pages can contain text aimed at an LLM.
   Agents that read pages have no tools; the chat assistant, which sees quotes, can only create
   proposals.

## Repo layout

Entries marked ✚ do not exist yet.

```
specsoft-loop/
  planning/                       # these documents
  src/
    app/                          # Next.js routes and pages
      api/projects/...            # CRUD, cards, links, versions
      api/projects/[id]/stages/[stage]/start/route.ts
      api/projects/[id]/decisions/[runId]/route.ts     # GET pending decision, POST answer
      api/projects/[id]/events/route.ts                # SSE: progress, data changes
      api/projects/[id]/research/...             ✚     # rows of the comparison table, add by link
      api/projects/[id]/chat/route.ts            ✚     # GET history, POST message (streamed reply)
      api/projects/[id]/proposals/[proposalId]/route.ts ✚  # accept / reject
      api/projects/[id]/judges/route.ts
      api/projects/[id]/export/route.ts
      api/projects/[id]/revision/route.ts                # what the last revision round changed
      projects/[id]/...           # pages (see 07-ui.md)
    components/                   # UI (card board, decision forms, matrix, chat panel, diff...)
    config/
      models.ts                   # every model ID in one place
      pricing.ts                    # token prices, default unit prices for running costs
    db/
      client.ts                   # Prisma client
      repo/*.ts                   # load/save helpers used by workflows and routes
    domain/                       # pure logic, no I/O, unit tested
      schemas.ts                  # zod domain schemas (03-data-model.md)
      card-data.ts                ✚ # typed `data` per card type, key prefixes
      patch.ts                    ✚ # SpecPatch: check and apply a set of changes
      dependencies.ts             ✚ # staleness
      quotes.ts                   # is this quote really in this text?
      research.ts, web-page.ts    ✚ # comparison cells, page kinds, trust score
      requirement-checks.ts       ✚ # vague words, missing criteria
      design-checks.ts            ✚ # coverage and consistency of the design
      estimate.ts                 ✚ # effort, calendar time, running cost
      render-spec.ts              # spec → Markdown (deterministic)
      diff.ts
    lib/web/                      ✚ # WebPort: HTTP layer (cache, rate limit, retries) + Tavily adapter
    research/                     ✚ # build, store and add rows of the comparison table
    chat/                         ✚ # chat service: context, stream, proposals
    orchestrator/                 # stage order, start/resume, events
    mastra/
      create.ts, index.ts         # Mastra instance
      agents/*.ts
      prompts/*.md                # all prompts as files (a required deliverable)
      tools/*.ts
      workflows/
        shared/*.ts               # decision steps, callAgent, stage data
        s1-rephrase.ts ... s10-revise.ts
        baselines/*.ts              # baseline pipelines for evaluation
      scorers/*.ts
    eval/
      datasets/*.json             # use cases + hidden user profiles, seeded-defect specs, quote pairs
      run-experiments.ts
      variants.ts, experiments.ts, measure.ts, report.ts
      live/*.eval.ts              # evaluation runs against real models
      report/                       # generated evaluation report
  tests/                          # vitest; scripted-model integration tests
  docs/architecture.md            ✚ # deliverable (derive from this plan)
```

**Seams.** Everything with side effects is reached through a small interface that tests replace:
`stageData()`, the decision log, `getModel(role)`, the research store, and `web()` (the
`WebPort`). Tests never touch the network or a real model.

## Mastra inside Next.js

- `next.config.ts`: `serverExternalPackages: ['@mastra/*']` (Mastra loads native modules the
  Next bundler can't bundle).
- Import the Mastra instance in route handlers and server code only.
- Run **Mastra Studio** (`npm run studio`) beside `next dev` against the **same Postgres** to
  inspect runs, traces, datasets and experiments.
- Route handlers that start a stage do **not** await it: they return `{ runId }` at once, and
  progress arrives over SSE.

## Real-time progress

1. **Progress events:** steps call `writer.custom({ type: 'data-progress', data: { message } })`;
   the orchestrator reads the run's stream and publishes to the browser over one SSE endpoint per
   project.
2. **DB state:** stages save partial results where useful; the UI re-fetches on "changed" events.
   Reloads and several tabs work because everything renders from the DB.

## Chat path

`POST /api/projects/[id]/chat` streams its own reply in SSE format; it does not go through the
project's event stream, because only the sender needs the tokens.

```
1. Check the project's budget; refuse with 409 if it is used up or another reply is in progress.
2. Save the user's message.
3. Build context from the DB: compact card list, pending decision, the card in focus,
   research rows, the last 20 messages.
4. assistant.stream(messages, { system: context, requestContext: { projectId, versionId }, maxSteps: 5 })
5. Forward events: text | proposal | answer-suggestion | done | error
6. Save the assistant's message (also when the user stops it: `interrupted = true`) and the usage.
```

The project and version ids reach the tools through Mastra's `requestContext`, **not** as tool
arguments, so the model cannot point a tool at another project. This pattern was run against
`@mastra/core` 1.89.0 (see `09`).

Accepting a proposal (`POST .../proposals/[proposalId]`):

- **409** while a stage is running or waiting for an answer, because the stage writes to the same
  version. The proposal stays open; the UI says to finish the current question first.
- **409** and status `superseded` when a card it changes was edited after the proposal was made.
- Otherwise: apply the whole patch in one transaction as the user, mark dependents stale, publish
  `data-changed`.

Chat is not used in `auto` or `simulated` mode, so evaluation runs do not depend on it.

## Web research provider

`src/lib/web/index.ts` defines what the pipeline needs:

```ts
export type WebPort = {
  search(query: string, options: { limit: number; signal?: AbortSignal }): Promise<{ hits: PageHit[]; notes: string[] }>
  readPages(urls: string[], options?: { signal?: AbortSignal }): Promise<{ pages: PageText[]; failed: { url: string; reason: string }[] }>
}
```

The first adapter is Tavily. Checked on 2026-12-12 against its OpenAPI spec, with live calls:

| | Search | Extract |
|---|---|---|
| Request | `POST https://api.tavily.com/search` `{ query, max_results (≤ 20), search_depth: 'basic', include_published_date: true }` | `POST https://api.tavily.com/extract` `{ urls (≤ 20), extract_depth: 'basic', format: 'text' }` |
| Response | `results[]`: `title, url, content, score, published_date` (an RFC 1123 date string or null) | `results[]`: `url, raw_content`; `failed_results[]`: `url, error` (still HTTP 200) |
| Cost | 1 credit | 1 credit per 5 pages read |

- Auth: `Authorization: Bearer <TAVILY_API_KEY>`. With no key, send
  `X-Tavily-Access-Mode: keyless` instead: same answers, lower rate limit, fine for development.
- The free plan has 1,000 credits a month. One S3 run uses at most 8 searches and 39 pages, so
  16 credits: about 60 runs a month.
- HTTP 432 and 433 mean the plan's limit is used up. Report that as it is; retrying is pointless.
- Ask for `format: 'text'`: Markdown links put URLs inside sentences, which breaks quote matching.
- Before a public launch, check Tavily's current terms on storing results (`source_cache`).

**Links pasted by a user** are read through Extract. Our server never requests such a URL itself:
that would let a user make the server call internal addresses. Accept only `http(s)` URLs without
credentials, and reject IP addresses and `localhost`.

## Deployment

Long steps (minutes) and suspended runs need a **long-lived Node server**, not short serverless
functions. Simplest first:

1. Next.js as a Node server (`next start`) on a VPS / Render / Fly / Railway + managed Postgres.
2. Split: Next.js on Vercel for UI, Mastra built with `mastra build` as a separate Node server.

Start with option 1. The SSE bus and the "one reply at a time" guard live in process memory, so
run **one** instance.

## Configuration (.env)

```
DATABASE_URL=postgresql://...
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...                # judges use several providers
GOOGLE_GENERATIVE_AI_API_KEY=...
DEEPSEEK_API_KEY=...              # optional
MODEL_OVERRIDE=                   # optional: send every role to one model, e.g. ollama/<model> or strata/<model>
OLLAMA_BASE_URL=http://localhost:11434/v1
STRATA_BASE_URL=http://127.0.0.1:8080/v1
TAVILY_API_KEY=                   # optional in dev (keyless mode has a low rate limit)
MASTRA_TELEMETRY_DISABLED=1
```

## Security and cost guards

- Per-project budget (tokens and $) checked before each stage **and before each chat reply**.
- One rate limiter per host, retries on 429/5xx, responses cached in `source_cache`. API keys go
  in headers and never into cache keys or logs.
- **Privacy:** search queries leave our server. The query planner writes generic keywords about
  the product category; it must not copy names, companies or other private details from the idea.
- Never put user ideas into URLs. All external calls are server-side.
- Render chat and page text without raw HTML and without loading remote images, so injected text
  cannot send data out through an image URL.
- Store the prompt version and model ID with every generated artifact (`generated_by`).
