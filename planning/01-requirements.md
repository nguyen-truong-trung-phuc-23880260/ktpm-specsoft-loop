# 01. Requirements

## Summary

**SpecSoft Loop: refining app ideas into buildable specifications, through questions, evidence
and confirmation loops.**

Build a website that helps a user turn a rough app idea into a clear specification that a
development team, or an AI coding agent, can build from. The system:

1. rephrases the idea,
2. splits it into small cards (problem, users, goals, features, constraints, ...),
3. researches existing products and candidate technologies,
4. proposes options with explanations and examples for the user to choose from,
5. writes testable requirements, a technical design and a build plan that fits the user's
   resources.

**Several independent judges** then review the spec for vague requirements, missing pieces,
unsupported statements and unbuildable plans. **The user decides** what to change before
confirming the final version. An **AI chat** is available beside every step: the user can ask
questions, discuss options and request changes.

Creativity is encouraged at every step, but **every improvement must be proven with data, a
verifier, or a comparison against a baseline**.

## 1. Why this matters

A first app idea usually leaves open:

- Who is it for, and what problem does it solve for them?
- What do existing products already do? Why would anyone use this one?
- What belongs in the first version, and what does not?
- How do we know that a feature is finished and correct?
- Which data, screens, APIs and technologies are needed?
- Can this team build it in the time and budget they have?

If the specification is unclear, a team or an AI coding agent fills the holes with guesses and
builds the wrong thing. The website moves the user through:

```
Rough idea → Clear scope → Checked against the market → Testable requirements → Design and plan
          → Independent critique → Confirmed by the user
```

The system does **not** guarantee commercial success. It assesses how ready the specification is
to build from: **clarity, completeness, consistency, feasibility and testability**.

## 2. Goals: the website must help the user to

1. Rephrase the app idea in plain language.
2. Split the idea into problem, target users, goals, features, metrics, constraints and open questions.
3. Research existing products and technologies from real web pages.
4. Detect content that is missing, ambiguous, contradictory or not supported by evidence.
5. Choose from options with explanations and examples, or edit, or enter an "Other" answer.
6. Decide the scope of the first version (MVP, the smallest version worth releasing).
7. Get testable requirements, a technical design and a step-by-step build plan.
8. Check feasibility against their team, deadline and budget.
9. Send the spec through several independent judges.
10. Decide on revisions and confirm the final version.
11. At any point, chat with an assistant that knows the current spec and can propose changes.

## 3. Example input (the running example in all these documents)

> I want to build an app that helps small clinics reduce missed appointments.

The system must **not** write a whole specification immediately. It must clarify, one by one:

- What counts as a missed appointment? Is a late cancellation one?
- Who uses the app: the receptionist, the patient, or both?
- How do reminders reach patients: SMS, email, a phone app?
- Does the clinic already have a booking system that this must connect to?
- Which patient data may be stored, and which rules apply?
- How will we know that it works? What reduction, measured over which period?

## 4. The process

### Step 1. Rephrase the idea

Rewrite the idea in simple language to check that the system understood the user.

*Example:* "The app keeps a clinic's appointment list and sends each patient a reminder before
their visit. Patients can confirm or cancel with one tap, so the receptionist can offer a freed
slot to someone else. Success means fewer empty slots."

Then ask: **"Did I understand your idea correctly?"** The user can confirm, edit, ask for a
different rephrasing or example, or enter their own interpretation.

*Creative options:* a concept map, a user-journey sketch, an animation of the main flow.

### Step 2. Split the idea into cards

| Card type | Example |
|---|---|
| Problem | Empty slots cost small clinics time and income |
| Target user | Receptionist at a clinic with 1 to 5 doctors |
| Goal | Fewer appointments are missed without notice |
| Metric | Share of appointments missed without notice, per month |
| Feature | Automatic reminder before each appointment |
| Constraint | Two developers, 10 weeks, hosting under $50 a month |
| Open question | Must it connect to the clinic's current booking system? |

**Every card has a status:** `CONFIRMED`, `PROPOSED`, `MISSING`, `AMBIGUOUS`, `UNSUPPORTED`, `CONFLICT`.

*Creative options:* show cards as a graph; drag to link a feature to the problem it addresses;
colour by status; extra card types for a domain.

### Step 3. Research existing products and technologies

Generate searches, read real web pages and build a **comparison table** (illustrative rows):

| Name | Kind | What it does | Who it is for | Price or licence | Known limits |
|---|---|---|---|---|---|
| Product A | product | Sends SMS reminders from its own calendar | Dental practices | From $X a month | Reviewers say it cannot import an existing calendar |
| Service B | technology | API for sending SMS | Developers | $Y per message | Sender registration needed in some countries |

**Every statement must link to a specific page and quote it.**

*Creative options:* a feature-by-product grid, a positioning map, a source-reliability score,
warnings when a page is old or is written by a competitor.

### Step 4. Choose the opportunity and the scope

A reason to build this must **not** be produced as: "I haven't seen an identical app, so nobody
does this." The system must make explicit:

- What existing products already do.
- What need stays unmet, and for whom.
- Why that matters.
- How to test it cheaply before building (an interview, a landing page, a prototype).

The user chooses a direction. The options are written for the idea; for the running example:

- **A. A missing capability**: do something existing products do not.
- **B. A neglected group**: serve very small clinics that existing products ignore.
- **C. Simpler or cheaper**: do less, with much less setup.
- **D. Own use or learning**: an internal tool or a course project; it does not have to beat the market.
- **E. Other**: the user enters their own direction.

