# 02. Architecture

## Stack

| Layer | Choice | Why |
|---|---|---|
| Web app | **Next.js** (App Router, TypeScript), Tailwind, shadcn/ui | One codebase for UI + API; Mastra embeds directly in route handlers |
| AI runtime | **Mastra** `@mastra/core` ≥ 1.89 | Typed workflows with suspend/resume, agents with structured output, tools, scorers, datasets/experiments, Studio |
| Database | **Postgres** (local Docker in dev; Neon/Supabase/RDS in prod) | App data + Mastra storage (`@mastra/pg`) in one database |
| ORM | Drizzle ORM (or Prisma) | Typed SQL for app tables |
| Validation | zod 4 | Same schemas for DB JSON, LLM structured output, API payloads and UI forms |
| Graph UI | `@xyflow/react` (React Flow) | Card graph, claim↔evidence linking by drag-and-drop |
| Diff | `diff` (jsdiff) + a small JSON diff | Version diffs |
| Export | Markdown (canonical) → PDF via a headless renderer, + JSON | "Export final spec" |
| Auth | Any (Auth.js, Clerk, Supabase Auth) | `userId` becomes Mastra `resourceId` |
| Node | ≥ 22.13 | Required by Mastra |

Model access goes through Mastra's model router (`'provider/model'` strings); keep all model
IDs in one config file (`src/config/models.ts`) so experiments can swap them.

## High-level flow

```
Browser (Next.js pages)
   │  REST + Server-Sent Events
   ▼
Next.js route handlers  ──►  Stage orchestrator (app code, plain TS)
   │                              │  start / resume stage workflows
   │                              ▼
   │                        Mastra instance (src/mastra)
   │                          ├─ stage workflows (S1..S10, revision)
   │                          ├─ agents (generator roles, judges, simulated user)
   │                          ├─ tools (scholar search, resolve, fetch text, estimator)
   │                          └─ scorers (evaluation)
   ▼                              │
Postgres ◄────────────────────────┘
  ├─ app tables: projects, spec_versions, cards, sources, decisions, judge_reports, ...
  └─ Mastra tables: workflow snapshots, traces, scores, datasets, experiments
```

### Rules
1. **Source of truth = app tables.** A stage workflow receives `{ projectId, versionId, mode }`,
   loads what it needs from the DB, and writes its results to the DB in its last step (or via
   a repository function). The UI renders from the DB, never from workflow internals.
2. **Workflows are short-lived per stage.** A stage run may suspend for hours waiting for a
   decision; that's fine (snapshots are in Postgres). It never spans several stages.
3. **The orchestrator** (app code) decides which stage runs next, records `stage_runs`
   (`projectId, stage, runId, status`), and handles invalidation when the user edits earlier
   content (see `03-data-model.md`, staleness).
4. **LLM calls are stateless.** Each agent call gets the full relevant context from the DB.
   Don't rely on agent chat memory for pipeline state. (Agent memory isn't needed in v1.)

## Repo layout

```
specsoft-loop/
  src/
    app/                          # Next.js routes and pages
      api/projects/...            # CRUD
      api/projects/[id]/stages/[stage]/start/route.ts
      api/projects/[id]/decisions/[runId]/route.ts     # GET pending decision, POST answer
      api/projects/[id]/events/route.ts                # SSE progress stream
      api/projects/[id]/export/route.ts
      projects/[id]/...           # pages (see 07-ui.md)
    components/                   # UI (cards board, options panel, matrix, diff...)
    config/
      models.ts                   # every model ID in one place
      gpu-profiles.ts             # RTX 3090 etc.
      pricing.ts                  # token prices for cost estimates
    db/
      schema.ts                   # Drizzle tables
      repo/*.ts                   # load/save helpers used by workflows and routes
    domain/
      schemas.ts                  # zod domain schemas (03-data-model.md)
      dependencies.ts             # staleness graph
      render-spec.ts              # spec → Markdown (deterministic)
      diff.ts
    orchestrator/
      stages.ts                   # stage order, start/resume, invalidation
    mastra/
      index.ts                    # Mastra instance
      agents/*.ts
      prompts/*.md                # all prompts as files (a required deliverable)
      tools/*.ts
      workflows/
        shared/decision-step.ts   # the decision-point factory
        s1-rephrase.ts ... s10-revise.ts
        baselines/*.ts            # baseline pipelines for evaluation
      scorers/*.ts
    eval/
      datasets/*.json             # use cases + hidden user profiles + seeded-defect specs
      run-experiments.ts
      report/                     # generated evaluation report
  tests/                          # vitest; scripted-model integration tests
  docs/architecture.md            # deliverable (derive from this plan)
  next.config.ts                  # serverExternalPackages: ['@mastra/*']
```

## Mastra inside Next.js

- `next.config.ts`: `serverExternalPackages: ['@mastra/*']` (Mastra loads native modules the
  Next bundler can't bundle).
- Import `mastra` from `@/mastra` in route handlers and server code only.
- Run **Mastra Studio** (`npx mastra dev`) alongside `next dev` against the **same Postgres**
  to inspect runs, traces, datasets and experiments.
- Route handlers that start long stages should **not** await completion. Start the run, return
  `{ runId }`, and push progress over SSE (see below). Use `run.startAsync()` or start without
  awaiting.

## Real-time progress

Stages like related-work search take minutes. Two complementary mechanisms:

1. **Progress events:** steps call `writer.custom({ type: 'data-progress', data: {...} })`; the
   orchestrator consumes `run.stream()` / the run's event stream and forwards to the browser via
   an SSE endpoint per project.
2. **DB state:** every stage writes partial results (e.g. each paper as it's screened) to the
   DB; the UI re-fetches on SSE "changed" events. This also makes reloads and multiple tabs work.

## Deployment

Long-running steps (minutes) and suspended runs need a **long-lived Node server**, not short
serverless functions. Options, simplest first:
1. Next.js as a Node server (`next start`) on a VPS / Render / Fly / Railway + managed Postgres.
2. Split: Next.js on Vercel for UI, Mastra built with `mastra build` and deployed as a separate
   Node server; Next.js talks to it via `@mastra/client-js` or plain HTTP.

Start with option 1.

## Configuration (.env)

```
DATABASE_URL=postgres://...
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...            # judges use several providers
GOOGLE_GENERATIVE_AI_API_KEY=...
DEEPSEEK_API_KEY=...          # optional
SEMANTIC_SCHOLAR_API_KEY=...  # optional, raises rate limits
OPENALEX_EMAIL=...            # polite-pool identification (check current OpenAlex key policy)
CROSSREF_MAILTO=...
MASTRA_TELEMETRY_DISABLED=1
```

## Security and cost guards

- Per-project budget (tokens and $) checked before each stage; refuse to start if exceeded.
- Rate-limit scholarly APIs (token bucket per source) and cache responses in `source_cache`.
- Never put user ideas into URLs; all calls server-side.
- Store prompts and model IDs with every generated artifact (`generated_by` JSON) for
  reproducibility.
