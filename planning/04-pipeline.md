# 04. Pipeline: the 10 stages in Mastra

Each stage is a Mastra workflow `sN-*` with input `{ projectId, versionId, mode, userProfile? }`.
It loads context from the DB, does its work with agents and code, asks the user through decision
points, and saves results to the DB. The orchestrator (`src/orchestrator/stages.ts`) starts
stages in order and on demand.

| Stage | Workflow id | Needs | Result |
|---|---|---|---|
| S1 Rephrase | `s1-rephrase` | – | Confirmed plain-language reading |
| S2 Decompose | `s2-decompose` | S1 | Product cards, clarified |
| S3 Research | `s3-research` | S2 | Comparison table with checked quotes |
| S4 Opportunity and scope | `s4-scope` | S2 (S3 recommended) | Differentiator, MVP scope, non-goals |
| S5 Requirements | `s5-requirements` | S4 | Functional and quality requirements |
| S6 Design | `s6-design` | S5 | Technology choices, components, data, API, screens |
| S7 Plan and feasibility | `s7-plan` | S6 | Milestones, tasks, estimate |
| S8 Assemble | `s8-assemble` | S7 | Rendered spec + snapshot |
| S9 Judges | `s9-judges` | S8 | Reports and aggregate |
| S10 Revise | `s10-revise` | S9 | Revised spec, final version |

S4 does not require S3, because an internal tool or a course project may not need market
research. Without research rows no differentiator can be verified, so none is recommended, and
the spec says that no research was done.

## The decision-point pattern (used by every stage)

Every place where the user must "choose / edit / Other" is the same step type
(`src/mastra/workflows/shared/decision-step.ts`, built in M2). It has three modes:

- `human`: suspend with the `DecisionRequest`; the UI renders it; the answer resumes the run.
- `auto`: pick the `recommended` option (or the first). Used by baselines and quick runs.
- `simulated`: a **simulated-user agent** with a hidden intent profile answers. Used by
  evaluation experiments, because experiments can't answer a suspended step.

Each request and answer is also recorded in the `decisions` table (before suspending, and when
answered), so the decision history doesn't depend on Mastra internals.

**Serving a pending decision and resuming it** works across HTTP requests and server restarts:
`getPendingDecision` and `answerDecision` in `src/orchestrator/stages.ts` (read the run with
`getWorkflowRunById`, find the step with `createWorkflowStateReader(...).getSuspendedStep()`,
resume with `createRun({ runId })` + `resumeStream({ step: path, resumeData })`).

**Batching questions:** when a stage has several small questions, use one
`BatchDecisionRequest` (`batchDecisionStep`): one screen with several questions, never many
pauses in a row.