Then the user decides, feature by feature, what is in the first version (must / should / could /
not now). What is left out is written down as a **non-goal**.

*Creative options:* new ways to find opportunities are allowed, **but an unmet need must be
backed by a source, not only by the LLM's opinion.**

### Step 5. Write requirements

Each feature in scope becomes functional requirements:

- **FR-1. Send a reminder.** As a receptionist, I want patients to be reminded automatically, so
  that I do not have to call them.
- **Priority:** must.
- **Acceptance criteria:** *Given* an appointment tomorrow at 10:00 with a valid phone number,
  *when* it is 24 hours before the appointment, *then* the patient receives one reminder with the
  date, time and clinic name.
- **Edge cases:** the appointment is created less than 24 hours ahead; the number is invalid.

Quality requirements need a **target and a way to check it**: not "reminders are reliable" but
"at least 99% of reminders are handed to the SMS provider within 5 minutes of their due time,
checked from the send log".

**Every requirement must have a way to be verified.**

### Step 6. Design the solution

Generate a technical design that covers the requirements: technology choices with the
alternatives that were rejected and why, components, data model, API, and screens. Every "must"
requirement must be traceable to the parts that implement it.

*Creative options:* generated diagrams, clickable wireframes, a threat checklist.

### Step 7. Plan the build and check feasibility

Break the work into milestones and tasks, then compute (with code, not with an LLM): total
effort with its uncertainty, calendar time for this team, and running cost per month. Compare
with the user's constraints. If the plan does not fit, propose ways to shrink it, each
re-estimated.

*Example configuration:* 2 people, 15 hours a week each, 10 weeks, $50 a month for hosting and SMS.

### Step 8. Produce the application specification

1. Summary (the idea in plain language, glossary)
2. Problem, goals and success metrics
3. Target users
4. Market and technology research
5. Positioning and scope (including non-goals)
6. Functional requirements with acceptance criteria
7. Quality requirements
8. Architecture and technology choices
9. Data model
10. API and other interfaces
11. Screens and flows
12. Build plan and estimate
13. Traceability matrix (requirement → design → task)
14. Risks, assumptions and open issues
15. Decision history

### Step 9. Independent judges

| Judge | Checks |
|---|---|
| 1. Scope | Is the problem clear? Does the first version serve the goals? Is the opportunity supported? |
| 2. Requirements | Are requirements testable, unambiguous, complete and free of contradictions? |
| 3. Design | Does the design cover every "must" requirement? Is it coherent, safe and not over-built? |
| 4. Evidence | Do the quoted pages really support the statements they are attached to? |
| 5. Build Readiness | Clarity, completeness, consistency, feasibility, testability |

Judges may use different LLMs; the same LLM with independent context and prompts; or rule-based
checks combined with LLM judges. **Judges must evaluate independently before seeing each other's
comments.**

*Example finding:* **Issue:** the spec promises offline use, but every screen needs the server.
**Reason:** no component stores data on the device. **Severity:** MAJOR. **Suggestion:** drop the
promise or add local storage and sync.

### Step 10. The user decides on revisions

The system combines the judges' opinions and offers choices. Example:

> The spec says the receptionist can work offline, but the design needs the server for every
> screen. How do you want to handle this?
> - **A. Narrow the requirement**: offline shows today's list, read-only.
> - **B. Extend the design**: add local storage and sync, with the extra effort shown.
> - **C. Postpone it**: move offline use to a later version and list it as a non-goal.
> - **D. Other**: the user enters their own direction.

After the user chooses:

```
Edit spec → Show what changed → Re-run related checks → Judges re-check → User confirms final version
```

### At any step: the AI chat

Chat sits beside the workflow. It does not replace the steps or the decision forms.

- The user can ask about the spec, a card, an option or a finding, and get an answer based on the
  current spec and the saved research.
- The user can ask for a change in their own words ("make reminders also work by email"). The
  assistant answers with a **proposed change** shown as a before/after. Nothing changes until the
  user accepts it.
- While a question is waiting, the assistant can help the user answer it and fill in a draft
  answer. The user still submits it.
- The assistant never confirms a card, never answers a decision itself, and states facts about
  other products only from the saved, quoted research.

## 5. Mandatory features

1. Enter an app idea and the available resources.
2. Rephrase the idea.
3. Split it into cards with statuses.
4. Search for and manage sources (web pages).
5. Build the comparison table of products and technologies.
6. Detect ambiguity, gaps and conflicts.
7. Generate options with explanations, examples and Other.
8. Store user decisions.
9. Generate requirements with acceptance criteria, and a technical design.
10. Generate the build plan and estimate effort, time and cost.
11. Generate the application spec.
12. Run multiple independent judges.
13. Summarize where judges agree and disagree.
14. Let the user decide on revisions.
15. Manage versions and show diffs.
16. Export the final spec.
17. Chat with an assistant that can propose changes to the spec.

## 6. Deliverables

- A working website and its source code.
- Architecture documentation.
- A dataset or set of test use cases.
- The prompts of the generators and of each judge.
- The evidence-checking mechanism.
- **At least two baselines.**
- A system evaluation report.
- A demo video.
- One complete application spec produced by the system.

**Graded highly:** proposing a new mechanism and proving that it helps to:

- reduce statements without evidence,
- find a better-supported opportunity and scope,
- reduce unnecessary questions,
- reduce judge bias,
- produce more complete and testable requirements, designs and plans,
- reduce the time or cost of completing a spec.

**Every improvement must answer:** what problem does it solve, how was it tested, and is the
result better than the baseline?
