# SpecSoft Loop (Mastra + TypeScript)

**SpecSoft Loop** is a website that turns a rough app idea into a clear application specification
that a team or an AI coding agent can build from. It works step by step: it asks the questions
that matter, offers options, checks facts against real web pages, lets independent AI judges
review the result, and has an AI chat beside every step. The user decides everything.

## Files

| File | What it covers |
|---|---|
| [01-requirements.md](planning/01-requirements.md) | Goals, the 10-step process, mandatory features, deliverables, grading signals |
| [02-architecture.md](planning/02-architecture.md) | Stack, repo layout, how Next.js, Mastra and Postgres fit together, runtime and deployment |
| [03-data-model.md](planning/03-data-model.md) | Database tables, zod domain schemas, card statuses, dependencies/staleness, versions and diffs, decision history |
| [04-pipeline.md](planning/04-pipeline.md) | Each of the 10 stages as Mastra workflows/agents/tools, the decision-point pattern, the revision loop, how chat fits in |
| [05-agents-tools-judges.md](planning/05-agents-tools-judges.md) | Agents and prompts, web research, evidence checking, plan estimator, the chat assistant, the 5 independent judges and aggregation |
| [06-evaluation.md](planning/06-evaluation.md) | Baselines, test dataset, metrics, simulated user, Mastra datasets/experiments/scorers, evaluation report |
| [07-ui.md](planning/07-ui.md) | Screens, components and real-time updates |
| [08-milestones.md](planning/08-milestones.md) | Build order with tasks and acceptance criteria, testing strategy, deliverables checklist |
| [09-mastra-reference.md](planning/09-mastra-reference.md) | Verified Mastra 1.x API patterns used by this plan, and known pitfalls |
| [10-open-decisions.md](planning/10-open-decisions.md) | Choices not made yet, with their options |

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

Read `01` → `02` → `03` → `04` once, then follow `planning/08-milestones.md` from M11. Keep
`planning/09-mastra-reference.md` open while coding. Mastra ships its docs inside the package at
`node_modules/@mastra/core/dist/docs/references/` and they match the installed version;
prefer them over memory or older web examples.

## Running the code

Needs Node ≥ 22.13 and Docker.

```bash
npm install              # also generates the Prisma client
cp .env.example .env     # add API keys, or set a local model (below)
npm run db:up            # Postgres in Docker
npx prisma migrate deploy  # create or update the tables
npm run dev              # web app on http://localhost:3000
npm run studio           # Mastra Studio on http://localhost:4111, same database
```

Check the setup with `curl http://localhost:3000/api/health` and
`curl -X POST http://localhost:3000/api/hello` (dev only).

`npm test`, `npm run typecheck` and `npm run lint` need no database or API keys. The database
tests run only when Postgres is up; they are skipped otherwise. No test uses the network.

### Local models

`MODEL_OVERRIDE` sends every role to one model. The prefix picks the local server:

| Server | `MODEL_OVERRIDE` | Server URL (default) |
|---|---|---|
| Ollama | `ollama/<model>` | `OLLAMA_BASE_URL` (`http://localhost:11434/v1`) |
| Strata | `strata/<model>` | `STRATA_BASE_URL` (`http://127.0.0.1:8080/v1`) |

`<model>` is an ID the running server lists at `<URL>/models`. Keep both URLs in `.env` and change
only `MODEL_OVERRIDE` to switch, then restart `npm run dev`. Leave it empty to use the cloud models.

A local server may not hold the model to the requested format. The steps check every reply against
it, keep the valid parts, and ask again only for the fields that are missing or wrong.

### Web research key

