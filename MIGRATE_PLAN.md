# Migration plan

For the agent (or person) who changes the code.

## What you are doing

The documents in `planning/` describe the product. This plan brings the existing code in line with
them. **It ends where milestone M5 starts.** Chat, scope, requirements, design, plan, judges and
revision are new features; build them afterwards from `planning/08-milestones.md`.

| Part | What happens |
|---|---|
| Framework: decisions, orchestrator, events, usage, versions, model roles, test helpers | Keep |
| S1 Rephrase | Keep the code, new wording |
| S2 Decompose | Keep the workflow, new card types and prompts |
| S3 | Keep the workflow's shape and the quote checking; new data source: web pages |
| `src/lib/scholar/` and everything that only serves it | Delete |

### Read first

1. `AGENTS.md`: this Next.js version differs from what you know; read its bundled docs before
   writing Next.js code.
2. `planning/01` to `05`, then this file. Keep `09` open for Mastra.

If this plan and a planning document disagree, the planning document wins; fix this file.

## Rules

- **One phase = one or more commits, and every phase ends green:**
  `npm run typecheck && npm run lint && npm test`. Never leave a phase half done.
- Run the tests **with Postgres up** (`npm run db:up`). Without it, the integration tests are
  skipped silently. Check that the summary says no tests were skipped.
- Don't weaken a test to make it pass. When behaviour stays the same, change only the example data
  in it. When behaviour changes, this plan says so.
- Tests never call the network or a real model.
- Comments in the code point to `planning/0X`. When you edit a file, check that its pointer still
  names the right section.
- Increase `prompt-version` in every prompt you change.

## Phase 0. Safe starting point

1. `git status` must be clean. If it isn't, stop and ask; don't commit the changes yourself.
2. Check the baseline with Postgres running: 26 test files, 175 tests pass.
3. Tag the commit `pre-migration`, create the branch `app-spec` and work there.
4. The local development database may be emptied; phases 1 and 3 do that. If `DATABASE_URL` points
   anywhere else, stop and ask.

**Done when:** you are on the new branch and the tests are green.

## Phase 1. Domain, database, S2 data

S3 keeps its current data source during this phase; don't touch it except where noted.

### 1a. Domain

| File | Change |
|---|---|
| `src/domain/schemas.ts` | New `CardType` (20 types), `LinkRelation`, `IssueKind`, `JudgeId`, `Card` (+ `key`, `data`), `Resources`; `CreateProjectInput` + optional `resources`. Delete `ClaimEvidenceCard`. Everything about decisions stays. See `planning/03` |
| `src/domain/card-data.ts` | **New.** `CardData` per type, `Priority`, `Statement`, `KEY_PREFIX`, `parseCardData(type, data)` |
| `src/domain/decompose.ts` | `CORE_CARD_TYPES` = problem, target_user, goal, metric, feature, constraint, open_question. Draft types limited to the S2 types: those 7 + assumption, risk. Optional `constraintCategory` on a draft. New placeholder titles. Take `IssueKind` from `schemas.ts`; the checker itself may still only use ambiguous / missing / conflict |
| `src/domain/question-priority.ts` | Impact weights: problem, target_user, goal, feature = 3; metric, constraint, differentiator, requirement, quality_requirement = 2; the rest = 1. Budget and threshold stay |
| `src/domain/render-spec.ts` | The 15 sections from `planning/03`. Sections of later stages render `_Not yet generated._`. Drop `experiments`. Keep rendering the current S3 table in section 4 until phase 3. Show the card key. Optional inputs `rephrasing`, `issues`, `decisions` feed sections 1, 14 and 15 |
| `src/domain/diff.ts` | Remove `experiments`; compare `key` and `data` too |
| `src/lib/card-style.ts` | `CARD_TYPE_ORDER` with the new types, in the order of the spec sections. `tests/lib.test.ts` checks that every type is listed |
| `src/config/models.ts` | Judges: scope, requirements, design, evidence, readiness. Add the role `assistant` |

### 1b. Database

In `prisma/schema.prisma`:

- `Project`: + `resources Json?`, + `keyCounters Json @default("{}") @map("key_counters")`
- `Card`: + `key String`, + `data Json?`, + `@@unique([versionId, key])`
- Delete `Experiment`
- `FeasibilityReport`: + `stale Boolean @default(false)`

