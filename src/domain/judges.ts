import { z } from 'zod'
import { Finding, type JudgeId } from './schemas'

/** S9, the independent judges (planning/05-agents-tools-judges.md, "The five judges"). */

export const JUDGES: readonly JudgeId[] = ['scope', 'requirements', 'design', 'evidence', 'readiness']

export const JUDGE_NAMES: Record<JudgeId, string> = {
  scope: 'Scope',
  requirements: 'Requirements',
  design: 'Design',
  evidence: 'Evidence',
  readiness: 'Build readiness',
}

/** What each judge scores from 1 to 10. Judges that share a criterion can be compared on it. */
export const CRITERIA: Record<JudgeId, readonly string[]> = {
  scope: ['clarity', 'completeness'],
  requirements: ['clarity', 'completeness', 'consistency', 'testability'],
  design: ['completeness', 'consistency', 'feasibility'],
  evidence: ['support'],
  readiness: ['clarity', 'completeness', 'consistency', 'feasibility', 'testability'],
}

export const MAX_FINDINGS = 15

export const SEVERITIES = ['MAJOR', 'MINOR', 'SUGGESTION'] as const
export type Severity = (typeof SEVERITIES)[number]
const LEVEL: Record<Severity, number> = { SUGGESTION: 0, MINOR: 1, MAJOR: 2 }

/** What a judge is asked to reply with. Cards are named by their keys, which is what the spec shows. */
export function judgeOutput(judge: JudgeId) {
  return z.object({
    findings: z.array(
      z.object({
        issue: z.string(),
        reason: z.string(),
        severity: z.enum(SEVERITIES),
        suggestion: z.string(),
        cards: z.array(z.string()),
      }),
    ),
    scores: z.object(Object.fromEntries(CRITERIA[judge].map((c) => [c, z.number().min(1).max(10)]))),
  })
}
export type JudgeOutput = z.infer<ReturnType<typeof judgeOutput>>

export type JudgeFinding = z.infer<typeof Finding>

/** The findings as they are stored: keys become card ids, and keys that name no card are left out. */
export function tidyFindings(output: JudgeOutput, idByKey: Record<string, string>): JudgeFinding[] {
  return output.findings
    .filter((f) => f.issue.trim())
    .slice(0, MAX_FINDINGS)
    .map((f) => ({
      issue: f.issue.trim(),
      reason: f.reason.trim(),
      severity: f.severity,
      suggestion: f.suggestion.trim(),
      targetCardIds: [...new Set(f.cards.flatMap((c) => idByKey[c.trim().toUpperCase()] ?? []))],
    }))
}

/** One judge's finished report. */
export type JudgeResult = { judge: JudgeId; findings: JudgeFinding[]; scores: Record<string, number> }

export const ClusterFinding = Finding.extend({ judge: z.string() })
export const Cluster = z.object({
  id: z.string(),
  targetCardIds: z.array(z.string()),
  /** The highest severity in it. */
  severity: z.enum(SEVERITIES),
  judges: z.array(z.string()),
  findings: z.array(ClusterFinding),
})
export type Cluster = z.infer<typeof Cluster>

export const Disagreement = z.discriminatedUnion('kind', [
  /** A major finding about something no other judge raised. */
  z.object({ kind: z.literal('only_major'), cluster: Cluster }),
  /** The same point, rated two levels apart. */
  z.object({ kind: z.literal('severity_gap'), cluster: Cluster }),
  z.object({ kind: z.literal('score_spread'), criterion: z.string(), scores: z.record(z.string(), z.number()) }),
])
export type Disagreement = z.infer<typeof Disagreement>

export const AgreementStats = z.object({
  judges: z.number(),
  /** Cards both judges flagged ÷ cards either flagged; null when neither flagged a card. */
  pairwise: z.array(z.object({ a: z.string(), b: z.string(), agreement: z.number().nullable() })),
  spread: z.record(z.string(), z.object({ min: z.number(), max: z.number(), spread: z.number() })),
})
export type AgreementStats = z.infer<typeof AgreementStats>

export type Aggregate = {
  /** Points raised by at least two judges, the most severe first. */
  consensus: Cluster[]
  disagreements: Disagreement[]
  stats: AgreementStats
}

/** Scores this far apart on one criterion are a disagreement. */
export const WIDE_SPREAD = 4

const STOPWORDS = new Set(
  'the a an and or but of to in on for with without by is are be been was were it its this that these those not no does do has have had can could should would will may might must which what when where how there their they them than then so as at from into about any all each some more most other only also such one two add use using'.split(' '),
)

/** The words that say what a finding is about, roughly stemmed. */
function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
      .map((w) => w.replace(/(?:ing|ed|es|s)$/, '').replace(/e$/, ''))
      .filter((w) => w.length > 1),
  )
}

const shared = <T>(a: Set<T>, b: Set<T>) => [...a].filter((x) => b.has(x)).length

/** How alike two findings must be to count as one point. */
const SAME_POINT = 0.44

/**
 * How alike two findings of a round are. The words they share count more the rarer they are in the
 * round: every judge writes "appointment" about an appointment app, so it says nothing. Naming the
 * same cards adds to it; naming only different cards takes away.
 */