Step 3 searches the web and reads pages through [Tavily](https://tavily.com). `TAVILY_API_KEY` in
`.env` is optional in development: without it the keyless mode is used, which has a lower rate
limit. Set a key when searches fail with "rate-limiting requests (HTTP 429)". Search queries and
page links are sent to Tavily; the queries are generic keywords, without names or details from
your idea. Page texts are cached in Postgres for a week.

## Trying the decision-point framework (M2)

With `npm run dev` running, create a project at <http://localhost:3000/projects/new>. Its
workspace page has a dev-only **dummy stage** with three buttons: run it in `human` mode (it
suspends and shows the `DecisionForm`; answer it and the run resumes, even after a server
restart), or in `auto` / `simulated` mode (it completes by itself). `POST /api/eval/dataset`
(dev only) loads the evaluation use cases into a Mastra dataset visible in Studio; with
`?name=quote-support` it loads the pairs that test the support check.

## Trying the first vertical slice (steps 1 and 2)

With `npm run dev` running, create a project at <http://localhost:3000/projects/new>: a title,
your idea in a sentence or two, and if you like your resources (team size, hours a week,
deadline, monthly budget for running the app, platforms). What you fill in appears as confirmed
constraint cards; what you leave empty may become a question later.

On the project page, press **Start** on step 1 (Rephrase). It writes your idea back in plain
language with a concept diagram; confirm it, ask for another version, edit it, or write your own
(at most 5 rounds). Step 2 (Decompose) then creates the cards and asks one screen of prioritised
questions (at most 5; low-impact ones are listed as "assumed, change if wrong"). Your answers
turn cards **Confirmed**; answers given by `auto` or the simulated user never do. The board has a
list and a graph view; each card can be confirmed or edited inline, and saving an edit confirms
it. You can reload the page at any time: a waiting question stays.

The agents need an API key (or a [local model](#local-models)). The "How should questions be
answered?" menu offers a quick run that takes every recommended answer. Without any key,
`npm test` runs the steps end to end against a scripted model.

## Trying market research (step 3)

After step 2, press **Start** on step 3. It asks nothing: it plans up to 8 searches, screens the
pages found, and fills a table with up to 8 existing products and 5 technologies. Each row says
what it does, who it is for (or when it fits), the price or licence, and what is missing or
limited. It takes a few minutes or much longer, depending on the model: with a local 12B model,
expect half an hour.

- Every statement names its page. **Show quote** gives the page's own words.
- A quote that is not on the page, or does not back the statement, is marked **Not verified** and
  is not shown as a fact. A price needs an amount or "free" (for a technology, a licence).
- Warnings mark weak sources: written by a competitor, one person's opinion, no date, out of date.
- **Add** a product or technology you know by the link to its page. A page that can't be read, or
  never mentions the name, is refused.
- **Run again** replaces the rows the step made and keeps the ones you added.

Read the quotes before relying on a row: the checks catch invented quotes and unsupported
sentences, not every page that says little or is wrong.

## Trying scope and requirements (steps 4 and 5)

Step 4 needs step 2; do step 3 first to give it something to rest on. It proposes up to three
directions for the app, plus building it for your own use. Each shows what exists today, what
stays unmet, and the quotes behind both. A direction is recommended only when a quote from a page
that is not selling against the product backs its unmet need; otherwise your own use is. Then it
puts every feature into **must**, **should**, **could** or **not now**, asks about the uncertain
ones and lists the rest as assumed. To change a priority, edit the feature card: later runs keep
your choice.

Step 5 writes requirements with acceptance criteria for every feature in scope, then quality
requirements such as privacy and speed, each with a target and a way to check it. Wording that
can't be checked ("fast", "easy") is highlighted, with suggested rewrites to choose from. Running
it again replaces the requirements you have not confirmed.

## Trying design and plan (steps 6 and 7)

Step 6 needs step 5. It offers 2 to 4 technologies for each area that needs a choice (app
platform, backend, database, hosting, outside services), then designs the components, data,
interfaces and screens for what you chose. A reason without a quote from step 3 is marked as
general knowledge, not checked. Code checks that every must-have requirement is implemented, every
quality requirement is covered, nothing is left unused and personal data has a retention rule and
access control; the designer gets one chance to fix what fails, and you are asked about the rest.
Deleting a design card shows the requirements it leaves uncovered.

Step 7 plans milestones and tasks with hour ranges. Code, not the model, computes the weeks and the
monthly running cost and compares them with your limits: **fits**, **tight** (from 80%) or
**exceeds**. A plan that is tight or exceeds comes with smaller ones, each computed the same way.
Task hours are the model's estimates, and a price without a quote is marked **assumed**. The limits
are the ones you gave when creating the project.

## Trying the chat

The chat sits beside the steps on the project page (on a narrow screen, the **Chat** button opens
it). Ask about your project, press **Ask about this** on a card, or **Discuss in chat** under a
question. It can suggest an answer, which only fills the form until you confirm it.

Describe a change, for example "make reminders also work by email", and it makes a proposal that
shows every card before and after, and which other cards may be affected. Nothing changes until
you press **Accept**; accepting is possible only when no step is running or waiting. A proposal
is outdated once a card it changes has been edited.

When a card changes, by a proposal, an edit or a delete, the cards that depend on it directly are
marked **stale**. Edit such a card, or press **Confirm** or **Still correct** on it, to clear the
mark.

With a local model the assistant sometimes returns nothing; the panel says so, and you can send
the message again.

## Trying the specification and the judges (steps 8 and 9)

Step 8 needs step 7. An editor model smooths the wording of cards you have not confirmed, and code
refuses any rewording that touches a number, card key, link, quote, or a word such as "not" or
"must". The result is saved as a version. **Read the specification** shows its 15 sections,
including the traceability matrix (requirement → design → task, holes in red), and can show it as
Markdown.

Step 9 gives that saved version to five judges at once: scope, requirements, design, evidence and
build readiness. Each has its own prompt and model and never sees another's report. The panel shows
what two or more of them raised, where they disagree, and each one's findings and scores. Changing
the spec afterwards marks the round as out of date; run steps 8 and 9 again.

The judge models are in `src/config/models.ts` and need keys from several providers. A judge
without a key is reported as failed and the others still count. `MODEL_OVERRIDE` sends all five to
one model, which works without keys but makes them less independent.

To measure the judges on specs with one injected defect each, run `npm run eval:judges`. It calls
the real models (140 calls for the whole set; `EVAL_LIMIT=4` or `EVAL_ASK=expected` runs less) and
writes a report to `src/eval/report/`.

## Trying revisions, versions and export (step 10)

Step 10 needs step 9. It asks about the points the judges raised: each question shows their words
and offers ways to deal with it, "Leave it as it is", or your own direction. Your answers change
the cards, the page shows exactly what changed, and only the judges whose area changed read the
specification again. Then you confirm the final version, ask for another round, or stop.

A confirmed specification can't be changed any more. An unattended run never confirms.

**Read and export the specification** offers Markdown, JSON and PDF for each saved version. The PDF
is printed by an installed Chrome or Edge; set `PDF_BROWSER` to the path of another one.
**Versions** compares any two versions, and **Decisions** lists what was asked and answered.

## Running the evaluation

`npm run eval` compares the pipeline with its two baselines and six ablations (planning/06) and
writes the report. It needs Postgres, the model keys (or `MODEL_OVERRIDE`) and web search. In one
run it:

1. measures the support check on the quote-support pairs,
2. measures the judges on the seeded-defect specs,
3. runs every variant on every use case as a Mastra experiment and scores each specification,
4. writes `src/eval/report/<run>/report.md` with tables, `results.json` and SVG plots, and a blind
   packet for people to rate.

A full run is 9 variants × 22 use cases, so it takes many hours and costs money with cloud models.
Start small:

```bash
EVAL_RUN=try EVAL_VARIANTS=B1,B2 EVAL_LIMIT=2 EVAL_SKIP=verifier,judges npm run eval
```

| Variable | Meaning (default) |
|---|---|
| `EVAL_RUN` | Folder of the run (`main`) |
| `EVAL_VARIANTS` | Some of `B1,B2,FULL,A1`…`A6` (all) |
| `EVAL_ITEMS`, `EVAL_LIMIT` | Use case ids, or only the first n (all) |
| `EVAL_REPEATS` | Times each variant runs; 2 or more shows the variance (1) |
| `EVAL_CONCURRENCY` | Use cases run at once (1) |
| `EVAL_SKIP` | `verifier`, `judges`, or both |

What is already in the folder is not run again, so a stopped run goes on where it was; a variant
that was stopped half way starts again. Web pages are kept in Postgres and read from there, so all
variants see the same pages.

The cost column needs prices: fill `MODEL_PRICES` in `src/config/pricing.ts`. For the human check,
have 2 or 3 people fill in the sheets in `<run>/human-check/`, then run `npm run eval:report`,
which rewrites the report without calling a model. With `MODEL_OVERRIDE` set, every role runs on
one model: the judges and the evaluator are then not independent of the writer, and A5 is the same
as FULL.