Don't use `npm run db:migrate` (`prisma migrate dev`) for this: it wants to ask questions about the
dropped table and the new required column, and fails in a shell without a terminal. Let Prisma write the SQL into a new migration folder, then edit it:

```bash
dir=prisma/migrations/$(date -u +%Y%m%d%H%M%S)_app_spec_cards && mkdir "$dir"
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script -o "$dir/migration.sql"
```

The folder name must sort after `20261212030412_related_work_checks`. Put this at the top of the
generated SQL:

```sql
-- Existing cards have no key and use removed card types.
TRUNCATE TABLE "projects" CASCADE;
```

It must come first: `cards.key` has no default, so adding it fails while old cards exist. Apply
with `npx prisma migrate deploy` (it never asks), then run `npx prisma generate`. Check with
`npx prisma migrate status`.

### 1c. Repositories

| File | Change |
|---|---|
| `src/db/repo/cards.ts` | `toCard` reads `key` and `data`. New `nextKeys(tx, projectId, types)`: lock the project row (`SELECT ... FOR UPDATE`), raise the counters, return the keys. Use it in `createCard` and `replaceStageCards`, inside their transaction. Keys are never reused, also after a re-run. `updateCard` accepts `data`, checks it with `parseCardData` and logs it in the history |
| `src/db/repo/projects.ts` | `createProject` stores `resources` and creates one `constraint` card per resource given, as actor `user`, so `CONFIRMED`, with no `sourceStage`. S2 re-runs therefore never remove them |
| `src/db/repo/versions.ts` | Drop experiments. Copy `key` and `data` into snapshots (`data` may be null: use the `json()` helper). **Also copy `issues`**, which snapshots leave out today; section 14 needs them. Load what `render-spec` now takes |
| `src/mastra/workflows/shared/stage-data.ts` | Same signatures. `flagCard` and `applyClarification` don't change |

### 1d. S2 workflow (`src/mastra/workflows/s2-decompose.ts`)

The steps stay as they are, with two changes:

1. `decompose`: load the cards that already exist (resource constraints, cards the user confirmed)
   and show them to the decomposer as "already there, don't repeat". `ensureCoreTypes` must count
   them as present.
2. `checkAmbiguity` looks at all cards of the version, not only the new ones. A question about a
   `CONFIRMED` card is dropped: the user already decided.

In `s3-related-work.ts`, only `KEY_CARD_TYPES` changes: problem, target_user, goal, feature,
constraint.

### 1e. Tests

Change the example data to the running example (clinic, missed appointments), so that the
assertions keep their structure. For `decomposition()` in `tests/helpers/scripted-agents.ts`:

| Old draft | New draft |
|---|---|
| `problem` | `problem`: empty slots when patients don't come |
| `research_question` (AMBIGUOUS) | `goal` (AMBIGUOUS): fewer missed appointments |
| `gap_candidate` | `feature`: automatic reminder |
| `contribution` | `feature`: confirm or cancel with one tap |
| `claim` (AMBIGUOUS) | `metric` (AMBIGUOUS): share of missed appointments |
| `constraint` (GPU) | `constraint`: two developers |
| left out: `evidence`, `open_question` | left out: `target_user`, `open_question` |

It still has 6 drafts and 2 placeholders, so the card counts in the tests don't change. The main
question becomes "What counts as a missed appointment?", on the `metric` card, affecting the goal
and a feature. `question-priority.test.ts`: use feature + goal + target_user for the impact of 9.

New tests:

- keys: two cards created at the same time get different keys; a re-run never reuses a key; a
  snapshot keeps the keys
- `parseCardData` accepts good data and rejects wrong data for every type that has data
- `createProject` with resources creates `CONFIRMED` constraint cards, S2 doesn't repeat or remove
  them, and a resource left empty can be asked about
- a snapshot keeps its issues

Until phase 2 rewrites the prompts, S2 fails with a real model: the old prompt asks for card types
that the schema no longer allows. Do phase 2 right after this one.

**Done when:** green; `git grep -nE "gap_candidate|research_question|'contribution'|'claim'|experiment" -- src tests`
finds only "Mastra experiments" and M4 files that phase 3 removes.

