# 01. Requirements (English translation of the assignment)

Source: "ĐỒ ÁN: SPECSOFT LOOP" (Vietnamese). This is a faithful translation and
restructuring; nothing is added except clearly marked notes.

## Summary

**SpecSoft Loop: refining research ideas through evidence and confirmation loops.**

Build a website that helps a user turn a vague research idea into a clear, verifiable research
specification. The system:

1. rephrases the idea,
2. decomposes it into problem – gap – contribution – claim – evidence,
3. researches related work,
4. proposes options with explanations and examples for the user to confirm,
5. builds an experiment plan that fits the available resources.

The spec is then reviewed by **several independent judges** to detect weak gaps, over-broad
claims, unsuitable citations or insufficient experiments. **The user decides** what to revise
before confirming the final version.

Creativity is encouraged at every step, but **every improvement must be proven with data, a
verifier, or a comparison against a baseline**.

## 1. Why this matters

An initial research idea usually leaves open:

- What exactly is the research problem?
- How far has prior work gone?
- Does the research gap really exist?
- Where is the new contribution?
- Which claims need to be proven?
- Which experiments are enough to verify those claims?
- Is the plan feasible with the available resources?

If the initial specification is unclear, an AI or a research team may go in the wrong
direction, claim contributions that are too broad, or design unconvincing experiments.

The website moves the user through:

```
Vague idea → Clear research spec → Backed by sources → Experiment plan
          → Independent critique → Confirmed by the user
```

The system does **not** guarantee acceptance at AAAI, NeurIPS or ICML. It only assesses how
ready the idea is, against criteria such as **originality, significance, soundness, clarity
and reproducibility**.

(The original document includes illustrative screenshots; students do not need to copy them.)

## 2. Goals: the website must help the user to

1. Rephrase the research idea in plain language.
2. Split the idea into problem, research question, gap, contribution, claim and evidence.
3. Research related work from credible sources.
4. Detect content that is missing, ambiguous or not yet supported by evidence.
5. Offer options with explanations and examples.
6. Let the user choose, edit, or enter an "Other" option.
7. Build a step-by-step experiment plan.
8. Check feasibility with resources such as an **RTX 3090**.
9. Send the spec through several independent judges.
10. Let the user decide on revisions and confirm the final version.

## 3. Example input

> I want to build a method that automatically optimizes prompts over multiple rounds to reduce
> hallucination when an LLM extracts information from papers.

The system must **not** write a whole research proposal immediately. It must clarify, one by one:

- How is hallucination defined?
- What information does the extraction task extract?
- Which method optimizes the prompt?
- Which baselines are compared?
- Is the main contribution the algorithm or the verifier?
- Which data and metrics are used?

## 4. The process

### Step 1. Rephrase the idea

Rewrite the idea in simple language to check that the system understood the user.

*Example:* "The system will create multiple prompt versions, run them on the same set of papers,
detect errors and keep fixing the prompt. The goal is to reduce information the LLM produces
that the source paper does not support."

Then ask: **"Did I understand your idea correctly?"** The user can:
- Confirm.
- Edit.
- Ask for a different example.
- Enter their own interpretation.

*Creative options:* visualize the idea as a diagram, concept map, component list, or an
animation of the research flow.

### Step 2. Decompose the idea

Split the idea into small **cards**:

| Component | Example |
|---|---|
| Problem | Manual prompts can be unstable |
| Research question | Does multi-round optimization reduce unsupported claims? |
| Gap candidate | Current methods don't optimize directly at the claim–evidence level |
| Contribution | A prompt-optimization framework driven by evidence feedback |
| Claim | The method reduces unsupported claims |
| Evidence | Experimental results on held-out data |
| Constraint | Runs on an RTX 3090 |
| Open question | Optimize a single prompt or the whole pipeline? |

**Every card has a status:** `CONFIRMED`, `PROPOSED`, `MISSING`, `AMBIGUOUS`, `UNSUPPORTED`, `CONFLICT`.

*Creative options:* show cards as a graph; drag-and-drop to link claims to evidence; color by
status; propose extra card types suited to each domain.

### Step 3. Research related work

Generate search keywords, collect relevant papers and build a **comparison table**:

| Work | What it did | Feedback used | What still needs research |
|---|---|---|---|
| OPRO | LLM proposes new prompts from old prompts and scores | Aggregate score | No per-claim error analysis |
| PromptBreeder | Evolves prompts and mutation prompts | Fitness | Can need many model calls |
| TextGrad | Uses textual feedback | LLM feedback | Judge may be biased |
| DSPy | Optimizes multiple modules in a pipeline | Downstream metric | Needs a clearly defined metric |

**Every statement must link to a specific source.**

*Creative options:* citation graph; research timeline; similarity map between papers; a
source-reliability score; warnings when a source is too old or doesn't directly support the claim.

### Step 4. Propose the research gap

A gap must **not** be produced as: "I haven't seen an identical paper, so this is a gap."
The system must make explicit:

- What prior work achieved.
- What limitation remains.
- Why that limitation matters.
- Which experiment could test it.

*Example gap candidate:* "Current prompt-optimization methods may use an aggregate score or
textual feedback. It is unclear whether splitting the output into individual claims, checking
evidence independently, and using claim-level errors as feedback reduces unsupported claims
within the same inference budget."

The user chooses:
- **A. Focus on the prompt-optimization algorithm**: novelty in mutation, selection or search.
- **B. Focus on a claim–evidence verifier**: novelty in how hallucination is checked.
- **C. Focus on human-in-the-loop**: novelty in how the user confirms and steers the process.
- **D. Combination**: one main contribution plus secondary ones.
- **E. Other**: the user enters their own direction.

