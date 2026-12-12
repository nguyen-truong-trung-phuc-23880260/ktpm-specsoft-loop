import { Mastra } from '@mastra/core'
import type { MastraCompositeStore } from '@mastra/core/storage'
import { PostgresStore } from '@mastra/pg'
import { databaseUrl } from '@/db/url'
import { helloAgent } from './agents/hello'
import { simulatedUser } from './agents/simulated-user'
import { ambiguityChecker } from './agents/ambiguity-checker'
import { decomposer } from './agents/decomposer'
import { rephraser } from './agents/rephraser'
import { dummyStage } from './workflows/dummy-stage'
import { s1Rephrase } from './workflows/s1-rephrase'
import { s2Decompose } from './workflows/s2-decompose'

/**
 * A factory so tests can build a second instance on the same database to simulate a server
 * restart, or pass an in-memory store to run without a database.
 */
export function createMastra(options: { storage?: MastraCompositeStore } = {}) {
  return new Mastra({
    agents: { hello: helloAgent, simulatedUser, rephraser, decomposer, ambiguityChecker },
    workflows: { dummyStage, s1Rephrase, s2Decompose },
    storage:
      options.storage ??
      new PostgresStore({
        id: 'mastra-storage',
        connectionString: databaseUrl(),
        schemaName: 'mastra', // keeps Mastra's tables out of Prisma's `public` schema
      }),
  })
}
