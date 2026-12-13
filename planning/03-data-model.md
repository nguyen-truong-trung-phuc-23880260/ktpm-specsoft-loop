# 03. Data model

The spec is structured data. Markdown is a *rendering* of it (`render-spec.ts`), never the
source. All JSON columns are validated with zod schemas.

**Design choice: everything in the spec is a card.** Features, requirements, database entities,
API endpoints, screens and tasks are all rows in `cards`, with typed details in `cards.data`, and
all relations are rows in `card_links`. So one mechanism each is enough for status, staleness,
diffs, snapshots, traceability, chat proposals and judge findings (`targetCardIds`).

## Tables (Postgres, app-owned)

| Table | Key columns | Notes |
|---|---|---|
| `projects` | id, user_id, title, idea_text, resources (json), rephrasing (json), status, current_version_id, key_counters (json), budget_tokens, budget_usd, created_at | status: `draft` / `in_review` / `confirmed`. `resources`: what the user can spend (below). `key_counters`: last number used per key prefix |
| `spec_versions` | id, project_id, number, parent_version_id, kind (`working` / `snapshot` / `final`), created_by, summary, prose (json: cardId, from, to), created_at | The **working** version is mutable; **snapshots** are immutable copies |
| `cards` | (version_id, id), key, type, title, body, data (json), status, stale, source_stage, confidence, source_ids (json), generated_by (json), history (json), created_at, updated_at | `key` is the readable id, e.g. `FR-3`. `data` depends on `type`. The `history` column logs every edit and status change |
| `card_links` | (version_id, id), from_card_id, to_card_id, relation | Relations below |
| `sources` | id, project_id, url (unique per project), domain, title, page_kind, published_at, trust (json), fetched_at | One row per **web page**. Project-level, shared by versions |
| `source_cache` | key, payload (json), fetched_at | Raw API answers and page texts (rate limits, reproducibility) |
| `research_rows` | (version_id, id), subject_name, subject_kind (`product` / `technology`), primary_source_id, cells (json), relevance, stale, added_by (`system` / `user`) | The comparison table. One row per product or technology; each cell names the page its quote comes from |
| `evidence_checks` | (version_id, id), card_id?, row_id?, field?, statement, source_id, quote, quote_found, verdict, rationale, checker_model, created_at | One per checked statement, for a table cell or a card |
| `issues` | (version_id, id), card_id?, kind, description, impact (1–3), status (`open` / `resolved` / `dismissed`) | Found by checkers in S2 to S7 |
| `decisions` | id, project_id, version_id, stage, run_id, request (json), answer (json), decided_by (`user` / `auto` / `simulated-user`), created_at, answered_at | Pending decisions have `answer = null` |
| `feasibility_reports` | (version_id, id), inputs (json), estimates (json), verdict (`fits` / `tight` / `exceeds`, or `unknown` when no limit was given), suggestions (json), stale | Step 7; one per version |
| `judge_rounds`, `judge_reports`, `judge_aggregates` | see `prisma/schema.prisma` | Step 9. A round belongs to the version it judged and is not copied. Findings name cards by id |
| `chat_messages` | id, project_id, role (`user` / `assistant`), content, focus (json: `{ cardId?, decisionId? }`), interrupted, created_at | Project-level, not copied into snapshots |
| `change_proposals` | id, project_id, version_id, origin (`chat` / `revision`), message_id?, summary, reason, patch (json SpecPatch), base (json: cardId → updated_at), preview (json: before and after), status, created_at, decided_at | status: `pending` / `accepted` / `rejected` / `superseded` |
| `stage_runs` | id, project_id, version_id, stage, run_id, workflow_id, status, mode, started_at, finished_at, error | Links app state to Mastra runs |
| `usage_events` | id, project_id, stage (`s1`..`s10`, `chat`), model, input_tokens, output_tokens, cost_usd, latency_ms, created_at | Cost tracking and evaluation |

