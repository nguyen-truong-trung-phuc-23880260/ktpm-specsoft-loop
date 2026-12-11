# 03. Data model

The spec is structured data. Markdown is a *rendering* of it (`render-spec.ts`), never the
source. All JSON columns are validated with the zod schemas below.

## Tables (Postgres, app-owned)

| Table | Key columns | Notes |
|---|---|---|
| `projects` | id, user_id, title, idea_text, status, current_version_id, budget_tokens, budget_usd, created_at | status: `draft` / `in_review` / `confirmed` |
| `spec_versions` | id, project_id, number, parent_version_id, kind (`working` / `snapshot` / `final`), created_by (`system` / `user`), summary, created_at | A **working** version is mutable; **snapshots** are immutable copies taken at milestones (after S8, after each revision round, final) |
| `cards` | id, version_id, type, title, body, status, stale, source_stage, confidence, generated_by (json), created_at, updated_at | One row per card per version. `type` ∈ CardType; `status` ∈ CardStatus |
| `card_links` | id, version_id, from_card_id, to_card_id, relation | e.g. claim `supported_by` evidence, contribution `verified_by` experiment, gap `motivated_by` source |
| `sources` | id, project_id, external_ids (json: doi, arxiv, s2, openalex), title, authors (json), year, venue, venue_type, is_peer_reviewed, citation_count, abstract, oa_url, retracted, credibility (json), fetched_at | Project-level; shared across versions |
| `source_cache` | key, payload (json), fetched_at | Raw API responses (rate limits, reproducibility) |
| `related_work_rows` | id, version_id, source_id, what_it_did, feedback_used, open_problem, evidence_quotes (json), relevance | The related-work matrix |
| `evidence_checks` | id, version_id, card_id, source_id, quote, quote_found, verdict, rationale, checker_model, created_at | Claim/statement ↔ source support checks |
| `issues` | id, version_id, card_id, kind (`missing` / `ambiguous` / `unsupported` / `conflict` / `exaggerated`), description, impact (1–3), status (`open` / `resolved` / `dismissed`) | Found by S2/S4/S5 checks and by judges |
| `decisions` | id, project_id, version_id, stage, run_id, request (json DecisionRequest), answer (json DecisionAnswer), decided_by (`user` / `auto` / `simulated-user`), created_at, answered_at | **Decision history** (spec section 14); pending decisions have `answer = null` |
| `experiments` | id, version_id, order, name, purpose, design (json) | Step 6 plan |
| `feasibility_reports` | id, version_id, inputs (json), estimates (json), verdict (`fits` / `tight` / `exceeds`), suggestions (json) | Step 7 |
| `judge_rounds` | id, version_id, round, started_at, finished_at | One per judging pass |
| `judge_reports` | id, round_id, judge, model, prompt_version, findings (json), scores (json), raw (json) | Step 9, one per judge |
| `judge_aggregates` | id, round_id, consensus (json), disagreements (json), agreement_stats (json) | Step 9 aggregation |
| `stage_runs` | id, project_id, version_id, stage, run_id, workflow_id, status, mode, started_at, finished_at, error | Links app state to Mastra runs |
| `usage_events` | id, project_id, stage, model, input_tokens, output_tokens, cost_usd, latency_ms, created_at | Cost/time tracking and evaluation |

## Domain schemas (zod, `src/domain/schemas.ts`)

```ts
import { z } from 'zod'

export const CardType = z.enum([
  'problem', 'research_question', 'gap_candidate', 'contribution', 'claim',
  'evidence', 'constraint', 'open_question', 'assumption', 'baseline', 'metric', 'dataset', 'risk',
])
export const CardStatus = z.enum(['CONFIRMED', 'PROPOSED', 'MISSING', 'AMBIGUOUS', 'UNSUPPORTED', 'CONFLICT'])

export const Card = z.object({
  id: z.string(),
  type: CardType,
  title: z.string(),
  body: z.string(),
  status: CardStatus,
  stale: z.boolean().default(false),
  confidence: z.number().min(0).max(1).optional(),
  sourceIds: z.array(z.string()).default([]),
})

export const ClaimEvidenceCard = z.object({
  claimCardId: z.string(),
  claim: z.string(),
  scope: z.string(),                    // what the claim covers: domains, models, data
  baselines: z.array(z.string()).min(1),
  metrics: z.array(z.string()).min(1),
  evidencePlan: z.string(),             // which experiment produces the evidence
  refutationCondition: z.string(),      // when would we consider the claim false
  experimentIds: z.array(z.string()),
})

export const EvidenceVerdict = z.enum(['SUPPORTS', 'PARTIAL', 'NOT_ENOUGH_INFO', 'CONTRADICTS'])

// Decision points (see 04-pipeline.md)
export const Option = z.object({
  id: z.string(),                       // 'A', 'B', ...
  title: z.string(),
  explanation: z.string(),
  example: z.string(),
  recommended: z.boolean().default(false),
})
export const DecisionRequest = z.object({
  decisionId: z.string(),
  stage: z.string(),
  question: z.string(),
  context: z.string(),
  options: z.array(Option).min(2),
  allowEdit: z.boolean().default(true),
  allowOther: z.boolean().default(true),
})
export const DecisionAnswer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('select'), optionId: z.string() }),
  z.object({ kind: z.literal('edit'), optionId: z.string(), text: z.string().min(1) }),
  z.object({ kind: z.literal('other'), text: z.string().min(1) }),
])
export const DecisionMode = z.enum(['human', 'auto', 'simulated'])

// Judges (see 05-agents-tools-judges.md)
export const JudgeId = z.enum(['gap', 'contribution', 'experiment', 'evidence', 'readiness'])
export const Finding = z.object({
  issue: z.string(),
  reason: z.string(),
  severity: z.enum(['MAJOR', 'MINOR', 'SUGGESTION']),
  suggestion: z.string(),
  targetCardIds: z.array(z.string()),
})
export const JudgeReport = z.object({
  judge: JudgeId,
  model: z.string(),
  findings: z.array(Finding),
  scores: z.record(z.string(), z.number().min(1).max(10)),
})
```

