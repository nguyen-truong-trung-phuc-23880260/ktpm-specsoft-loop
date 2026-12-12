import { Mastra } from '@mastra/core'
import type { MastraCompositeStore } from '@mastra/core/storage'
import { PostgresStore } from '@mastra/pg'
import { databaseUrl } from '@/db/url'
import { helloAgent } from './agents/hello'
import { simulatedUser } from './agents/simulated-user'
import { dummyStage } from './workflows/dummy-stage'

/**
 * A factory so tests can build a second instance on the same database to simulate a server
 * restart, or pass an in-memory store to run without a database.
 */
export function createMastra(options: { storage?: MastraCompositeStore } = {}) {
  return new Mastra({
    agents: { hello: helloAgent, simulatedUser },
    workflows: { dummyStage },
    storage:
      options.storage ??
      new PostgresStore({
        id: 'mastra-storage',
        connectionString: databaseUrl(),
        schemaName: 'mastra', // keeps Mastra's tables out of Prisma's `public` schema
      }),
  })
}
