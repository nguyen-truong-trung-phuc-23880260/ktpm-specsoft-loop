# 06. Evaluation (baselines, datasets, metrics, report)

The project needs **≥ 2 baselines**, a **test dataset / use cases**, and a **system evaluation
report**, and grades proof that its mechanisms improve results. The harness exists since M2; run
it after every major milestone.

## Pipelines to compare

All variants are registered Mastra workflows that take
`{ idea, resources, mode: 'simulated', userProfile }` and return the final spec as JSON (the same
shape as the JSON export), so they run under the same experiment runner.

| ID | Variant | Purpose |
|---|---|---|
| **B1** | **Single-shot**: one generator call writes the whole spec from the idea. No research, checks, questions or judges | Baseline 1 (required). What a user gets from a plain chatbot |
| **B2** | **Research + single pass**: web search, then one call writes the spec with sources; no quote check, no questions, one judge, no revision loop | Baseline 2 (required) |
| **FULL** | The complete pipeline (simulated user) | The system |
| A1 | FULL without the quote and support checks | Ablation: evidence mechanism |
| A2 | FULL with one judge instead of five | Ablation: multi-judge |
| A3 | FULL without question prioritization (ask everything) | Ablation: question budget |
| A4 | FULL without targeted re-runs (re-run everything on revision) | Ablation: staleness (cost) |
| A5 | FULL with all judges on the same model | Ablation: judge diversity / bias |
| A6 | FULL without the requirement and design checks in code | Ablation: rule-based checks |

Chat is not part of any variant: it needs a person. It is tested with scripted conversations (see
`08`) and in the human check below.

## Datasets (`src/eval/datasets/`, loaded into Mastra datasets)

1. **Use cases (20–40 items), `use-cases.v2.json`:** app ideas across kinds (consumer mobile app,
   internal business tool, marketplace, developer tool, hardware-connected, public service...),
   including the running example. Each item: `idea`, `domain`, `resources`, a **hidden user
   profile** for the simulated user (true intent, definitions, preferred direction, limits), and
   `mustHave`: facts the final spec must contain. Include ideas that should *not* be built for the
   market (own use), and some whose resources are clearly too small.
2. **Seeded-defect specs (30–60 items):** good specs with exactly one injected defect: vague
   requirement, missing acceptance criteria, "must" requirement without design, two contradicting
   requirements, personal data without a rule, quote that doesn't support its statement, invented
   product, opportunity supported only by a competitor's page, plan far beyond the resources.
   Ground truth = defect type + location. Used for judges and checks.
   `seeded-defects.v1.json` has 2 sound specs and 34 items, all about invented products.
   `npm run eval:judges` runs it through the configured judge models and writes, per judge, recall
   on the defects of its area, the share of its MAJOR findings that are about the seeded defect, and
   how harsh it is on the sound specs (`src/eval/seeded-defects.ts`; report in `src/eval/report/`).
3. **Quote-support pairs (100+), `quote-support.v1.json`:** (statement, passage from a real
   product page, documentation, review or forum, label) for the verifier, labelled by hand;
   include hard negatives: a changed price or limit, "some users" turned into "users", a planned
   feature presented as existing, a claim about a rival presented as fact.
   `quote-support.v1.json` has 158 pairs from public documentation and pricing pages. Its labels
   are a draft until a person has checked them.

## Metrics → graded claims

| Graded improvement | Metric | How measured |
|---|---|---|
| Fewer statements without evidence | Unsupported-statement rate | Statements about products or technologies without a verified `SUPPORTS` check ÷ all such statements (code) |
| Fewer wrong sources | Source validity | Page readable + quote found + verdict SUPPORTS; a sample is checked again by hand |
| Better-supported opportunity | Differentiator support; defect recall | Share of chosen differentiators with independent support; seeded "unsupported opportunity" defects caught |
| Fewer unnecessary questions | Questions asked per project; % of answers that changed the spec | Decision logs; A3 vs FULL at equal final quality |
| Less judge bias | Judge calibration | Recall/precision on seeded defects; leniency on clean specs; own-family preference; agreement (A2, A5 vs FULL) |
| More testable requirements | Testable-requirement rate | Requirements with ≥ 1 acceptance criterion and no unresolved `vague` issue ÷ all (code) |
| More complete design and plan | Traceability coverage | "Must" requirements with a design element **and** a task ÷ all "must" requirements (code) |
| Buildable without asking | Open implementer questions | An LLM from a different family plays the developer and lists what it must ask before it can start; count the blocking ones. Fewer is better |
| Less time/cost | Tokens, $, wall time, LLM calls | `usage_events`; A4 vs FULL for revisions |
| Faithful to the user's intent | Intent match | LLM judge (different family) compares the spec with the hidden profile and `mustHave`; spot-check by hand |