## Card status rules

| Status | Meaning | Set by |
|---|---|---|
| `PROPOSED` | System suggested it, user hasn't confirmed | System |
| `CONFIRMED` | User accepted or wrote it | **User only** (select/edit/other answer) |
| `MISSING` | Required card type absent (e.g. no baseline for a claim) | Completeness checker |
| `AMBIGUOUS` | Several readings possible (e.g. "hallucination" undefined) | Ambiguity detector |
| `UNSUPPORTED` | Statement/claim without a verified source or planned evidence | Evidence checker |
| `CONFLICT` | Contradicts another card or a source | Conflict detector / evidence checker (`CONTRADICTS`) |

Rules:
- The system never sets `CONFIRMED`. Editing a confirmed card keeps it `CONFIRMED` (user-authored).
- A verifier failing on a `CONFIRMED` card does **not** silently change it; it opens an `issue`
  and shows a warning badge, and the user decides (decision point).
- Every status change is logged (`card_events` table or JSON history on the card) to support
  the decision history and evaluation metrics.

## Dependencies and staleness (`src/domain/dependencies.ts`)

Stages produce artifacts that depend on earlier ones:

```
idea → rephrasing → cards(problem, RQ, …) → related work → gap → contributions/claims
     → experiments → feasibility → spec draft → judge round
```

Card-level links refine this: editing a claim makes stale only the experiments, feasibility and
judge findings linked to that claim. Implementation:

1. Maintain `card_links` and stage outputs with `derived_from` IDs.
2. On any user edit: walk the dependency graph forward, set `stale = true` on affected cards,
   rows and reports; record which **verifiers** and **judges** must re-run (e.g. editing a claim
   → re-run evidence check for that claim + Evidence, Contribution and Experiment judges).
3. The UI shows stale items with a badge and a "Refresh affected parts" action; the revision
   workflow (S10) uses the same list to re-run only what's needed.

This is what makes "re-run related verifiers" (Step 10) cheap and is a measurable contribution
(re-run cost vs. full re-run; see 06-evaluation.md).

## Versions and diffs

- The user works on one **working version**. Snapshots are created: after S8 (first full spec),
  before and after each revision round, and on final confirmation (`kind = 'final'`, read-only).
- Diff = structured diff of cards/links/experiments by stable ID (added / removed / changed
  fields) + text diff of rendered Markdown sections (jsdiff, word-level). Show both.
- Export renders a snapshot: Markdown (14 sections, see 01), JSON (full data), PDF.

## Spec sections ↔ data

| Spec section | Rendered from |
|---|---|
| Problem statement | `problem` cards |
| Research questions | `research_question` cards |
| Related-work matrix | `related_work_rows` + `sources` |
| Research gap | `gap_candidate` card (chosen) + its `motivated_by` links + evidence checks |
| Proposed approach | `contribution` cards + chosen direction decision |
| Expected contributions | `contribution` cards with verification method |
| Claim–evidence matrix | `ClaimEvidenceCard`s + `evidence_checks` |
| Experimental protocol | `experiments` |
| Baselines and metrics | `baseline`, `metric` cards / experiment designs |
| Ablation plan | ablation experiments |
| Compute budget | latest `feasibility_reports` |
| Risks and limitations | `risk` cards + judge findings accepted as limitations |
| Open issues | `issues` with status `open` + `open_question` cards |
| Decision history | `decisions` (answered), newest last |
