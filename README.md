# SpecSoft Loop (Mastra + TypeScript)

**SpecSoft Loop** is a website that turns a rough app idea into a clear application specification
that a team or an AI coding agent can build from. It works step by step: it asks the questions
that matter, offers options, checks facts against real web pages, lets independent AI judges
review the result, and has an AI chat beside every step. The user decides everything.

> **Status:** the code does not match the documents in `planning/` yet. Carry out
> [`MIGRATE_PLAN.md`](MIGRATE_PLAN.md) first.

## Files

| File | What it covers |
|---|---|
| [MIGRATE_PLAN.md](MIGRATE_PLAN.md) | How to bring the existing code in line with the documents, phase by phase |
| [01-requirements.md](planning/01-requirements.md) | Goals, the 10-step process, mandatory features, deliverables, grading signals |
| [02-architecture.md](planning/02-architecture.md) | Stack, repo layout, how Next.js, Mastra and Postgres fit together, runtime and deployment |
| [03-data-model.md](planning/03-data-model.md) | Database tables, zod domain schemas, card statuses, dependencies/staleness, versions and diffs, decision history |
| [04-pipeline.md](planning/04-pipeline.md) | Each of the 10 stages as Mastra workflows/agents/tools, the decision-point pattern, the revision loop, how chat fits in |
| [05-agents-tools-judges.md](planning/05-agents-tools-judges.md) | Agents and prompts, web research, evidence checking, plan estimator, the chat assistant, the 5 independent judges and aggregation |
| [06-evaluation.md](planning/06-evaluation.md) | Baselines, test dataset, metrics, simulated user, Mastra datasets/experiments/scorers, evaluation report |
| [07-ui.md](planning/07-ui.md) | Screens, components and real-time updates |
| [08-milestones.md](planning/08-milestones.md) | Build order with tasks and acceptance criteria, testing strategy, deliverables checklist |
| [09-mastra-reference.md](planning/09-mastra-reference.md) | Verified Mastra 1.x API patterns used by this plan, and known pitfalls |

## Key decisions (already made, don't re-litigate)

1. **Framework: Mastra** (`@mastra/core` 1.89+), TypeScript end to end, embedded in a **Next.js** app.
2. **The specification lives in our own Postgres tables**, not in Mastra run state. Workflows read
   the spec, do one stage of work, write results back. Mastra storage holds run snapshots only.
3. **One workflow per stage** (10 stage workflows + a revision workflow), orchestrated by a small
   state machine in app code. No single multi-day workflow run.
4. **Every user choice is a "decision point"**: a workflow step that suspends with typed options
   (A/B/C/... + Edit + Other) and resumes with a typed answer. Each decision point also has
   `auto` and `simulated` modes so the full pipeline can run unattended for evaluation.
5. **Judges are independent**: run in parallel, separate contexts, different model families,
   never see each other's output; an aggregator computes consensus and disagreement afterwards.
6. **No fact about the outside world is trusted from the LLM**: every statement about a product or
   technology names a web page and quotes it; code checks that the quote is on the page, and a
   second agent checks that it supports the statement.
7. **Evaluation is built in from the start** with Mastra datasets, experiments and scorers,
   against at least two baselines (required deliverable).
8. **Chat proposes, the user decides**: the assistant can read the spec and propose changes, but
   no chat tool can write to it. A change is applied only when the user accepts it.

## Code status

All Mastra code in this plan was type-checked against `@mastra/core` 1.89.0 (Dec 2026), and the
core mechanics were run end to end with a scripted fake model: suspend inside a loop inside a
nested workflow, resume from a fresh lookup by `runId`, reading the suspend payload for the UI,
the `auto`/`simulated` decision modes, five judges in parallel via `.foreach`, and a streamed chat
reply that calls a tool.
Snippets are patterns, not the full implementation.

## How to start

Read `01` → `02` → `03` → `04` once, carry out `MIGRATE_PLAN.md`, then follow
`planning/08-milestones.md` from M5. Keep
`planning/09-mastra-reference.md` open while coding. Mastra ships its docs inside the package at
`node_modules/@mastra/core/dist/docs/references/` and they match the installed version;
prefer them over memory or older web examples.

## Running the code

Needs Node ≥ 22.13 and Docker.

```bash
npm install              # also generates the Prisma client
cp .env.example .env     # add API keys, or set MODEL_OVERRIDE=ollama/<model>
npm run db:up            # Postgres in Docker
npm run dev              # web app on http://localhost:3000
npm run studio           # Mastra Studio on http://localhost:4111, same database
```

Check the setup with `curl http://localhost:3000/api/health` and
`curl -X POST http://localhost:3000/api/hello` (dev only).

`npm test`, `npm run typecheck` and `npm run lint` need no database or API keys.

## Trying the decision-point framework (M2)

With `npm run dev` running, create a project at <http://localhost:3000/projects/new>. Its
workspace page has a dev-only **dummy stage** with three buttons: run it in `human` mode (it
suspends and shows the `DecisionForm`; answer it and the run resumes, even after a server
restart), or in `auto` / `simulated` mode (it completes by itself). `POST /api/eval/dataset`
(dev only) loads the 5 evaluation use cases into a Mastra dataset visible in Studio.

## Trying the first vertical slice (M3)

Apply the new migration and restart the dev server (the Prisma client changed):

```bash
npm run db:migrate && npm run dev
```

Create a project, then on its workspace page press **Start** on step 1 (Rephrase). It writes
your idea back in plain language with a concept diagram; confirm it, ask for another version,
edit it, or write your own (at most 5 rounds). Step 2 (Decompose) then creates the cards and
asks one screen of prioritised questions (at most 5; low-impact ones are listed as "assumed,
change if wrong"). Your answers turn cards **Confirmed**; answers given by `auto` or the
simulated user never do. The board has a list and a graph view, and each card can be confirmed
or edited inline.

The agents need an API key (or `MODEL_OVERRIDE=ollama/<model>`). The "How should questions be
answered?" menu offers a quick run that takes every recommended answer. Without any key,
`npm test` runs both stages end to end against a scripted model.