B1 and B2 don't produce our links and checks. To be fair, the same extraction step turns every
variant's spec text into requirements and statements before scoring, FULL included.

Report mean ± standard deviation (or a 95% bootstrap interval) over items, and run each variant
2–3 times to measure variance. Use the same models, budgets and datasets for all variants. Web
pages change: record the pages once and let all variants read them from `source_cache`.

## Mastra pieces

**Scorers** (`src/mastra/scorers/`): code where possible, an LLM judge only where needed.

```ts
import { createScorer } from '@mastra/core/evals'

export const testableRequirementRate = createScorer({
  id: 'testable-requirement-rate',
  description: 'Share of requirements that can be verified (1 = all).',
})
  .preprocess(({ run }) => {
    const spec = run.output as { requirements?: Array<{ acceptanceCriteria: unknown[]; vague: boolean }> }
    const all = spec?.requirements ?? []
    return { total: all.length, testable: all.filter(r => r.acceptanceCriteria.length > 0 && !r.vague).length }
  })
  .generateScore(({ results }) => {
    const { total, testable } = results.preprocessStepResult
    return total === 0 ? 0 : testable / total
  })
```

Register scorers on the Mastra instance (`scorers: { ... }`).

**Datasets and experiments:**

```ts
const dataset = await mastra.datasets.create({ name: 'use-cases-v2' })
await dataset.addItems({ items: useCases.map(u => ({ input: { idea: u.idea, resources: u.resources, mode: 'simulated', userProfile: u.profile }, groundTruth: { mustHave: u.mustHave } })) })

const summary = await dataset.startExperiment({
  name: 'FULL-<date>',
  targetType: 'workflow',
  targetId: 'fullPipeline',          // also 'baselineSingleShot', 'baselineResearch', ablations
  scorers: ['unsupported-statement-rate', 'testable-requirement-rate', 'traceability-coverage', 'intent-match'],
})
```

Compare experiments side by side in Studio (Experiments → Compare) or via the datasets API;
export results to `src/eval/report/` for the written report.

Important: **experiment runs can't answer suspended steps**, which is why every decision point
has `simulated` and `auto` modes. Each item creates its own project. Mastra tracks dataset
versions, so experiments are reproducible.

## Running it

`npm run eval` runs everything and writes the report (`src/eval/live/experiments.eval.ts`;
options in the README). `npm run eval:report` writes the report again from the saved results.

- The variants are the workflows named in `src/eval/variants.ts`; an ablation is the full pipeline
  with one switch set (`src/config/variant.ts`).
- Scores come from the neutral text of each spec, without the decision history. The extractor, the
  intent judge and the developer use the `evaluator` model in `src/config/models.ts`
  (`src/eval/measure.ts`).
- Each variant and repeat is one Mastra experiment; its results are saved in
  `src/eval/report/<run>/raw/`.

## Human check

Have 2–3 people rate 10 final specs (FULL vs B2, blind) on clarity, completeness and "could I
build from this?" (1–5). Watch a few real users complete a spec with the website: time it, and
note whether they used chat, for what, and how many proposals they accepted. Small, but it
validates the automatic metrics.

*Optional, strong evidence:* give the same coding agent a FULL spec and a B1 spec of the same
idea, and compare how many of a fixed list of acceptance tests each result passes.

## Evaluation report outline (deliverable)

1. System overview and the mechanisms claimed as contributions.
2. Datasets (with examples), baselines, ablations, models, budgets.
3. Results tables per metric; quality vs. cost plot.
4. Judge analysis: calibration on seeded defects, agreement, bias checks.
5. Question-budget analysis.
6. Error analysis with concrete failure cases.
7. Limitations and threats to validity (simulated users, LLM-judged metrics, changing web pages).
