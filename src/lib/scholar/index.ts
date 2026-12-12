import { createHash } from 'node:crypto'
import { db } from '@/db/client'
import { Prisma } from '@/generated/prisma/client'
import { createScholar, type Scholar } from './client'
import type { HttpCache } from './http'

/** What the pipeline needs from the scholarly world. Tests replace it with a fake. */
export type ScholarPort = Pick<Scholar, 'search' | 'searchAll' | 'resolve' | 'enrich' | 'fetchText'>

/** Raw API answers in `source_cache` (rate limits and reproducibility, planning/02). Long keys are hashed to stay under the index limit. */
export const databaseHttpCache: HttpCache = {
  async get(key) {
    const row = await db().sourceCache.findUnique({ where: { key: cacheKey(key) } })
    const payload = row?.payload as { status: number; body: string; until: number } | undefined
    return payload && payload.until > Date.now() ? { status: payload.status, body: payload.body } : undefined
  },
  async set(key, value, ttlMs) {
    const payload = { ...value, until: Date.now() + ttlMs } as unknown as Prisma.InputJsonValue
    await db().sourceCache.upsert({
      where: { key: cacheKey(key) },
      create: { key: cacheKey(key), payload },
      update: { payload, fetchedAt: new Date() },
    })
  },
}

function cacheKey(key: string): string {
  return key.length <= 900 ? key : `sha1:${createHash('sha1').update(key).digest('hex')}`
}

const env = (name: string) => process.env[name]?.trim() || undefined

let current: ScholarPort | undefined

export function scholar(): ScholarPort {
  current ??= createScholar({
    fetch: (url, init) => fetch(url, init),
    cache: databaseHttpCache,
    config: {
      semanticScholarApiKey: env('SEMANTIC_SCHOLAR_API_KEY'),
      openAlexApiKey: env('OPENALEX_API_KEY'),
      openAlexEmail: env('OPENALEX_EMAIL'),
      crossrefMailto: env('CROSSREF_MAILTO'),
    },
  })
  return current
}

/** Tests swap in a fake with canned answers, so no test touches the network. */
export function setScholar(port: ScholarPort): void {
  current = port
}

export function resetScholar(): void {
  current = undefined
}