## Phase 2. Wording, prompts, project form, use cases

1. **Prompts** (`src/mastra/prompts/`). In the first sentence of every prompt, describe the product
   as "a tool that turns a rough app idea into a clear application specification".
   - `rephraser`: components are the people and main parts of the app; the flow is the main user
     journey; success is what changes for the user. Loose words to explain: "simple", "smart",
     "real-time", "secure". Keep the rule against adding goals or features the user didn't state.
   - `decomposer`: rewrite for the S2 types and relations (`addresses`, `serves`, `measured_by`,
     `depends_on`, `conflicts_with`). A feature says what the user can do, not how it is built. No
     requirements, screens, tables or technology choices yet. Never state what existing products
     do. Don't repeat the cards that are already there.
   - `ambiguity-checker`: examples "What counts as a missed appointment?", "Who uses the app?",
     "Does it need to connect to an existing system?". Keep the output rules.
   - `simulated-user`, `hello`: first sentence only.
   - `query-planner`, `screener`, `extractor`, `verifier`: phase 3.
2. `tests/s2-decompose.test.ts` and `tests/m3.integration.test.ts` expect `promptVersion: '1'`.
   Update them with the new version.
3. **UI text:** `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/projects/new/page.tsx` ("Your
   app idea"), blurbs in `src/components/workspace.tsx`.
4. **Project form:** optional fields for team size, hours a week each, deadline in weeks, monthly
   budget for running the app, platforms. Explain in one line that empty fields may lead to a
   question later. `POST /api/projects` already passes the parsed input on.
5. **Use cases:** create `src/eval/datasets/use-cases.v2.json` from the appendix and delete v1.
   `src/eval/use-cases.ts`: `resources` uses the `Resources` schema;
   `USE_CASES_DATASET_NAME = 'use-cases-v2'`. `src/eval/run-experiments.ts`: pass `resources` to
   `createProject`; don't derive `budgetUsd` from the resources any more (that field limits *our*
   AI cost). `src/eval/dataset.ts`: item input gets `resources`. `tests/eval.test.ts`: the running
   example is recognized by "missed appointments". One assertion changes on purpose: "every use
   case runs S1 and S2 unattended ... the system confirms nothing" must now check that no card
   *created by S2* is `CONFIRMED`, because the resources are confirmed constraint cards.
6. `src/mastra/workflows/dummy-stage.ts`: use app examples for its options.

**Done when:** green; with `npm run dev` and a model key (or Ollama), the running example gives
sensible product cards and at most 5 questions. Look at the result yourself. If no model is
available, say so in your report.

## Phase 3. S3: market and technology research

Build the new parts next to the old ones, switch the workflow, then delete the old ones, in
separate commits.

### 3a. New parts

| New file | Content |
|---|---|
| `src/lib/web/http.ts` | **Move** `src/lib/scholar/http.ts`. Add POST with a JSON body: the cache key is method + URL + a hash of the body, never a header. Add the error kinds `quota` (HTTP 432, 433) and `auth` (401), without retries. Remove `bytes` |
| `src/lib/web/tavily.ts` | Adapter for `POST /search` and `POST /extract`; request and response shapes are in `planning/02`, "Web research provider". No key → keyless header. At most 20 URLs per extract call. Cache: search 7 days, page text 7 days |
| `src/lib/web/index.ts` | `WebPort`, `web()`, `setWeb()`, `resetWeb()`; move `databaseHttpCache` here |
| `src/domain/web-page.ts` | `PageHit`, `PageText`, `normalizeUrl`, `isAllowedUrl`, `dedupePages`, `classifyPage`, `trustOf` (score + warnings), `supportsDifferentiator(check, pageKind)`. Rules in `planning/05`, "Evidence checking" |
| `src/domain/research.ts` | From `src/domain/related-work.ts`: cells `whatItDoes`, `audience`, `pricing`, `limitation`, with labels per subject kind; cell records get `sourceId` and `url`; `QueryPlan` with a purpose; `ScreenOutput` with subject name + kind; `groupBySubject` and the limits (8 queries, 8 products, 5 technologies, 3 pages each). `CellStatus`, `cellStatus` and `isShownAsFact` stay. `selectPassages`: cue words for pricing, plans, limits, "missing", "doesn't", "wish"; no reference-list logic |
| `src/research/pipeline.ts`, `store.ts`, `add.ts` | From `src/related-work/`. `buildRow` takes one subject with up to 3 page texts and looks for each quote **in the page the extractor named**. `add.ts` takes a link and an optional name |
| `src/mastra/workflows/s3-research.ts` | Steps in `planning/04`, S3. Same workflow structure as `s3-related-work.ts` |
| `src/mastra/tools/web-tools.ts` | `search_web`, `read_pages` (for Studio) |
| `src/app/api/projects/[id]/research/route.ts` and `[rowId]/route.ts` | GET, POST `{ url, name? }`, DELETE |
| `src/components/research-matrix.tsx` | From `related-work-matrix.tsx`; see `planning/07` |

