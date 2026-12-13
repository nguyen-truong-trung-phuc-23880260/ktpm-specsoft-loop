# Evaluation report

1 of 22 use cases, up to 1 run(s) of each variant; last one finished 2026-12-13.

## 1. System overview and claimed contributions

SpecSoft Loop turns a rough app idea into a specification through 10 steps in which the user decides. What it claims to do better than a single model call, and how each claim is tested:

| Claim | Mechanism | Tested by |
| --- | --- | --- |
| Fewer statements without evidence | Every statement names a page and quotes it; code finds the quote, a second agent checks support | B1, B2, A1: unsupported statements, source validity |
| Better-supported opportunity | No direction is recommended on a competitor’s page alone | Differentiator support; seeded defects |
| Fewer unnecessary questions | Question budget by impact and uncertainty | A3: questions asked, intent match |
| Less judge bias | Five independent judges on different model families | A2, A5: judge calibration |
| More testable and complete specs | Requirement and design checks in code | B1, A6: testable requirements, traceability |
| Less time and cost on revision | Only the judges whose area changed read again | A4: tokens of the revision step |

## 2. Datasets, variants, models and budgets

- **Use cases** (22): ideas with resources, a hidden user profile and facts the spec must contain. Example: "I want to build an app that helps small clinics reduce missed appointments." (Small business).
- **Seeded-defect specs** (34) for the judges, **quote-support pairs** for the support check.

| ID | Variant |
| --- | --- |
| B1 | Single-shot |
| B2 | Research + single pass |
| FULL | Full pipeline |
| A1 | No quote or support checks |
| A2 | One judge |
| A3 | Ask every question |
| A4 | Re-judge everything on revision |
| A5 | All judges on one model |
| A6 | No checks in code |

**Models:**

| Role | Model |
| --- | --- |
| generator | strata/qwen4-35b-a3b-ud-q4_k_xl |
| fast | strata/qwen4-35b-a3b-ud-q4_k_xl |
| verifier | strata/qwen4-35b-a3b-ud-q4_k_xl |
| evaluator | strata/qwen4-35b-a3b-ud-q4_k_xl |
| judge:scope | strata/qwen4-35b-a3b-ud-q4_k_xl |
| judge:requirements | strata/qwen4-35b-a3b-ud-q4_k_xl |
| judge:design | strata/qwen4-35b-a3b-ud-q4_k_xl |
| judge:evidence | strata/qwen4-35b-a3b-ud-q4_k_xl |
| judge:readiness | strata/qwen4-35b-a3b-ud-q4_k_xl |

**All roles ran on one model.** The judges and the evaluator are then not of another family than the generator, and A5 does not differ from FULL.

## 3. Results

Mean ± standard deviation over use cases (repeats averaged first). ↑ higher is better, ↓ lower is better.

### Quality

| Metric | B1 |
| --- | --- |
| Unsupported statements ↓ | 100% ± 0% (n=1) |
| Differentiator support ↑ | 0% ± 0% (n=1) |
| Testable requirements ↑ | 93% ± 0% (n=1) |
| Traceability coverage ↑ | 100% ± 0% (n=1) |
| Intent match ↑ | 60% ± 0% (n=1) |
| Open blocking questions ↓ | 14 ± 0 (n=1) |

### Time, tokens and questions

| Metric | B1 |
| --- | --- |
| Tokens ↓ | 40.3k ± 0 (n=1) |
| Model calls ↓ | 1 ± 0 (n=1) |
| Wall time (min) ↓ | 25.8 ± 0 (n=1) |
| Questions asked ↓ | 0 ± 0 (n=1) |
| Questions assumed | 0 ± 0 (n=1) |

### Differences from the full pipeline

Paired by use case, with a 95% bootstrap interval; bold when the interval leaves out zero.

_Needs FULL and at least one other variant._

### Spread between repeated runs

_Needs at least two runs (`EVAL_REPEATS=2`)._

### Plots

![Unsupported statements](unsupported-statement-rate.svg)

![Differentiator support](differentiator-support.svg)

![Testable requirements](testable-requirement-rate.svg)

![Traceability coverage](traceability-coverage.svg)

![Intent match](intent-match.svg)

![Open blocking questions](open-implementer-questions.svg)

![Tokens](tokens.svg)

## 4. Judge analysis

_Not measured yet: `npm run eval`, without `EVAL_SKIP=judges`._

### On the specs of the experiments

_No results yet._

### The support check

_Not measured yet: `npm run eval`, without `EVAL_SKIP=verifier`._

### Human check

Not rated yet. The blind packet is in `human-check/` (made once FULL and B2 have run): 2 or 3 people rate it, then `npm run eval:report`.

## 5. Question budget

_Needs FULL or A3._

## 6. Error analysis

**Runs that did not finish** (left out of the averages):

None.

**Scores that could not be computed:**

None.

**Where FULL missed what the user wanted:**

FULL has not been run.

## 7. Limitations and threats to validity

- The user is simulated from a written profile; a real user would answer, change their mind and use the chat.
- Intent match, open questions, the extraction of requirements and statements and the support check are judged by models, which can be wrong or lean towards their own family.
- Every variant is measured from its text, so a measure also depends on how well the extractor reads that text.
- Web pages change. Pages are kept once per run; another run may find other pages.
- The seeded-defect specs are about invented products and hold one defect each; real specs hold several, less clear ones.
- The dataset is small: read the intervals, not only the means.