A snapshot copies every version-scoped table (those with a `(version_id, id)` key). When you add
such a table, add it to `createSnapshot` too.

`projects.resources`:

```ts
export const Resources = z.object({
  teamSize: z.number().int().positive(),
  hoursPerWeekEach: z.number().positive(),
  deadlineWeeks: z.number().positive(),
  monthlyBudgetUsd: z.number().nonnegative(), // running cost of the finished app
  platforms: z.array(z.enum(['web', 'ios', 'android', 'desktop', 'other'])),
}).partial()
```

Every field is optional. What the user fills in becomes a `CONFIRMED` constraint card when the
project is created; what stays empty becomes a `MISSING` one in S2.
Don't confuse it with `budget_tokens` / `budget_usd`, which limit what *our* AI calls may cost.

## Card types

| Type | Key prefix | Created in | `data` |
|---|---|---|---|
| `problem` | P | S2 | – |
| `target_user` | U | S2 | – |
| `goal` | G | S2 | – |
| `metric` | M | S2 | – |
| `feature` | F | S2 | `priority` (set in S4), `reason`, `byUser` (the user chose the priority) |
| `constraint` | C | project creation (from `resources`), S2 | `category` |
| `assumption` | A | any | – |
| `risk` | R | any | – |
| `open_question` | Q | any | – |
| `differentiator` | D | S4 | `existsToday[]`, `unmetNeed[]`, `whyItMatters`, `forWhom`, `testableBy` |
| `out_of_scope` | X | S4 | – |
| `requirement` | FR | S5 | `story`, `priority`, `acceptanceCriteria[]`, `edgeCases[]` |
| `quality_requirement` | NFR | S5 | `category`, `target`, `howVerified` |
| `tech_choice` | TECH | S6 | `area`, `chosen`, `alternatives[]`, `reasons[]` |
| `component` | CMP | S6 | `kind`, `responsibilities[]` |
| `entity` | ENT | S6 | `fields[]`, `personalData`, `retention` |
| `endpoint` | API | S6 | `kind`, `method`, `path`, `auth`, `request`, `response`, `errors[]` |
| `screen` | SCR | S6 | `purpose`, `elements[]`, `states[]` |
| `milestone` | MS | S7 | `order`, `outcome` |
| `task` | TASK | S7 | `hours { low, likely, high }`, `doneWhen` |

Keys are assigned in the same transaction that creates the card (lock the project row, take the
next number) and are **never reused**, so "FR-3" in an old export, a judge finding or a chat
message always means the same requirement.

## Domain schemas

In `src/domain/schemas.ts` (existing, with the new lists) and `src/domain/card-data.ts` (new):