*Creative options:* new ways to find gaps are allowed, **but the gap must be proven with
literature, not only the LLM's subjective judgment.**

### Step 5. Build contributions and claims

*Example clear contributions:*
- A multi-round prompt-optimization framework using claim-level evidence feedback.
- A verifier distinguishing claims that are supported, lack evidence, or contradict evidence.
- An experiment comparing scalar feedback, textual feedback and claim-level feedback.
- A configuration runnable on a limited GPU or API budget.

**Claim–Evidence Card** (example):
- **Claim:** The method reduces unsupported claims.
- **Baselines:** Human prompt, self-refine, OPRO-style optimizer.
- **Metric:** Unsupported claim rate.
- **Evidence:** Results on validation and hidden test sets.
- **Refutation condition:** No stable improvement, or a significant drop in coverage.

*Creative options:* contributions about methods, evaluators, a new dataset/benchmark, a new
visualization, new insights from the optimization process. **Every contribution must have a
way to be verified.**

### Step 6. Design experiments

Generate a step-by-step experiment plan. Example:

- **Experiment 1: baseline comparison.** Human-written prompt; self-refine; random mutation;
  OPRO-style optimization; proposed method. All methods must use the same **model, dataset,
  token budget, number of LLM calls and run conditions**.
- **Experiment 2: quality evaluation.** Metrics may include claim precision and recall,
  evidence support rate, unsupported claim rate, contradiction rate, token cost, latency,
  JSON validity.
- **Experiment 3: ablation.** Remove in turn: claim decomposition, evidence verifier, textual
  feedback, candidate diversity, user confirmation.
- **Experiment 4: generalization.** Test the final prompt on data not used during optimization,
  other paper types, other domains, other models if budget allows.

*Creative options:* visual error analysis, quality–cost Pareto frontier, early stopping,
behavioral clustering, active selection of the most promising candidates.

### Step 7. Check feasibility

The system must estimate: model used, VRAM, number of candidates, number of rounds, number of
evaluation samples, token or API cost, experiment time.

*Example configuration:* Model 7B–8B 4-bit; 5 seed prompts; 10 candidates per round; 10 rounds;
dev set 50 samples; validation set 300 samples; top 5 candidates fully evaluated.

The system may propose scaling down if the plan exceeds an RTX 3090.

*Creative options:* GPU estimator, cost simulator, evaluation cascade, dashboard of actual time
and cost.

### Step 8. Produce the research spec

The draft spec contains:
1. Problem statement
2. Research questions
3. Related-work matrix
4. Research gap
5. Proposed approach
6. Expected contributions
7. Claim–evidence matrix
8. Experimental protocol
9. Baselines and metrics
10. Ablation plan
11. Compute budget
12. Risks and limitations
13. Open issues
14. Decision history

### Step 9. Independent judges

| Judge | Checks |
|---|---|
| 1. Research Gap Judge | Is the gap actually supported by the literature? |
| 2. Contribution Judge | Is the contribution new, clear, not exaggerated? |
| 3. Experiment Judge | Are the experiments enough to prove the claims? |
| 4. Evidence Judge | Do citations really support the content they're attached to? |
| 5. Conference Readiness Judge | Originality, significance, soundness, clarity, reproducibility |

Judges may use different LLMs; the same LLM with independent context and prompts; or
rule-based verifiers combined with LLM judges. **Judges must evaluate independently before
seeing each other's comments.**

*Example finding:* **Issue:** the generalization claim is too broad. **Reason:** experiments use
only scientific papers. **Severity:** MAJOR. **Suggestion:** narrow the claim or add domains.

### Step 10. The user decides on revisions

The system aggregates the judges' opinions and offers choices. Example:

> The current claim says the method works across many domains, but the experiments cover only
> one domain. How do you want to handle this?
> - **A. Narrow the claim**: only claim results on scientific papers.
> - **B. Extend the experiments**: add finance or real-estate domains.
> - **C. Turn it into a research question**: don't claim generalization before there is evidence.
> - **D. Other**: user enters their own direction.

After the user chooses:

```
Edit spec → Show what changed → Re-run related verifiers → Judges re-check → User confirms final version
```

## 5. Mandatory features

1. Enter a research idea.
2. Rephrase the idea.
3. Decompose into problem, gap, claim, contribution and evidence.
4. Search for and manage sources.
5. Build the related-work table.
6. Detect ambiguity and conflicts.
7. Generate options with explanations, examples and Other.
8. Store user decisions.
9. Generate the experiment plan.
10. Estimate resources.
11. Generate the research spec.
12. Run multiple independent judges.
13. Summarize points of agreement and disagreement.
14. Let the user decide on revisions.
15. Manage versions and show diffs.
16. Export the final spec.

## 6. Deliverables

- A working website.
- Source code.
- Architecture documentation.
- A dataset or set of test use cases.
- The prompts of the generator and of each judge.
- The citation/evidence checking mechanism.
- **At least two baselines.**
- A system evaluation report.
- A demo video.
- One complete research spec produced by the system.

**Graded highly:** proposing a new mechanism and proving it helps to:
- reduce claims without evidence,
- detect gaps better,
- reduce unnecessary questions,
- reduce judge bias,
- produce a more complete experiment plan,
- reduce the time or cost of completing a spec.

## 7. Creative directions (all optional)

How the spec is decomposed; how sources are found and assessed; how gaps are detected; how
options are generated for the user; how judge disagreement is measured; how claim–evidence is
visualized; how the number of confirmation questions is optimized; how experiment resources are
estimated; how wrong citations are prevented; how exaggerated claims are detected.

**Every improvement must answer:** what problem does it solve, how was it tested, and is the
result better than the baseline?
