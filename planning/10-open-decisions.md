# 10. Open decisions

Choices that are not made yet. Each entry says what has to be decided, what the code does until
then, and the options. When one is decided, put the result in the document it belongs to and
remove the entry here.

## Index

| # | Decision |
|---|---|
| D1 | [Settings for models that do and don't enforce the reply format](#d1-settings-for-models-that-do-and-dont-enforce-the-reply-format) |
| D2 | [Changing the limits of a plan after the project is created](#d2-changing-the-limits-of-a-plan-after-the-project-is-created) |
| D3 | [Judge models when a provider has no API key](#d3-judge-models-when-a-provider-has-no-api-key) |
| D4 | [Grouping judge findings that are worded differently](#d4-grouping-judge-findings-that-are-worded-differently) |
| D5 | [Changing a specification after it is confirmed](#d5-changing-a-specification-after-it-is-confirmed) |
| D6 | [Revising the summary and glossary](#d6-revising-the-summary-and-glossary) |
| D7 | [Size and models of the evaluation run](#d7-size-and-models-of-the-evaluation-run) |

## D1. Settings for models that do and don't enforce the reply format

**To decide:** whether models are called with two different settings, and what differs between
them.

**Until then:** every model is called the same way (`callAgent`). A reply that does not match the
schema has its broken fields asked for again, at most 2 times. Step 5 writes 3 features at once.

**What the app sends for the reply format:**

| Server | What is sent | Format enforced by the server |
|---|---|---|
| Anthropic | The schema, as native structured output | Expected, not tried with real calls |
| OpenAI | The schema, in strict mode | Expected, not tried with real calls |
| Google | The schema | Expected, not tried with real calls |
| DeepSeek | "Reply in JSON"; the schema only in the prompt | No |
| Strata | The schema; Strata puts it in the prompt | No (`GET /v1/status` says so) |
| Ollama | Not checked | Not checked |

Even an enforced format can miss rules such as a number's range, and a cut-off reply or a refusal
can break it.

**Options:**

- **A. Two settings, chosen from the model name by whether the server enforces the format.**

  | Setting | Enforced | Not enforced |
  |---|---|---|
  | Repair rounds | 1 | 2 |
  | Step 5 features written at once | 3 | 1 on Strata (it runs one request at a time) |

- **B. Two settings, with no repair for enforced models.** A reply that does not match fails the
  step.
- **C. One setting for all models,** as now.

## D2. Changing the limits of a plan after the project is created

**To decide:** how the user changes team size, hours a week, deadline and monthly budget.

**Until then:** step 7 reads `projects.resources`, which is set only when the project is created.
Editing a constraint card changes its text and marks the estimate stale, but not the numbers.

**Options:**

- **A. A form on the plan view** that saves `projects.resources`, rewrites the constraint cards made
  from it and estimates again.
- **B. Numbers on constraint cards** (`data.value`), read by the estimator in place of
  `projects.resources`.

## D3. Judge models when a provider has no API key

**To decide:** which model a judge uses when the provider of its model in `MODELS.judges` has no key.

**Until then:** that judge is reported as failed and the round stands on the others.
`MODEL_OVERRIDE` sends all five judges to one model, which gives up the mix of model families.

**Options:**

- **A. One setting per judge** in `.env` that replaces its model.
- **B. A fallback list per judge** in `src/config/models.ts`, taking the first provider with a key.
- **C. Keep it as now.**

## D4. Grouping judge findings that are worded differently

**To decide:** whether something better than shared words should group the judges' findings.

**Until then:** code groups them by shared words and cards (`05`). It rarely joins two different
points, but it lists many points raised by several judges as separate ones.

**Options:**

- **A. A model call that only says which findings are the same point**, checked by code.
- **B. Embeddings** of the findings, with a threshold.
- **C. Keep it as now.**

## D5. Changing a specification after it is confirmed

**To decide:** whether the user can go on working once the final version exists.

**Until then:** a confirmed project is read-only: no stage, edit or proposal.

**Options:**

- **A. "Start a new draft"** copies the final version into a new working version.
- **B. Keep it as now**; a change means a new project.

## D6. Revising the summary and glossary

**To decide:** how the summary and glossary of the specification follow later decisions.

**Until then:** they hold the text of step 1. Step 10 changes cards only, so a judge's point about
this text can't be resolved and may be raised again.

**Options:**

- **A. Write them again** from the cards after a revision round that changed them.
- **B. Let the patcher edit them** as part of a change.
- **C. Keep as now**; running step 1 again rewrites them.


## D7. Size and models of the evaluation run

**To decide:** which models the reported run uses, how many use cases and repeats, and the budget.

**Until then:** `npm run eval` takes the models of `src/config/models.ts` or `MODEL_OVERRIDE`, all
use cases, one repeat.

**Options:**

- **A. Cloud models as configured,** all use cases, 2 repeats. Judges and evaluator are of other
  families than the writer; needs keys of four providers and a budget.
- **B. Cloud models, a part of the run:** all variants on 8 to 10 use cases, 2 repeats.
- **C. One local model.** No cost; very slow; A5 equals FULL and the judge and intent measures are
  made by the model that wrote the spec.