```ts
export const CardType = z.enum([
  'problem', 'target_user', 'goal', 'metric', 'feature', 'constraint', 'assumption', 'risk', 'open_question',
  'differentiator', 'out_of_scope', 'requirement', 'quality_requirement',
  'tech_choice', 'component', 'entity', 'endpoint', 'screen', 'milestone', 'task',
])
export const CardStatus = z.enum(['CONFIRMED', 'PROPOSED', 'MISSING', 'AMBIGUOUS', 'UNSUPPORTED', 'CONFLICT'])

export const Card = z.object({
  id: z.string(),
  key: z.string(),                       // 'FR-3'
  type: CardType,
  title: z.string(),
  body: z.string(),
  data: z.unknown().optional(),          // checked by parseCardData(type, data)
  status: CardStatus,
  stale: z.boolean().default(false),
  confidence: z.number().min(0).max(1).optional(),
  sourceIds: z.array(z.string()).default([]),
})

export const IssueKind = z.enum(['missing', 'ambiguous', 'conflict', 'unsupported', 'vague', 'over_scoped', 'uncovered'])

// card-data.ts
/** A statement about the outside world, with the checks that back it. No checks = not shown as a fact. */
export const Statement = z.object({ text: z.string(), checkIds: z.array(z.string()) })
export const Priority = z.enum(['must', 'should', 'could', 'not_now', 'undecided'])

export const CardData = {
  feature: z.object({ priority: Priority, reason: z.string().optional(), byUser: z.boolean().optional() }),
  constraint: z.object({ category: z.enum(['platform', 'team', 'deadline', 'budget', 'hosting', 'compliance', 'technology', 'integration', 'other']) }),
  differentiator: z.object({
    existsToday: z.array(Statement), unmetNeed: z.array(Statement),
    whyItMatters: z.string(), forWhom: z.string(), testableBy: z.string(),
  }),
  requirement: z.object({
    story: z.object({ role: z.string(), want: z.string(), benefit: z.string() }),
    priority: Priority,
    acceptanceCriteria: z.array(z.object({ given: z.string(), when: z.string(), then: z.string() })).min(1),
    edgeCases: z.array(z.string()),
  }),
  quality_requirement: z.object({
    category: z.enum(['performance', 'security', 'privacy', 'accessibility', 'reliability', 'scalability', 'usability', 'maintainability', 'compliance', 'cost']),
    target: z.string(),                  // a number or a checkable condition
    howVerified: z.string(),
  }),
  tech_choice: z.object({
    area: z.string(), chosen: z.string(),
    alternatives: z.array(z.object({ name: z.string(), whyNot: z.string() })),
    reasons: z.array(Statement),
  }),
  component: z.object({ kind: z.enum(['client', 'server', 'worker', 'database', 'external_service', 'other']), responsibilities: z.array(z.string()) }),
  entity: z.object({
    fields: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean(), notes: z.string() })),
    personalData: z.boolean(), retention: z.string(),
  }),
  endpoint: z.object({
    kind: z.enum(['http', 'webhook', 'job', 'command']), // not every app has an HTTP API
    method: z.string(), path: z.string(), auth: z.string(),
    request: z.string(), response: z.string(), errors: z.array(z.string()),
  }),
  screen: z.object({ purpose: z.string(), elements: z.array(z.string()), states: z.array(z.string()) }),
  milestone: z.object({ order: z.number().int(), outcome: z.string() }),
  task: z.object({ hours: z.object({ low: z.number(), likely: z.number(), high: z.number() }), doneWhen: z.string() }),
} as const

// patch.ts: what chat and the revision stage propose, and what code applies
export const PatchOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_card'), ref: z.string(), type: CardType, title: z.string(), body: z.string(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal('update_card'), cardId: z.string(), title: z.string().optional(), body: z.string().optional(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal('remove_card'), cardId: z.string() }),
  z.object({ op: z.literal('add_link'), from: z.string(), to: z.string(), relation: LinkRelation }), // a card id or an add_card ref
  z.object({ op: z.literal('remove_link'), linkId: z.string() }),
])
export const SpecPatch = z.object({ ops: z.array(PatchOp).min(1).max(20) })
```

The decision schemas (`DecisionRequest`, `DecisionAnswer`, `BatchDecisionRequest`, ...) do not
change. `JudgeId` becomes `['scope', 'requirements', 'design', 'evidence', 'readiness']`;
`Finding` and `JudgeReport` keep their shape.

## Links, traceability and staleness

`stale` means "something this depends on has changed; check it". It is separate from the status:
a `CONFIRMED` card can be stale.

| Relation | From → to | If this end changes, the other is stale |
|---|---|---|
| `addresses` | feature, differentiator → problem, goal | to → from |
| `serves` | feature → target_user | to → from |
| `measured_by` | goal → metric | from → to |
| `refines` | requirement, quality_requirement → feature, goal | to → from |
| `implemented_by` | requirement, quality_requirement → component, endpoint, screen, tech_choice | from → to |
| `uses` | component, endpoint, screen → entity, endpoint, component, tech_choice | to → from |
| `delivered_by` | requirement, quality_requirement → task | from → to |
| `depends_on` | any → any | to → from |
| `part_of` | task → milestone | neither |
| `conflicts_with` | any → any | neither |

