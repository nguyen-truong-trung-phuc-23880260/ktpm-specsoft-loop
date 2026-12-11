# 04. Pipeline: the 10 stages in Mastra

Each stage is a Mastra workflow `sN-*` with input `{ projectId, versionId, mode, userProfile? }`.
It loads context from the DB, does its work with agents/tools, asks the user through decision
points, and saves results to the DB. The orchestrator (`src/orchestrator/stages.ts`) starts
stages in order and on demand.

## The decision-point pattern (used by every stage)

Every place the user must "choose / edit / Other" is the same step type. It has three modes:

- `human`: suspend with the `DecisionRequest`; the UI renders it; the answer resumes the run.
- `auto`: pick the `recommended` option (or the first). Used by baselines and quick runs.
- `simulated`: a **simulated-user agent** with a hidden intent profile answers. Used by
  evaluation experiments, because experiments can't answer a suspended step.

Verified pattern (`src/mastra/workflows/shared/decision-step.ts`):

```ts
export function decisionStep(id: string) {
  return createStep({
    id,
    inputSchema: z.object({ request: DecisionRequest, mode: DecisionMode, userProfile: z.string().optional() }),
    suspendSchema: DecisionRequest,
    resumeSchema: DecisionAnswer,
    outputSchema: DecisionResult, // { decisionId, answer, decidedBy }
    execute: async ({ inputData, resumeData, suspend }) => {
      const { request, mode, userProfile } = inputData
      if (resumeData) return { decisionId: request.decisionId, answer: resumeData, decidedBy: 'user' as const }
      if (mode === 'human') return await suspend(request)          // snapshot saved; run waits
      if (mode === 'auto') {
        const pick = request.options.find(o => o.recommended) ?? request.options[0]
        return { decisionId: request.decisionId, answer: { kind: 'select' as const, optionId: pick.id }, decidedBy: 'auto' as const }
      }
      const res = await simulatedUser.generate(
        `Profile:\n${userProfile}\n\nDecision:\n${JSON.stringify(request)}`,
        { structuredOutput: { schema: DecisionAnswer } },
      )
      return { decisionId: request.decisionId, answer: res.object, decidedBy: 'simulated-user' as const }
    },
  })
}
```

Also record each request/answer in the `decisions` table (before suspending, and when
answered) so decision history doesn't depend on Mastra internals.

**Serving a pending decision to the UI and resuming it** (works across HTTP requests and server
restarts; verified):

```ts
// GET /api/projects/[id]/decisions/[runId]
const state = await workflow.getWorkflowRunById(runId)
const step = state?.status === 'suspended' ? createWorkflowStateReader(state).getSuspendedStep() : undefined
const { __workflow_meta, ...request } = step?.suspendPayload ?? {}   // strip Mastra's internal key
return Response.json({ request, path: step?.path })                  // path e.g. ['rephrase-round','confirm-rephrase']

// POST /api/projects/[id]/decisions/[runId]  body: DecisionAnswer
const answer = DecisionAnswer.parse(await req.json())
const state = await workflow.getWorkflowRunById(runId)
if (state?.status !== 'suspended') return new Response('Not waiting for a decision', { status: 409 })
const step = createWorkflowStateReader(state).getSuspendedStep()
const run = await workflow.createRun({ runId })
const result = await run.resume({ step: step?.path, resumeData: answer })
```

**Batching questions:** when a stage has many small questions (S2 clarifications, S4/S10
issues), use `.foreach(decisionStep, …)` over a list, or one decision whose request contains
several items. Prefer **one screen with several questions** over many sequential pauses.
With `.foreach`, each pending iteration has its own resume label; pass `forEachIndex` on
resume (see 09-mastra-reference.md).

**Question budget (graded: "reduce unnecessary questions"):** before asking, a
`prioritizeQuestions` step scores each candidate question by *impact* (how many downstream
cards depend on it) × *uncertainty* (model confidence / disagreement between two samples).
Questions below a threshold are auto-resolved with the recommended option, shown to the user
as "assumed, click to change" instead of blocking. Count asked vs. auto-resolved questions per
project (evaluation metric).

## Stage-by-stage

