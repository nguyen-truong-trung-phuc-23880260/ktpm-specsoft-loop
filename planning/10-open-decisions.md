# 10. Open decisions

Choices that are not made yet. Each entry says what has to be decided, what the code does until
then, and the options. When one is decided, put the result in the document it belongs to and
remove the entry here.

## Index

| # | Decision |
|---|---|
| D1 | [Settings for models that do and don't enforce the reply format](#d1-settings-for-models-that-do-and-dont-enforce-the-reply-format) |
| D2 | [Changing the limits of a plan after the project is created](#d2-changing-the-limits-of-a-plan-after-the-project-is-created) |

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
