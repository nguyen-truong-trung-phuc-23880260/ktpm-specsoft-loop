# 06. Evaluation (baselines, datasets, metrics, report)

The assignment requires **≥ 2 baselines**, a **test dataset / use cases**, and a **system
evaluation report**, and grades proof that the system's mechanisms improve results. Build the
evaluation harness early (milestone M2) and run it after every major milestone.

## Pipelines to compare

All variants are registered Mastra workflows taking `{ idea, mode: 'simulated', userProfile }`
and returning the final spec JSON, so they run under the same experiment runner.

| ID | Variant | Purpose |
|---|---|---|
| **B1** | **Single-shot**: one generator call writes the whole spec from the idea. No search, no verification, no questions, no judges | Baseline 1 (required) |
| **B2** | **RAG + single pass**: search related work, then one call writes the spec with citations; no quote verification, no decision points, one judge, no revision loop | Baseline 2 (required) |
| **FULL** | The complete pipeline (simulated user) | The system |
| A1 | FULL without quote grounding/evidence checker | Ablation: evidence mechanism |
| A2 | FULL with one judge instead of five | Ablation: multi-judge |
| A3 | FULL without question prioritization (ask everything) | Ablation: question budget |
| A4 | FULL without targeted re-runs (re-run everything on revision) | Ablation: staleness graph (cost) |
| A5 | FULL with all judges on the same model | Ablation: judge diversity / bias |

## Datasets (`src/eval/datasets/`, loaded into Mastra datasets)

1. **Use cases (20–40 items):** research ideas across domains (NLP, CV, RL, HCI, systems...),
   including the brief's example. Each item: `idea`, `domain`, `resources` (e.g. RTX 3090,
   API budget), and a **hidden user profile** for the simulated user: true intent, preferred
   contribution direction, definitions the user would give, constraints. Also a short list of
   **must-have spec facts** (ground truth) the final spec should contain.
2. **Seeded-defect specs (30–60 items):** take good specs and inject one known defect each:
   over-broad claim, citation that doesn't support its sentence, fabricated reference, missing
   baseline, unequal budgets across baselines, gap without literature support, infeasible
   compute. Ground truth = defect type + location. Used to evaluate judges and verifiers.
3. **Citation-support pairs (100+):** (statement, source passage, label) for the evidence
   checker, labeled by hand from real papers; include hard negatives.

## Metrics → graded claims

| Graded improvement | Metric | How measured |
|---|---|---|
| Fewer claims without evidence | Unsupported-claim rate | Claims whose evidence has no verified `SUPPORTS` check ÷ claims (scorer, deterministic) |
| Fewer wrong citations | Citation validity | Resolvable + quote found + verdict SUPPORTS, on a sampled set double-checked by hand |
| Better gap detection | Gap support score; gap defect recall | Gap judge + seeded "unsupported gap" defects caught |
| Fewer unnecessary questions | Questions asked per project; % of questions whose answer changed the spec | Decision logs (simulated user); compare A3 vs FULL at equal final quality |
| Less judge bias | Judge calibration | Recall/precision on seeded defects; leniency on clean specs; self-family preference gap; agreement stats (A2, A5 vs FULL) |
| More complete experiment plan | Plan completeness | Checklist scorer: every claim has an experiment, baselines, metrics, ablation, held-out set, refutation condition, equal budgets |
| Less time/cost | Tokens, $, wall time, # LLM calls | `usage_events`; A4 vs FULL for revisions |
| Faithful to user intent | Intent match | LLM-judge (different family) compares final spec with hidden profile + must-have facts; spot-check by hand |

Report mean ± standard deviation (or 95% CI with bootstrap) over items, and run each variant
2–3 times to measure variance. Use the same models, budgets and datasets for all variants.

## Mastra pieces

**Scorers** (`src/mastra/scorers/`): deterministic where possible, LLM-judged only where
needed. Example (type-checked against 1.89):

```ts
import { createScorer } from '@mastra/core/evals'

export const unsupportedClaimRate = createScorer({
  id: 'unsupported-claim-rate',
  description: 'Share of claims with a verified supporting source (1 = all supported).',
})
  .preprocess(({ run }) => {
    const spec = run.output as { claims?: Array<{ evidence: Array<{ verdict: string }> }> }
    const claims = spec?.claims ?? []
    const unsupported = claims.filter(c => !c.evidence.some(e => e.verdict === 'SUPPORTS')).length
    return { total: claims.length, unsupported }
  })
  .generateScore(({ results }) => {
    const { total, unsupported } = results.preprocessStepResult
    return total === 0 ? 0 : 1 - unsupported / total
  })
```

Register scorers on the Mastra instance (`scorers: { ... }`).

**Datasets and experiments:**

```ts
const dataset = await mastra.datasets.create({ name: 'use-cases-v1' })
await dataset.addItems({ items: useCases.map(u => ({ input: { idea: u.idea, mode: 'simulated', userProfile: u.profile }, groundTruth: u.mustHave })) })

const summary = await dataset.startExperiment({
  name: 'FULL-2026-12-20',
  targetType: 'workflow',
  targetId: 'fullPipeline',          // also 'baselineSingleShot', 'baselineRag', ablations
  scorers: ['unsupported-claim-rate', 'plan-completeness', 'intent-match'],
})
```

Compare experiments side by side in Studio (Experiments → Compare) or via the datasets API;
export results to `src/eval/report/` for the written report.

Important: **experiment runs can't answer suspended steps**, which is why every decision point
has `simulated` and `auto` modes. Keep dataset items isolated (each creates its own project).
Dataset versions are tracked by Mastra, so experiments are reproducible.

## Human check

Have 2–3 people rate 10 final specs (FULL vs B2, blind) on clarity, soundness and usefulness
(1–5), and time a few real users completing a spec with the website. Small, but it validates
the automatic metrics.

## Evaluation report outline (deliverable)

1. System overview and mechanisms claimed as contributions.
2. Datasets (with examples), baselines, ablations, models, budgets.
3. Results tables per metric; Pareto plot quality vs. cost.
4. Judge analysis: calibration on seeded defects, agreement, bias checks.
5. Question-budget analysis.
6. Error analysis with concrete failure cases.
7. Limitations and threats to validity (simulated users, LLM-judged metrics).
