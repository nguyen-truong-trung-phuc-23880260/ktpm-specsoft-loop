import { connection } from 'next/server'
import { db } from '@/db/client'
import { mastra } from '@/mastra'

/** GET /api/health: checks that both Prisma and Mastra storage reach Postgres. */
export async function GET() {
  await connection() // run per request, never prerender

  try {
    await db().$queryRaw`SELECT 1`
    const workflows = await mastra.getStorage()?.getStore('workflows')
    await workflows?.listWorkflowRuns({ perPage: 1, page: 0 })
    return Response.json({ ok: true })
  } catch (error) {
    console.error(error)
    return Response.json({ ok: false }, { status: 503 })
  }
}
