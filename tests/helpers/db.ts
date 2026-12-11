import { db } from '@/db/client'

/** True when Postgres is reachable, so DB integration tests can skip in CI (no database there). */
export async function dbAvailable(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false
  try {
    await db().$queryRaw`SELECT 1`
    await db().project.count() // migrations applied?
    return true
  } catch {
    return false
  }
}
