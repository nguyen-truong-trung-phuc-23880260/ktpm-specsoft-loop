import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma/client'
import { databaseUrl } from './url'

// Reuse one client across Next.js hot reloads.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

export function db(): PrismaClient {
  globalForPrisma.prisma ??= new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl() }),
  })
  return globalForPrisma.prisma
}
