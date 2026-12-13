import { Mastra } from '@mastra/core'
import type { MastraCompositeStore } from '@mastra/core/storage'
import { PostgresStore } from '@mastra/pg'
import { databaseUrl } from '@/db/url'
import { helloAgent } from './agents/hello'
import { simulatedUser } from './agents/simulated-user'
import { assistant } from './agents/assistant'
import { ambiguityChecker } from './agents/ambiguity-checker'
import { decomposer } from './agents/decomposer'
import { extractor } from './agents/extractor'
import { queryPlanner } from './agents/query-planner'
import { screener } from './agents/screener'
import { verifier } from './agents/verifier'
import { rephraser } from './agents/rephraser'
import { webTools } from './tools/web-tools'
import { opportunityFinder } from './agents/opportunity-finder'
import { requirementChecker } from './agents/requirement-checker'
import { requirementWriter } from './agents/requirement-writer'
import { scopePlanner } from './agents/scope-planner'
import { planAdvisor } from './agents/plan-advisor'
import { planner } from './agents/planner'
import { solutionDesigner } from './agents/solution-designer'
import { techAdvisor } from './agents/tech-advisor'
import { editor } from './agents/editor'
import { judges } from './agents/judges'
import { patcher, revisionPlanner } from './agents/revision'
import { dummyStage } from './workflows/dummy-stage'
import { s1Rephrase } from './workflows/s1-rephrase'
import { s2Decompose } from './workflows/s2-decompose'
import { s3Research } from './workflows/s3-research'
import { s4Scope } from './workflows/s4-scope'
import { s5Requirements } from './workflows/s5-requirements'
import { s6Design } from './workflows/s6-design'
import { s7Plan } from './workflows/s7-plan'
import { s8Assemble } from './workflows/s8-assemble'
import { s9Judges } from './workflows/s9-judges'
import { s10Revise } from './workflows/s10-revise'
import { baselineSingleShot } from './workflows/baselines/single-shot'
import { baselineResearch } from './workflows/baselines/research-pass'
import { pipelineVariants } from './workflows/baselines/full'
import { baselineWriter, developer, intentJudge, researchWriter, specExtractor } from './agents/evaluation'
import { scorers } from './scorers'

/**
 * A factory so tests can build a second instance on the same database to simulate a server
 * restart, or pass an in-memory store to run without a database.
 */
export function createMastra(options: { storage?: MastraCompositeStore } = {}) {
  return new Mastra({
    agents: { hello: helloAgent, simulatedUser, rephraser, decomposer, ambiguityChecker, queryPlanner, screener, extractor, verifier, assistant, opportunityFinder, scopePlanner, requirementWriter, requirementChecker, techAdvisor, solutionDesigner, planner, planAdvisor, editor, judgeScope: judges.scope, judgeRequirements: judges.requirements, judgeDesign: judges.design, judgeEvidence: judges.evidence, judgeReadiness: judges.readiness, revisionPlanner, patcher, baselineWriter, researchWriter, specExtractor, intentJudge, developer },
    workflows: { dummyStage, s1Rephrase, s2Decompose, s3Research, s4Scope, s5Requirements, s6Design, s7Plan, s8Assemble, s9Judges, s10Revise, baselineSingleShot, baselineResearch, ...pipelineVariants },
    scorers,
    tools: webTools,
    storage:
      options.storage ??
      new PostgresStore({
        id: 'mastra-storage',
        connectionString: databaseUrl(),
        schemaName: 'mastra', // keeps Mastra's tables out of Prisma's `public` schema
      }),
  })
}