### S1. Rephrase (Step 1)

- **Agent:** `rephraser` (structured output `Rephrasing`: `plainLanguage`, `components[]`,
  `flow[]` (edges for a concept diagram), `glossary[]`, `assumptions[]`).
- **Decision:** "Did I understand your idea correctly?" Options: A Confirm; B Show a different
  rephrasing/example; + Edit (user rewrites); + Other (own interpretation).
- **Loop:** `.dountil(rephraseRound, confirmed || attempt >= 5)`; feedback from B/Edit/Other
  is passed into the next round. (This exact structure is verified; see the snippet in 09.)
- **Writes:** `projects.rephrasing`, decision rows. The concept-map data feeds a React Flow
  diagram (creative option).

### S2. Decompose into cards (Step 2)

1. `decomposer` agent → cards of all core types (problem, RQ, gap_candidate, contribution,
   claim, evidence, constraint, open_question; plus domain-specific types it proposes), each
   with `status` = PROPOSED, or MISSING/AMBIGUOUS when it can't fill one.
2. `ambiguity-checker` agent → issues of kind `ambiguous` / `missing` / `conflict` with the
   concrete clarifying question (like the brief's list: "How is hallucination defined?").
3. `prioritizeQuestions` (question budget, above).
4. Decision batch: each kept question gets 2–4 options with explanation + example, plus Edit/Other.
5. Apply answers → cards become CONFIRMED (user) or stay PROPOSED; save.
- **Constraint cards** capture resources early (GPU model, VRAM, API budget, time), so S7
  has inputs.

### S3. Related work (Step 3)

A workflow, not a single agent, so each part is testable and measurable:

1. `query-planner` agent → 5–10 search queries (keywords + synonyms + method names), each tied
   to the card it serves.
2. `.foreach(searchQuery, { concurrency: 4 })` calling tools for **Semantic Scholar, OpenAlex,
   arXiv** (and Crossref for DOI metadata). Cache every response.
3. **Deduplicate** by DOI / arXiv ID / normalized title.
4. **Credibility score** (deterministic, `src/domain/credibility.ts`): peer-reviewed venue vs.
   preprint, citation count (normalized by age), recency, retraction flag, metadata
   completeness. Warnings: "older than N years", "preprint", "retracted".
5. `screener` agent: relevance 0–3 per paper against the cards, using title + abstract; keep
   the top N (e.g. 15–25).
6. `.foreach(extractRow)`: per kept paper, an `extractor` agent fills the matrix row
   (what it did, feedback/signal used, what still needs research) **and must give a supporting
   quote for each cell**, taken from the abstract or open-access full text.
7. **Quote verification** (deterministic): normalized substring/fuzzy match of each quote in
   the fetched text. Cells whose quote isn't found are marked `UNSUPPORTED` and not shown as
   facts.
8. Save `sources`, `related_work_rows`, `evidence_checks`.
- **Decision (optional):** let the user remove irrelevant papers or add a paper by DOI/arXiv ID
  (the add path goes through the same resolve + extract + verify steps).

### S4. Research gap (Step 4)

1. `gap-finder` agent → 2–4 gap candidates. Each must be structured as:
   `priorWorkAchieved` (with source IDs), `remainingLimitation` (with source IDs),
   `whyItMatters`, `testableBy` (an experiment sketch).
2. **Gap verification:** every statement with source IDs goes through the evidence checker
   (05). A gap whose "limitation" isn't supported by at least one verified quote is marked
   UNSUPPORTED and can't be recommended. This implements "the gap must be proven with
   literature, not the LLM's opinion."
3. **Decision:** direction of contribution: A algorithm, B verifier, C human-in-the-loop,
   D combination (asks main + secondary), E Other. Options are generated for the specific idea,
   following that template.

### S5. Contributions and claims (Step 5)

1. `contribution-writer` → contributions, each with a **verification method**.
2. `claim-writer` → `ClaimEvidenceCard`s: claim, scope, baselines, metrics, evidence plan,
   **refutation condition**.
3. **Exaggeration check** (rule + LLM): compare claim scope against planned evidence scope
   (domains, models, datasets); flag e.g. "works across domains" with one domain → issue
   `exaggerated` → decision (narrow / extend experiments / turn into RQ / Other). This is the
   same pattern as the brief's Step 10 example, caught earlier.
4. Decision batch for any open issues; save.

### S6. Experiment design (Step 6)

1. `experiment-designer` → experiments: baseline comparison, quality metrics, ablations,
   generalization (the brief's four types), each with steps, datasets, metrics, controls.
2. **Fairness checker** (deterministic): all compared methods share model, dataset, token
   budget, number of LLM calls and run conditions; every claim has ≥1 experiment; every
   contribution is covered by an ablation; held-out data exists. Violations → issues.
3. Decision batch for issues and choices (e.g. which baselines to include).

### S7. Feasibility (Step 7)

1. `estimate_compute` **tool (code, not LLM)** computes VRAM, GPU-hours, API tokens and cost,
   wall time from the experiment design + constraint cards + `config/gpu-profiles.ts`
   (formulas in 05).
2. `feasibility-advisor` agent explains the result and, if `exceeds`/`tight`, proposes
   scale-down options (smaller/quantized model, fewer candidates/rounds, smaller dev set,
   evaluation cascade, early stopping), each re-estimated with the tool.
3. Decision: pick a configuration (or Other). Save `feasibility_reports`.

### S8. Assemble the spec (Step 8)

Deterministic: `render-spec.ts` renders the 14 sections from the DB (see 03). An optional
`editor` agent smooths prose **without changing facts**: it only edits text fields and must
keep card IDs and citations; diff its output and reject changes that add/remove citations or
numbers. Create a **snapshot version**.

### S9. Independent judges (Step 9)

Workflow `s9-judges` (verified structure):

```ts
createWorkflow({ id: 'stage-9-judges', ... })
  .map(async ({ inputData }) => inputData.judges.map(judge => ({ judge, specMarkdown: inputData.specMarkdown })))
  .foreach(runJudge, { concurrency: 5 })   // independent, parallel, order preserved
  .then(aggregateJudges)
  .commit()
```

- Each judge gets only the spec + its own rubric (+ rule-based check results relevant to it,
  e.g. the Evidence judge gets `evidence_checks`). It never sees other judges' output.
- `aggregateJudges` clusters findings across judges, computes consensus (raised by ≥2 judges)
  vs. disagreement (one judge MAJOR, others silent or opposite), and agreement statistics.
  Details in 05.

### S10. Revision loop (Step 10)

Workflow `s10-revise`:

1. From the aggregate, `revision-planner` agent creates one decision per MAJOR/consensus
   finding (and grouped MINOR ones): the issue, why, options (e.g. narrow claim / extend
   experiments / convert to RQ / Other), each with explanation + example.
2. Decision batch (human).
3. `apply-revision` step: applies answers as structured patches to cards/experiments (agent
   proposes the patch in structured form; code applies it), marks dependent items stale.
4. **Show changes:** create a snapshot and compute the diff vs. the previous snapshot; the UI
   shows it.
5. **Re-run related verifiers only:** evidence checks, exaggeration/fairness checks and
   feasibility estimates for stale items.
6. **Judges re-check:** re-run only judges whose rubric covers the changed sections
   (mapping in 05), plus the Readiness judge.
7. Decision: "Confirm final version" / "Revise more" / "Other". Loop with
   `.dountil(revisionRound, confirmed || round >= maxRounds)`.
8. On confirm: snapshot with `kind = 'final'`, project status `confirmed`, enable export.

## Orchestrator responsibilities (`src/orchestrator/stages.ts`)

- Stage order and prerequisites (S3 needs confirmed S1 and S2 core cards, etc.).
- `startStage(projectId, stage, mode)` → creates a run (`resourceId = userId`), stores
  `stage_runs`, streams progress, updates status on finish.
- `answerDecision(projectId, runId, answer)` → resume (pattern above).
- `onUserEdit(projectId, cardId, patch)` → save, mark stale via dependency graph, suggest
  which stages/verifiers to re-run.
- Budget checks before each stage; usage accounting after.
- `runAll(projectId, mode)` for `auto`/`simulated` modes (used by evaluation and baselines).
