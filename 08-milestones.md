# 08. Milestones, testing and deliverables

Build in this order. Each milestone ends with its acceptance criteria passing, including the
automated tests. Prefer a thin end-to-end slice early (M3) over perfecting one stage.

## M0. Project setup
- Next.js (App Router, TS, Tailwind, shadcn/ui), `npx mastra@latest init` into `src/mastra`.
- `next.config.ts`: `serverExternalPackages: ['@mastra/*']`. Node ≥ 22.13.
- Postgres via Docker Compose; Drizzle; `@mastra/pg` `PostgresStore` on the Mastra instance.
- `src/config/models.ts`, `.env.example`, `MASTRA_TELEMETRY_DISABLED=1`.
- Vitest + the **scripted model** test helper (below). CI: typecheck, lint, tests.
- **Accept:** `next dev` and `mastra dev` both run against the same DB; a hello-world agent
  call works; a scripted-model test passes in CI without API keys.

## M1. Data model and projects
- Tables from 03, repositories, zod schemas, project CRUD, versions (working + snapshot),
  `render-spec.ts` skeleton, `stage_runs`, `usage_events`.
- **Accept:** create project, add/edit cards via API, snapshot + structured diff works (unit tests).

## M2. Decision-point framework + orchestrator + evaluation skeleton
- `decisionStep` factory (04), decisions table logging, GET/POST decision routes with
  `getWorkflowRunById` + `createWorkflowStateReader` + `resume`, SSE events endpoint,
  `DecisionForm` component, orchestrator `startStage` / `answerDecision`.
- Simulated-user agent; `auto` and `simulated` modes.
- Mastra dataset with 5 use cases; `runAll(mode: 'simulated')` stub.
- **Accept:** a dummy stage suspends, the UI shows the form, answering resumes it after a
  server restart; the same stage completes in `auto` and `simulated` modes.

## M3. S1 Rephrase + S2 Decompose (first vertical slice)
- Rephraser with concept diagram, confirm loop (`dountil`, max 5); decomposer, ambiguity
  checker, question prioritization, batched decisions; CardBoard (list + graph).
- **Accept:** the brief's example idea produces cards of all core types with statuses, asks
  ≤ N prioritized questions (e.g. "How is hallucination defined?"), and confirmed answers
  turn cards CONFIRMED. Scripted-model tests cover every branch of the confirm loop.

## M4. S3 Related work + evidence checking
- Search tools (Semantic Scholar, OpenAlex, arXiv), resolve (Crossref), fetch_text, cache,
  rate limits; dedupe; credibility score; screener; extractor with quotes; quote verification;
  RelatedWorkMatrix UI; add-by-DOI.
- **Accept:** for the example idea, the matrix contains real, resolvable papers (e.g. OPRO,
  PromptBreeder, TextGrad, DSPy if retrieved) and every displayed cell has a found quote;
  fabricated references are rejected (unit test with a fake DOI); citation-support pairs
  dataset created (first 50 items).

## M5. S4 Gap + S5 Contributions and claims
- Gap finder with structured, verified justification; direction decision A–E;
  contribution/claim writers; ClaimEvidenceCard; exaggeration check; ClaimEvidenceMatrix UI.
- **Accept:** a gap whose limitation has no verified quote is never recommended; an
  over-broad claim triggers an exaggeration issue and a decision.

## M6. S6 Experiments + S7 Feasibility
- Experiment designer; fairness checker; ExperimentPlan UI; `estimate_compute` tool with
  unit tests against hand-calculated cases; RTX 3090 profile (calibrate tokens/s); advisor;
  scale-down decision; FeasibilityPanel.
- **Accept:** the brief's example configuration is estimated with a clear verdict; an
  oversize plan (e.g. full fine-tune of a 7B model) is flagged `exceeds` with re-estimated
  alternatives.

## M7. S8 Spec + S9 Judges
- render-spec (14 sections), editor pass with citation/number guard; snapshot; five judge
  prompts with anchored rubrics; parallel judges; aggregation (clusters, consensus,
  disagreement, stats); JudgePanel.
- **Accept:** judges run in parallel with different models and never see each other's
  output (test asserts inputs); seeded-defect set v1 (≥ 20 items) runs through judges.

## M8. S10 Revision loop, versions, export
- Revision planner, patcher (structured patches), staleness propagation, targeted re-runs,
  DiffView, confirm loop, final snapshot, export (MD/JSON/PDF), decision history page.
- **Accept:** the brief's Step 10 example (cross-domain claim) can be resolved by A/B/C/Other,
  the diff shows exactly the changed parts, only affected verifiers/judges re-run (asserted
  via `stage_runs`/usage), final version is read-only and exportable.

## M9. Evaluation
- Full datasets (06), baselines B1/B2, ablations A1–A5 as workflows, all scorers, experiments,
  human check, written report with tables/plots.
- **Accept:** one command runs all variants on the dataset and produces the report tables.

## M10. Polish and deliverables
- Architecture doc (`docs/architecture.md`, derived from this plan), prompts exported,
  README, one complete spec produced by the system, demo video script and recording.

## Testing strategy

1. **Unit tests:** estimator math, credibility score, quote matcher, dependency/staleness,
   diff, render-spec, fairness checker.
2. **Workflow tests with a scripted model** (no network, deterministic). A Mastra agent
   accepts any AI SDK `LanguageModelV2` object as `model`, so tests can inject one. Verified
   pattern: `agent.generate()` calls `doGenerate`, `agent.stream()` calls `doStream`;
   structured output is returned as JSON text:

   ```ts
   export function scriptedModel(respond: (promptJson: string) => unknown) {
     const usage = { inputTokens: 10, outputTokens: 10, totalTokens: 20 }
     return {
       specificationVersion: 'v2' as const, provider: 'scripted', modelId: 'scripted', supportedUrls: {},
       async doGenerate(o: { prompt: unknown }) {
         return { content: [{ type: 'text', text: JSON.stringify(respond(JSON.stringify(o.prompt))) }], finishReason: 'stop', usage, warnings: [] }
       },
       async doStream(o: { prompt: unknown }) {
         const text = JSON.stringify(respond(JSON.stringify(o.prompt)))
         const parts = [
           { type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' },
           { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' },
           { type: 'finish', finishReason: 'stop', usage },
         ]
         return { stream: new ReadableStream({ start(c) { parts.forEach(p => c.enqueue(p)); c.close() } }) }
       },
     }
   }
   ```

   Make model selection injectable (e.g. `getModel(role)` that returns the scripted model in
   tests) instead of hard-coding strings in agents. For tool-calling agents, emit
   `{ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(args) }` with
   `finishReason: 'tool-calls'`.
3. **Scholarly API tests:** recorded fixtures (cached JSON) so CI doesn't hit the network.
4. **Live smoke test** (manual / nightly): the brief's example idea end to end in `auto` mode
   with real models; check cost and time.
5. **Evaluation** (M9) is the quality test.

## Deliverables checklist (from the brief)

- [ ] Working website
- [ ] Source code
- [ ] Architecture documentation
- [ ] Dataset / test use cases
- [ ] Prompts of the generator and every judge (`src/mastra/prompts/`)
- [ ] Citation/evidence checking mechanism (05) with its own evaluation
- [ ] ≥ 2 baselines (B1, B2)
- [ ] System evaluation report
- [ ] Demo video
- [ ] One complete research spec produced by the system (final snapshot export)