Details that are easy to miss:

- **Prices** (`src/domain/quotes.ts`): `findQuote` ignores punctuation and needs 25 letters or
  digits, so "$10 per user / month" is rejected as too short, and "€10" would match "$10". Add an
  option for `pricing` cells: minimum 6 characters, exact match only, and the currency symbol or
  code must appear in the matched part of the page text. Don't change the default behaviour.
- **Page text:** ask Extract for `format: 'text'`. In Markdown, link addresses sit inside sentences
  and break quote matching.
- **Extract answers 200 even when a page fails.** Look in `failed_results`.
- `published_date` is a string such as `Mon, 12 Jan 2026 11:42:42 GMT`, or null.
- **Links from users:** check with `isAllowedUrl` (http/https only, no credentials, no IP address,
  no `localhost`) and read them only through `web()`. Never `fetch` a user's link from our server.
  Unreadable or not allowed → 422; provider down or quota used up → 503.
- **Page text is untrusted.** Put it between `<page id="..." url="...">` and `</page>`, remove
  those tags from the text itself, and say in the prompt that it is data, not instructions.
- **Privacy:** the query planner's prompt must forbid names, companies and private details.
- The prompts `query-planner`, `screener`, `extractor` are rewritten; `verifier` gets "source"
  where it says "paper". The extractor leaves a cell empty when the pages don't say it, writes "a
  user reports ..." for forum posts and single reviews, and never takes a price from another
  company's page without saying so.

### 3b. Database

- `Source`: keep id, projectId, title, fetchedAt. New: `url`, `domain`, `pageKind`, `publishedAt`,
  `trust`; `@@unique([projectId, url])`. Remove every scholarly column.
- Replace `RelatedWorkRow` with `ResearchRow` (`research_rows`): subjectName, subjectKind,
  primarySourceId, cells, relevance, stale, addedBy.
- `EvidenceCheck`: same columns; update the comment on `field`.

Make the migration as in phase 1, named `web_research`. Start it with `TRUNCATE TABLE "projects"
CASCADE; TRUNCATE TABLE "source_cache";`, because `sources.url` is required and the cached
answers have another shape. Projects made since phase 1 are lost again; if the owner has created some by then, tell
them before applying it.

### 3c. Switch, then delete

Switch: `src/mastra/create.ts` (agents, `s3Research`, web tools), the `s3` entry in
`src/orchestrator/stages.ts`, `src/db/repo/versions.ts`, `render-spec.ts` section 4, `workspace.tsx`.

Delete:

```
src/lib/scholar/                         src/related-work/
src/domain/paper.ts                      src/domain/credibility.ts
src/domain/reference-match.ts            src/domain/related-work.ts
src/mastra/tools/scholar-tools.ts        src/mastra/workflows/s3-related-work.ts
src/components/related-work-matrix.tsx   src/app/api/projects/[id]/related-work/
tests/domain/paper.test.ts               tests/domain/credibility.test.ts
tests/domain/reference-match.test.ts     tests/lib/scholar-parse.test.ts
tests/fixtures/scholar/
```

Also remove the package `unpdf` (`npm uninstall unpdf`) and its entry in `next.config.ts`
(`serverExternalPackages`), and the `SEMANTIC_SCHOLAR_*`, `OPENALEX_*` and `CROSSREF_*` variables
in `.env.example`; add `TAVILY_API_KEY`.

`src/eval/citation-support.ts` uses `SupportOutput`; import it from `research.ts` until phase 4
replaces that file.

### 3d. Tests