`refines` + `implemented_by` + `delivered_by` form the **traceability chain**:
feature → requirement → design → task.

How it works (`src/domain/dependencies.ts`):

1. When a card changes, mark its **direct** dependents stale. Return the list, plus a count of
   everything further downstream ("12 more may be affected").
2. Refreshing a stale item re-runs its check or regenerates it. If its content did not change,
   clear the flag and stop. If it changed, mark *its* direct dependents stale. Changes therefore
   spread only as far as they have an effect; without this, one edited problem would mark the
   whole spec.
3. Non-card results follow the same idea: a changed task or constraint makes the latest
   `feasibility_reports` row stale; a changed `problem` or `target_user` makes `research_rows`
   stale; judge findings are out of date when one of their `targetCardIds` changed.
4. The UI shows a badge and "Refresh affected parts". S10 uses the same list to re-run only the
   checks and judges that are needed.

This keeps re-checking cheap and is a measurable contribution (cost compared with re-running
everything; see `06`, ablation A4).

## Card status rules

| Status | Meaning | Set by |
|---|---|---|
| `PROPOSED` | The system suggested it; the user hasn't confirmed it | System |
| `CONFIRMED` | The user accepted or wrote it | **User only** (an answer, an edit, or accepting a proposal) |
| `MISSING` | A required card has no content (e.g. no metric for a goal) | Completeness checks |
| `AMBIGUOUS` | Several readings are possible, or it can't be tested ("fast", "easy to use") | Ambiguity and vagueness checks |
| `UNSUPPORTED` | States something about the market or a technology without a verified source | Evidence checker |
| `CONFLICT` | Contradicts another card or a source, or exceeds the agreed scope | Conflict and scope checks, or a `CONTRADICTS` verdict |

- The system never sets `CONFIRMED`, and never edits or downgrades a `CONFIRMED` card. A failing
  check on such a card opens an `issue` and shows a warning; the user decides.
- Re-running a stage replaces the cards it created before, except the `CONFIRMED` ones.
- Every change is logged in the card's `history`, including the proposal it came from.

## Versions and diffs

- The user works on one **working version**. Snapshots are created after S8 (first full spec),
  before and after each revision round, and on final confirmation (`kind = 'final'`, read-only).
- Diff = structured diff of cards and links by stable id (added / removed / changed fields,
  including `data`) + a word-level text diff of each rendered section.
- Export renders a snapshot: Markdown (15 sections), JSON (full data), PDF.
- A judge report kept from an earlier round says so in `raw` (`carriedFrom`).
- `prose` holds the editor's wording. The renderer uses it for a card only while the card's text is
  still the one that was reworded and the card is not `CONFIRMED`.

## Spec sections ↔ data

| Spec section | Rendered from |
|---|---|
| 1. Summary | `projects.rephrasing` |
| 2. Problem, goals and success metrics | `problem`, `goal`, `metric` |
| 3. Target users | `target_user` |
| 4. Market and technology research | `research_rows` + `sources` (only verified cells as facts) |
| 5. Positioning and scope | chosen `differentiator` + its checks; `feature` by priority; `out_of_scope` |
| 6. Functional requirements | `requirement`, grouped by feature |
| 7. Quality requirements | `quality_requirement` |
| 8. Architecture and technology choices | `component`, `tech_choice` |
| 9. Data model | `entity` |
| 10. API and other interfaces | `endpoint` |
| 11. Screens and flows | `screen` |
| 12. Build plan and estimate | `milestone`, `task`, latest `feasibility_reports` |
| 13. Traceability matrix | `card_links` (`refines`, `implemented_by`, `delivered_by`) |
| 14. Risks, assumptions and open issues | `risk`, `assumption`, `constraint`, `open_question`, open `issues` |
| 15. Decision history | answered `decisions` + accepted and rejected `change_proposals`, oldest first |