**Question budget (graded: "reduce unnecessary questions"):** before asking, `prioritizeQuestions`
(`src/domain/question-priority.ts`) scores each candidate question by *impact* (how many cards
depend on it, weighted by type) × *uncertainty* (the checker's own estimate). At most 5 questions
above the threshold are asked. The rest are answered with the recommended option and shown as
"assumed, click to change". Asked and assumed counts are an evaluation metric.

**Chat during a decision:** the assistant sees the pending request and can suggest an answer,
which the UI puts into the form as a draft. Only the form submits it, through the normal route.

## Stage by stage

### S1. Rephrase (Step 1)

Built in M3; only the wording changes.

- **Agent:** `rephraser` → `Rephrasing` (`plainLanguage`, `components[]`, `flow[]` (edges of the
  concept diagram), `glossary[]`, `assumptions[]`). Components are the actors and main parts of
  the app; the flow is the main user journey.
- **Decision:** "Did I understand your idea correctly?" A: Yes. B: Show a different rephrasing or
  an example. Plus Edit and Other.
- **Loop:** `.dountil(round, confirmed || attempt >= 5)`; feedback goes into the next round.
- **Writes:** `projects.rephrasing`, decision rows.

### S2. Decompose into cards (Step 2)

1. `decomposer` → cards of the S2 types, with links. Core types that must exist: `problem`,
   `target_user`, `goal`, `metric`, `feature`, `constraint`, `open_question`. A type the model
   leaves out becomes a `MISSING` placeholder. The output schema only allows S2 types, so the
   model can't jump ahead to requirements or endpoints.
2. The user's `resources` already exist as `CONFIRMED` `constraint` cards: `createProject` writes
   them, because the user typed them in. The decomposer sees them and adds only constraints that the
   idea text mentions. A resource the user left empty becomes a `MISSING` constraint.
3. `ambiguity-checker` → issues `ambiguous` / `missing` / `conflict`, each with one clarifying
   question ("What counts as a missed appointment?") and 2 to 4 options.
4. `prioritizeQuestions`, then one decision batch.
5. Answers are applied: the user's answers make cards `CONFIRMED`; auto and simulated answers
   leave them `PROPOSED`.

### S3. Market and technology research (Step 3)

A workflow, not one agent, so each part can be tested and measured:

1. `query-planner` → up to 8 queries, each with a purpose: `product` (existing products),
   `complaint` (what users say is missing), `technology` (services and libraries that a feature
   needs). Generic keywords only, no names or private details from the idea.
2. `.foreach(search, { concurrency: 3 })` through `web().search` (8 results each).
3. **Clean up in code** (`src/domain/web-page.ts`): normalize URLs (drop fragments and tracking
   parameters), merge duplicates.
4. `screener`, in batches → per page: relevance 0–3, and the `subject` it is about (name +
   `product` / `technology`). Pages are judged by title and snippet.
5. **Group and select in code:** a name that only says a kind of product ("appointment reminder
   software": it ends in software, app, API and the like, and the rest is general or taken from
   the idea and the queries) is no subject. Group pages by subject, keep at most 8 products and 5
   technologies, at most 3 pages each. Prefer one official page plus independent ones. Then
   classify every page (`official`, `docs`, `repository`, `review`, `forum`, `news`,
   `vendor_comparison`, `other`) and compute its trust score and warnings.
6. `web().readPages`. A page that can't be read, or whose text never mentions the subject's name,
   is dropped and listed with the reason. This is the "does this source exist" check.
7. `.foreach(buildRow, { concurrency: 3 })`: the `extractor` fills four cells from the pages of
   one subject, each with a **quote and the page it came from**:

   | Cell | Product | Technology |
   |---|---|---|
   | `whatItDoes` | What it does | What it does |
   | `audience` | Who it is for | When it fits |
   | `pricing` | Price | Licence or price |
   | `limitation` | What its users or docs say is missing | Known limits |

8. **Quote check** (code), then **support check** (`verifier`), as described in `05`. A cell
   whose quote isn't in the page is `UNSUPPORTED` and is never shown as a fact. A `pricing` quote
   must state an amount or "free" (for a technology, a licence also counts); otherwise the cell
   stays empty.
9. Save `sources`, `research_rows`, `evidence_checks`.

- The stage asks nothing. The user can remove a row or **add one by link** at any time: same
  reading, extraction and checks. A page that can't be read is refused (422); if the provider is
  down the answer is 503, so an outage is never reported as a bad link.
- Rows that the user added survive a re-run.
- A provider failure is listed in the stage's notes. The stage fails only if no search works.

### S4. Opportunity and scope (Step 4)

1. `opportunity-finder` → 2 to 4 `differentiator` candidates: what exists today, the unmet need,
   why it matters, for whom, and how to test it cheaply. Market statements must name the research
   cells they rest on.
2. **Verification:** every such statement goes through the evidence checker. A candidate is
   `UNSUPPORTED`, and can't be recommended, unless at least one `unmetNeed` statement has a check
   with a found quote, the verdict `SUPPORTS`, and a source that is **not** a
   `vendor_comparison` page. (A company's page about its rivals' weak points is advertising.)
3. **Decision:** the direction. 2 to 4 options written for this idea, following the pattern A
   missing capability, B neglected group, C simpler or cheaper, D own use or learning; plus Other.
   D needs no market evidence and is recommended when nothing is supported.
4. `scope-planner` → a priority for every feature, with a reason that refers to a goal or a
   constraint.
5. **Decision batch:** the features whose priority is uncertain (question budget applies); the
   others are listed as assumed. `not_now` features become `out_of_scope` cards.

### S5. Requirements (Step 5)

1. `requirement-writer`, one call per feature in scope → `requirement` cards (story, priority,
   acceptance criteria, edge cases) linked with `refines`. One extra call → `quality_requirement`
   cards for the whole app.
2. **Checks in code** (`src/domain/requirement-checks.ts`):
   - *Vague:* words such as fast, easy, user-friendly, secure, scalable, reliable, "etc.", without
     a number or a checkable condition next to them → issue `vague`.
   - *Missing:* a "must" feature without a requirement; a requirement without acceptance criteria;
     personal data in the idea but no privacy requirement → issue `missing`.
   - *Over-scoped:* a "must" requirement on a feature that is not a "must" → issue `over_scoped`.
3. `requirement-checker` agent → contradictions and double meanings that code can't see
   (`conflict`, `ambiguous`), and 2 to 4 concrete rewrites for every `vague` issue, for example
   "within 2 seconds on a 4G phone".
4. Prioritize, ask one decision batch, apply answers.

### S6. Technical design (Step 6)

1. `tech-advisor` → for each area that needs a choice (app platform, backend, database, hosting,
   external services), 2 to 4 options. Constraint cards limit the options. A statement about a
   technology needs a check from S3, or is marked "general knowledge, not checked".
2. **Decision batch:** the important technology choices.
3. `solution-designer` → `component`, `entity`, `endpoint`, `screen` cards and their links
   (`implemented_by`, `uses`). It produces only what the app needs: a command-line tool has no
   screens.
4. **Checks in code** (`src/domain/design-checks.ts`), violations become `uncovered` or `conflict`
   issues:
   - every "must" requirement has at least one `implemented_by` link, and every quality
     requirement is covered by a component or a technology choice;
   - every link points to an existing card; every endpoint and screen uses something that exists;
   - no two endpoints share method + path; no entity is unused;
   - an entity with `personalData` has a retention rule, and every endpoint that uses it has
     `auth`;
   - nothing in the design serves only a `not_now` feature.
5. One automatic repair round (the designer sees the violations). What remains goes into a
   decision batch.

### S7. Plan and feasibility (Step 7)

1. `planner` → `milestone` and `task` cards: hours (low / likely / high), "done when",
   `depends_on` and `delivered_by` links. The first milestone must be a thin version that works
   from end to end.
2. **Check in code:** every "must" requirement has a task; no dependency cycles.
3. `estimatePlan` (code, not LLM; formulas in `05`) → effort, calendar time, running cost, and a
   verdict against the user's constraints.
4. If `tight` or `exceeds`: `plan-advisor` proposes ways to shrink the plan (postpone "should" or
   "could" features, a simpler technology, an existing service in place of own code). **Each is
   re-estimated by the same code**, so the numbers never come from the LLM.
5. **Decision:** keep the plan, pick a smaller one, or Other. Save `feasibility_reports`.
   Postponed features go back to `not_now`, and what depended on them is marked stale.

### S8. Assemble the spec (Step 8)

Deterministic: `render-spec.ts` renders the 15 sections from the DB. The `editor` agent smooths
the prose **without changing facts**, in batches of 20 texts:

- It works on the text of cards that are not `CONFIRMED` (requirements are built from their story
  and are left as they are).
- Code refuses an edit that adds or removes a card key, number, link, quote, amount of money, or a
  word such as "not", "only", "must" or "may", that adds a vague word, or that changes the length
  too much (`src/domain/prose.ts`).
- The accepted wording is kept beside the version (`spec_versions.prose`). **No card changes.**
- A failed editor call is noted; the spec is assembled all the same.

Then create a **snapshot**.

### S9. Independent judges (Step 9)

```ts
createWorkflow({ id: 's9-judges', ... })
  .map(async ({ inputData }) => inputData.judges.map(judge => ({ judge, specMarkdown: inputData.specMarkdown })))
  .foreach(runJudge, { concurrency: 5 })   // independent, parallel, order preserved
  .then(aggregateJudges)
  .commit()
```

- Each judge gets only the spec, its own rubric, and the rule-based results that belong to it. It
  never sees another judge's output.
- `aggregateJudges` groups similar findings and computes consensus and disagreement. Details in `05`.
- The judges read the newest **snapshot**, so the spec they judge can't change under them. The round
  is stored on that version.
- A judge that fails (no key, provider down) is reported as failed; the round stands on the others.
  The stage fails only when no judge answers.

### S10. Revision loop (Step 10)

One round, repeated until the user confirms (at most 3 rounds, `.dountil`):

1. **Points.** The reports of the newest judge round are grouped (`05`). A point gets its own
   question when it is MAJOR or two judges raised it, agreed points first, at most 8 a round. The
   single MINOR ones share one question. A point the user has decided on is not asked about again,
   even when a later report words it differently.
2. **Decision batch.** `revision-planner` writes each question and 2 or 3 ways to deal with it,
   such as narrow the requirement / extend the design / postpone. Code adds "Leave it as it is";
   "Other" takes the user's own direction. The judges' own words are shown with the question.
3. **Changes.** A frozen copy is taken. For each decided point, `patcher` is shown the cards the
   point names and their neighbours and replies with changes by card key. Code turns them into a
   `SpecPatch`, refuses changes to cards it was not shown, asks once for a repair, saves it as an
   accepted `change_proposals` row with origin `revision`, and applies it with **the same code as
   chat proposals**. Dependents become stale. A reworded statement about another product or a
   technology is checked again against its quotes.
4. **Checks**, for what changed only: requirement checks on the requirements written, design and
   plan checks (part of applying), the estimate when a task or constraint changed. Stale marks this
   round set are cleared where no issue is open. Another frozen copy is taken, and the UI shows the difference.
5. **Judges re-check:** only those whose area changed (mapping in `05`), plus Build Readiness. The
   other reports are kept in the new round, marked with the round they come from. When nothing
   changed, nobody is asked.
6. **Confirm:** "Confirm the final version" / "Another round" / "Stop for now" / Other (a direction
   for the next round). On confirm: a snapshot with `kind = 'final'`, project status `confirmed`.
   After that no stage runs and nothing can be edited.

Only a user can confirm. An `auto` or `simulated` run answers the questions, changes cards as the
system (they stay `PROPOSED`, and `CONFIRMED` cards are left alone), and stops after one round
without a final version.

## Chat and proposals (any time)

Not a stage and not a workflow: one agent call per message (see `02`, "Chat path", and `05`,
"The assistant"). What matters for the pipeline:

- Accepting a proposal goes through the same path as an inline card edit: apply as the user, mark
  direct dependents stale, publish `data-changed`.
- Proposals can be *made* at any time. They can be *accepted* only when no stage is running or
  waiting.
- After the project is confirmed, chat still answers questions but can't propose changes.

## Orchestrator responsibilities (`src/orchestrator/stages.ts`)

- Stage order and prerequisites (the table above).
- `startStage(projectId, stage, mode)`: create the run, store `stage_runs`, forward progress,
  update the status when it ends.
- `answerDecision(projectId, runId, answer)`: validate and resume.
- `applyUserChange(projectId, patch, origin)`: used by card edits and accepted proposals; saves,
  marks stale, says what to re-run. *(M5)*
- Budget check before each stage and chat reply; usage accounting after.
- `runAll(projectId, mode)` for `auto` / `simulated` (evaluation and baselines).