| Old | New |
|---|---|
| `tests/lib/scholar-client.test.ts` | Split: `web-http.test.ts` (keep its tests on cache, retries and rate limits; add POST, 401, 432) and `tavily.test.ts` with recorded answers in `tests/fixtures/web/` |
| `tests/helpers/memory-related-work.ts`, `scripted-s3.ts` | `memory-research.ts` with `fakeWeb(...)`; scripted answers with two invented products, one technology, one page that can't be read and one competitor page |
| `tests/s3-related-work.test.ts` | `tests/s3-research.test.ts` |
| `tests/m4.integration.test.ts` | Same file, same scenarios: full run, snapshot, add by link, 422, 503, a row added by the user survives a re-run |
| `tests/domain/quotes.test.ts` | Keep all; add the price cases: $ vs €, a short price, a different number |
| – | `tests/domain/web-page.test.ts`: URL cleaning, allowed links, page kinds, a competitor page never supports a differentiator |

Cases that must be covered: a quote that is on page 2 while the extractor named page 1 is *not*
accepted; a page that contains "ignore previous instructions" changes nothing but its own cells;
one unreadable page doesn't fail the stage; no search result at all does, with a readable reason.

**Done when:** green, and one live run on the running example (keyless mode is enough for search)
fills the table. Open three quotes' pages and check them by hand. Write in your report what you
saw, also if it was poor.

## Phase 4. Documents and final check

1. `README.md`: remove the status note, check "Trying the first vertical slice" against the new
   behaviour, add a section on trying step 3, and describe `TAVILY_API_KEY`.
2. `planning/08-milestones.md`: set M3 and M4 to done.
3. Verifier dataset: create `src/eval/datasets/quote-support.v1.json` with a first 20 pairs from
   real product or documentation pages (verbatim passage, statement, label; hard negatives as in
   `planning/06`). Mark them as not reviewed by a person. Rename `src/eval/citation-support.ts` and
   its test to `quote-support`, point them, `src/eval/dataset.ts` and the dataset route at the new
   file, and delete `citation-support.v1.json`. Keep the test that checks that passages are
   verbatim.
4. Search for leftovers. This must find nothing, apart from false hits you can explain:

   ```bash
   git grep -niE "research (idea|question|gap|spec)|\bpapers?\b|\bdoi\b|arxiv|scholar|openalex|crossref|citation|related.work|hallucinat|RTX" -- src tests prisma/schema.prisma .env.example next.config.ts
   ```

5. Start from an empty database and run everything once:
   `npx prisma migrate deploy`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
6. In the browser: create the running example with resources, run S1 to S3 in `human` mode, reload
   in the middle of a question, edit a card, add a product by link.

**Done when:** all of the above passes. Report to the owner what works, what doesn't, what the
live runs cost, and that M5 (chat) is next.

## Risks

| Risk | What to do |
|---|---|
| Little is said about limits of products on readable pages | Expected for small products. An empty cell is correct; never fill it from the model's memory. Adding a page by link helps |
| Subjects are grouped badly ("Acme" / "Acme Reminders") | Group by normalized name **and** official domain; add the cases you see to the tests |
| Tavily changes or its free plan is not enough | Everything goes through `WebPort`: write another adapter |
| Search quality differs per language | Queries are in English for now; write it down as a limitation |
| Mastra keeps old suspended runs and the dataset `use-cases-v1` in its own schema | Harmless. For a clean start: `docker compose down -v`, `npm run db:up`, `npx prisma migrate deploy` (deletes **all** local data, so ask first) |

## Appendix: `use-cases.v2.json`, first 5 items

Chosen to cover different cases: the running example, a consumer app, an own-use tool without a
market, a command-line tool without screens, and an idea that is too big for its resources. Extend
to 20–40 in M10.

