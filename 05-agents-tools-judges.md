# 05. Agents, prompts, tools and judges

## Models (`src/config/models.ts`)

Keep every model ID here so experiments can swap them. IDs use Mastra's `provider/model`
router format; these appear in Mastra's current docs (Dec 2026). Confirm availability and
pricing for your accounts before relying on them.

```ts
export const MODELS = {
  generator: 'anthropic/claude-sonnet-5-5',   // rephrase, decompose, gap, claims, experiments, revisions
  fast: 'anthropic/claude-haiku-5-5',         // screening, extraction, simulated user, cheap checks
  verifier: 'anthropic/claude-sonnet-5-5',    // evidence support checks (NLI-style)
  judges: {
    gap: 'openai/gpt-6.2-sol',
    contribution: 'google/gemini-3.8-flash',
    experiment: 'anthropic/claude-opus-5-5',
    evidence: 'openai/gpt-6-luna',
    readiness: 'deepseek/deepseek-flash',
  },
} as const
```

Judges deliberately span several model families (bias reduction, see below). The generator
family should differ from most judges, so judges aren't grading their own family's writing.

## Agents

All agents are stateless and called with `structuredOutput: { schema }`; results are read from
`res.object`. Instructions live in `src/mastra/prompts/<agent>.md` (a required deliverable),
loaded at startup, with a `PROMPT_VERSION` recorded on every artifact.

| Agent | Stage | Output schema (summary) |
|---|---|---|
| `rephraser` | S1 | plainLanguage, components[], flow[], glossary[], assumptions[] |
| `decomposer` | S2 | cards[] (type, title, body, status, confidence) |
| `ambiguity-checker` | S2, S5 | issues[] (kind, cardId, question, whyItMatters, options[]) |
| `query-planner` | S3 | queries[] (text, forCardId, source hints) |
| `screener` | S3 | per paper: relevance 0–3, reason |
| `extractor` | S3 | matrix row cells, each with a supporting quote |
| `gap-finder` | S4 | gap candidates (structured, with source IDs) + direction options |
| `contribution-writer` | S5 | contributions[] with verification method |
| `claim-writer` | S5 | ClaimEvidenceCard[] |
| `experiment-designer` | S6 | experiments[] (type, steps, datasets, metrics, controls, budgets) |
| `feasibility-advisor` | S7 | explanation, scale-down options (params for the estimator) |
| `editor` | S8 | prose edits per section (IDs and citations preserved) |
| `judge-*` (5) | S9 | JudgeReport |
| `revision-planner` | S10 | decisions[] from judge findings |
| `patcher` | S10 | structured patches for cards/experiments |
| `simulated-user` | eval | DecisionAnswer given a hidden profile |

### Prompting rules (put in every prompt)
- Plain language; define terms the first time.
- Never state a fact about prior work without a `sourceId` and a quote from that source.
- Say "unknown" instead of guessing; produce a MISSING/AMBIGUOUS card or an issue.
- Options: 2–4, mutually exclusive, each with a one-paragraph explanation and a concrete
  example tied to the user's idea; mark at most one as `recommended` and say why.
- Keep IDs stable: when revising, return the same card IDs.

## Tools (`src/mastra/tools/`)

All tools use `createTool()` with zod input/output schemas, pass `ctx.abortSignal` to `fetch`,
cache responses in `source_cache`, and respect rate limits.

| Tool | API | Purpose |
|---|---|---|
| `search_semantic_scholar` | Semantic Scholar Graph API (`/graph/v1/paper/search`) | Search; returns paperId, externalIds (DOI, ArXiv), title, abstract, year, venue, citationCount, openAccessPdf |
| `search_openalex` | OpenAlex `/works?search=` | Search; venue type, peer-review signal, `is_retracted`, OA location |
| `search_arxiv` | arXiv API (`export.arxiv.org/api/query`, Atom) | Recent preprints |
| `resolve_identifier` | Crossref `/works/{doi}`, arXiv ID lookup, S2 paper lookup | Prove a reference exists; canonical metadata |
| `fetch_text` | Abstract from APIs; OA full text when available (PDF → text) | Text used for quote verification |
| `estimate_compute` | Local code | VRAM, GPU-hours, tokens, cost, wall time |

Check each API's current rate limits and key requirements at build time; add an API key for
Semantic Scholar if available.

## Citation and evidence checking (deliverable: "citation/evidence checking mechanism")

Three layers, all recorded in `evidence_checks`:

1. **Existence:** every source must resolve via `resolve_identifier`; metadata (title,
   first author, year) must match the cited reference (normalized fuzzy match). Unresolvable
   → rejected, never shown as a source.
2. **Quote grounding:** any statement "source S says X" must include a quote; the quote must be
   found in `fetch_text(S)` (normalize whitespace, case, hyphenation, Unicode; allow small
   edit distance). Not found → statement marked UNSUPPORTED.
