import { Mastra } from '@mastra/core'
import { PostgresStore } from '@mastra/pg'
import { databaseUrl } from '@/db/url'
import { helloAgent } from './agents/hello'

export const mastra = new Mastra({
  agents: { hello: helloAgent },
  storage: new PostgresStore({
    id: 'mastra-storage',
    connectionString: databaseUrl(),
    schemaName: 'mastra', // keeps Mastra's tables out of Prisma's `public` schema
  }),
})