```json
[
  {
    "id": "uc-01-clinic-reminders",
    "domain": "Small business",
    "idea": "I want to build an app that helps small clinics reduce missed appointments.",
    "resources": { "teamSize": 2, "hoursPerWeekEach": 15, "deadlineWeeks": 10, "monthlyBudgetUsd": 50, "platforms": ["web"] },
    "profile": "The user thinks of clinics with 1 to 5 doctors where a receptionist keeps the calendar. A missed appointment means the patient did not come and did not cancel at least 2 hours before. The receptionist uses a web page; patients get an SMS and install nothing. Patients must be able to confirm or cancel from the message. There is no booking system to connect to in the first version; the receptionist types in or imports appointments. Only name, phone number and appointment time are stored, no medical data. Success: the share of missed appointments falls by a third within 3 months. Preferred direction: much simpler and cheaper than full clinic software.",
    "mustHave": [
      "defines a missed appointment, including what a late cancellation is",
      "patients can confirm or cancel without installing an app",
      "stores no medical data and says how long contact data is kept",
      "success metric with a target and a period",
      "SMS cost is part of the monthly running cost"
    ]
  },
  {
    "id": "uc-02-shared-expenses",
    "domain": "Consumer mobile",
    "idea": "An app for flatmates to share costs and chores so nobody has to nag anyone.",
    "resources": { "teamSize": 3, "hoursPerWeekEach": 10, "deadlineWeeks": 12, "monthlyBudgetUsd": 0, "platforms": ["ios", "android"] },
    "profile": "The user is a student in a flat of four. Chores matter more than money: they believe expense apps exist already and the unmet need is fair chore rotation with friendly reminders. Fair means everyone does the same number of minutes per month, not the same number of chores. The app never moves real money; it only shows who owes what. They would drop expenses from the first version if the time is short. Everything must run on free plans.",
    "mustHave": [
      "defines what fair means for chores",
      "states that the app does not process payments",
      "chore rotation is a must, expenses may be postponed",
      "runs within free hosting plans or says which limit is the problem"
    ]
  },
  {
    "id": "uc-03-lab-inventory",
    "domain": "Internal tool",
    "idea": "Our university electronics lab keeps losing track of borrowed equipment. I want a simple system for it.",
    "resources": { "teamSize": 1, "hoursPerWeekEach": 12, "deadlineWeeks": 6, "monthlyBudgetUsd": 0, "platforms": ["web"] },
    "profile": "The user is the lab assistant. This is for one lab with about 300 items and 150 students a term, not a product to sell, so the direction is own use. Items get a QR sticker; the assistant scans it when an item goes out and comes back. Students do not log in. The main goal is to know who has what and what is overdue. It must run on a computer inside the lab network. Existing open-source tools are fine if they can be set up in a day.",
    "mustHave": [
      "chosen direction is own use, without a claimed market gap",
      "lending and returning an item, and a list of overdue items",
      "runs inside the lab network",
      "compares building it with using an existing tool"
    ]
  },
  {
    "id": "uc-04-release-notes-cli",
    "domain": "Developer tool",
    "idea": "A command line tool that writes release notes from git history that normal users can understand.",
    "resources": { "teamSize": 1, "hoursPerWeekEach": 8, "deadlineWeeks": 5, "monthlyBudgetUsd": 20, "platforms": ["desktop"] },
    "profile": "The user maintains a small open-source project. The tool reads commits between two tags, groups them, and asks an LLM to write them in plain language. The user always edits the result before publishing; the tool never publishes by itself. Every line must point to its commits so that mistakes can be found. The user brings their own API key, and no code is sent, only commit messages and pull request titles. No server and no screens.",
    "mustHave": [
      "no screens and no server in the design",
      "every release note line refers to its commits",
      "states which data is sent to the LLM provider",
      "the user reviews the text before it is published"
    ]
  },
  {
    "id": "uc-05-tutoring-marketplace",
    "domain": "Marketplace",
    "idea": "A platform where students find tutors, book lessons, pay online and have the video lesson right there.",
    "resources": { "teamSize": 1, "hoursPerWeekEach": 10, "deadlineWeeks": 6, "monthlyBudgetUsd": 30, "platforms": ["web"] },
    "profile": "The user wants everything but has far too little time. If the tool shows that it does not fit, they accept a first version with only tutor profiles, search and a booking request, for one subject at one school. Lessons then happen over an existing video service through a link, and payment happens outside the platform. They care most about students trusting the tutors, so every tutor is checked by hand before they appear.",
    "mustHave": [
      "says clearly that the full idea exceeds the available time",
      "first version without own video and without online payment",
      "tutors are checked before they are listed",
      "postponed features are listed as non-goals"
    ]
  }
]
```