3. **Support verdict:** `verifier` agent judges (claim, quote, surrounding passage) →
   `SUPPORTS | PARTIAL | NOT_ENOUGH_INFO | CONTRADICTS` with rationale. Only `SUPPORTS` counts
   as evidence; `CONTRADICTS` sets CONFLICT.

Extra warnings: source older than N years for a "current state" claim; preprint-only support
for a central claim; retracted source; claim supported only by the authors' own work.

## Compute estimator (`estimate_compute`, deterministic)

Inputs: model size (params), precision/quantization, context length, batch size, run type
(inference / LoRA / QLoRA / full fine-tune), number of candidates × rounds × samples, average
input/output tokens per call, API model pricing, GPU profile.

GPU profile (`config/gpu-profiles.ts`): RTX 3090 = 24 GB VRAM; plan with about 22 GB usable
(CUDA context and fragmentation). Measured throughput (tokens/s for 7B/8B at 4-bit and fp16)
goes in the profile and should be **calibrated** with a quick benchmark, not guessed.

Memory rules of thumb:
- Weights: params × bytes/param (fp16/bf16 = 2, int8 = 1, 4-bit ≈ 0.5–0.6 incl. overhead).
- KV cache: 2 × layers × kv_heads × head_dim × context_length × batch × bytes.
- Full fine-tune with Adam (mixed precision): ≈ 16 bytes/param + activations → infeasible on
  24 GB beyond ~1B params.
- LoRA/QLoRA: frozen base weights (fp16 or 4-bit) + small adapter params with optimizer states
  + activations (reduce with gradient checkpointing).
- Add a 10–20% safety margin. Verdict: `fits` (< 80% of usable), `tight` (80–100%), `exceeds`.

Time and cost:
- Local: total generated tokens ÷ measured tokens/s (+ prompt processing), per configuration.
- API: Σ calls × (input tokens × price_in + output tokens × price_out), from `config/pricing.ts`.
- Report per experiment and total; show the brief's example configuration as a preset
  (7–8B 4-bit, 5 seeds, 10 candidates × 10 rounds, dev 50, validation 300, top-5 full eval).

The advisor agent explains results and proposes reductions; each reduction is re-estimated by
the tool so numbers always come from code.

## The five judges

| Judge | Rubric focus | Extra inputs (rule-based results) | Re-run when these change |
|---|---|---|---|
| Gap | Is the gap supported by literature? Prior work vs limitation vs importance vs testability | Gap evidence checks | gap, related work |
| Contribution | New, clear, not exaggerated? Each has a verification method? | Exaggeration check results | contributions, claims |
| Experiment | Do experiments prove each claim? Fair baselines, ablations, held-out data, refutation conditions | Fairness checker results, claim↔experiment coverage | claims, experiments, feasibility |
| Evidence | Do citations support the attached statements? | All `evidence_checks` incl. failed quotes | any cited statement |
| Readiness | Originality, significance, soundness, clarity, reproducibility (1–10 each, with anchors) | None | always (final pass) |

Each judge returns `JudgeReport` (findings with issue / reason / severity MAJOR·MINOR·SUGGESTION
/ suggestion / targetCardIds; scores). Rubrics have **anchored scales** (what a 3, 6, 9 look
like) in their prompt files.

### Independence protocol
- Run in parallel via `.foreach(runJudge, { concurrency: 5 })`; each call builds its own agent
  with its own model and prompt; no shared memory; inputs contain no other judge's output.
- Present the spec in a neutral, deterministic rendering; strip system confidence scores and
  "recommended" labels (avoid anchoring).
- Optional: run each judge twice with shuffled section order and keep only findings that
  appear in both (self-consistency; reduces position bias and noise).

### Aggregation (`aggregateJudges`)
1. Embed or LLM-cluster findings into **issue clusters** (same target cards + similar issue).
2. **Consensus:** cluster raised by ≥ 2 judges. **Disagreement:** one judge MAJOR while others
   are silent on the same target, or severity differs by 2 levels, or score spread is large.
3. Agreement statistics for the report: pairwise agreement on flagged cards; spread of
   readiness scores per criterion; Krippendorff's alpha across repeated runs.
4. Output feeds S10 decisions: consensus first, then MAJOR disagreements (shown as "judges
   disagree" with both arguments), then grouped MINOR items.

### Judge bias reduction (a gradable contribution)
- Mixed model families + independence protocol (above).
- **Calibration set:** specs with seeded defects (overbroad claim, fake/mismatched citation,
  missing baseline, unfair budget, unsupported gap). Measure each judge's recall/precision on
  seeded defects and its leniency on clean specs; prefer the judge configuration with the best
  calibration. See 06-evaluation.md.
- Self-preference check: compare judge scores on specs written by its own family vs. others.