function similarity(findings: JudgeFinding[]) {
  const texts = new Map(findings.map((f) => [f, words(`${f.issue} ${f.reason} ${f.suggestion}`)]))
  const seen = new Map<string, number>()
  for (const set of texts.values()) for (const word of set) seen.set(word, (seen.get(word) ?? 0) + 1)
  const weight = (set: string[]) => set.reduce((sum, word) => sum + Math.log(1 + findings.length / seen.get(word)!) ** 2, 0)

  return (a: JudgeFinding, b: JudgeFinding): number => {
    const [x, y] = [texts.get(a)!, texts.get(b)!]
    const common = [...x].filter((word) => y.has(word))
    if (common.length < 2) return 0
    const cosine = weight(common) / Math.sqrt(weight([...x]) * weight([...y]))
    const [cardsA, cardsB] = [new Set(a.targetCardIds), new Set(b.targetCardIds)]
    const both = shared(cardsA, cardsB)
    const cards = both / (new Set([...cardsA, ...cardsB]).size || 1)
    return cosine * (cardsA.size && cardsB.size && !both ? 0.7 : 1) + 0.2 * cards
  }
}

/**
 * Joins the two most alike groups until none are alike enough. Two groups are only as alike as
 * their least alike members, so a chain of near matches cannot pull different points together.
 */
function group<T extends JudgeFinding>(findings: T[]): T[][] {
  const alike = similarity(findings)
  const groups = findings.map((f) => [f])
  for (;;) {
    let best: { score: number; i: number; j: number } | undefined
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const score = Math.min(...groups[i].flatMap((a) => groups[j].map((b) => alike(a, b))))
        if (score >= SAME_POINT && (!best || score > best.score)) best = { score, i, j }
      }
    }
    if (!best) return groups
    groups[best.i].push(...groups.splice(best.j, 1)[0])
  }
}

/** The groups that hold no point the user has already decided on, in whatever words it comes back. */
export function withoutSettled(clusters: Cluster[], settled: JudgeFinding[]): Cluster[] {
  if (!settled.length) return clusters
  const alike = similarity([...clusters.flatMap((c) => c.findings), ...settled])
  return clusters.filter((c) => !c.findings.some((f) => settled.some((s) => s.issue === f.issue || alike(f, s) >= SAME_POINT)))
}

const highest = (findings: { severity: Severity }[]) => findings.reduce<Severity>((top, f) => (LEVEL[f.severity] > LEVEL[top] ? f.severity : top), 'SUGGESTION')

/** Similar findings, grouped. Deterministic: the order the judges finished in does not matter. */
export function clusterFindings(reports: JudgeResult[]): Cluster[] {
  const all = [...reports]
    .sort((a, b) => JUDGES.indexOf(a.judge) - JUDGES.indexOf(b.judge))
    .flatMap((r) => r.findings.map((f) => ({ ...f, judge: r.judge })))
    .sort((a, b) => LEVEL[b.severity] - LEVEL[a.severity])

  return group(all).map((findings, i) => ({
    id: `c${i + 1}`,
    targetCardIds: [...new Set(findings.flatMap((f) => f.targetCardIds))],
    severity: highest(findings),
    judges: [...new Set(findings.map((f) => f.judge))],
    findings,
  }))
}

/** Consensus, disagreement and agreement statistics over the reports of one round. */
export function aggregateJudges(unordered: JudgeResult[]): Aggregate {
  const reports = [...unordered].sort((a, b) => JUDGES.indexOf(a.judge) - JUDGES.indexOf(b.judge))
  const clusters = clusterFindings(reports)
  const bySeverity = (a: Cluster, b: Cluster) => LEVEL[b.severity] - LEVEL[a.severity] || b.judges.length - a.judges.length
  const consensus = clusters.filter((c) => c.judges.length >= 2).sort(bySeverity)

  const disagreements: Disagreement[] = []
  for (const cluster of clusters) {
    const levels = cluster.findings.map((f) => LEVEL[f.severity])
    if (cluster.judges.length >= 2 && Math.max(...levels) - Math.min(...levels) >= 2) {
      disagreements.push({ kind: 'severity_gap', cluster })
    } else if (cluster.judges.length === 1 && cluster.severity === 'MAJOR' && reports.length > 1) {
      const othersSilent = !reports.some((r) => r.judge !== cluster.judges[0] && r.findings.some((f) => f.targetCardIds.some((id) => cluster.targetCardIds.includes(id))))
      if (othersSilent) disagreements.push({ kind: 'only_major', cluster })
    }
  }

  const spread: AgreementStats['spread'] = {}
  for (const criterion of [...new Set(reports.flatMap((r) => Object.keys(r.scores)))].sort()) {
    const scored = reports.filter((r) => criterion in r.scores)
    if (scored.length < 2) continue
    const values = scored.map((r) => r.scores[criterion])
    const [min, max] = [Math.min(...values), Math.max(...values)]
    spread[criterion] = { min, max, spread: max - min }
    if (max - min >= WIDE_SPREAD) disagreements.push({ kind: 'score_spread', criterion, scores: Object.fromEntries(scored.map((r) => [r.judge, r.scores[criterion]])) })
  }

  const flagged = reports.map((r) => ({ judge: r.judge, cards: new Set(r.findings.flatMap((f) => f.targetCardIds)) }))
  const pairwise = flagged.flatMap((a, i) =>
    flagged.slice(i + 1).map((b) => {
      const union = new Set([...a.cards, ...b.cards]).size
      return { a: a.judge, b: b.judge, agreement: union ? shared(a.cards, b.cards) / union : null }
    }),
  )

  return { consensus, disagreements, stats: { judges: reports.length, pairwise, spread } }
}
