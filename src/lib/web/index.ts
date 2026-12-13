import { createHash } from 'node:crypto'
import { db } from '@/db/client'
import type { PageHit, PageText } from '@/domain/web-page'
import { Prisma } from '@/generated/prisma/client'
import type { HttpCache } from './http'
import { createTavily } from './tavily'

/** What the research pipeline needs from the web. Tests replace it with a fake. */
export type WebPort = {
  /** A provider failure is reported in `notes`, not thrown. */
  search(query: string, options: { limit: number; signal?: AbortSignal }): Promise<{ hits: PageHit[]; notes: string[] }>
  /** `failed` lists pages that can't be read. A provider that can't be asked at all throws `ProviderError`. */
  readPages(urls: string[], options?: { signal?: AbortSignal }): Promise<{ pages: PageText[]; failed: { url: string; reason: string }[] }>
}

/** Raw API answers and page texts in `source_cache` (rate limits and reproducibility, planning/02). */
export const databaseHttpCache: HttpCache = {
  async get(key) {
    const row = await db().sourceCache.findUnique({ where: { key: cacheKey(key) } })
    const payload = row?.payload as { status: number; body: string; until: number } | undefined
    // An evaluation reads each page once: all variants see the same text, however long the run takes.
    const fresh = payload && (payload.until > Date.now() || !!process.env.WEB_CACHE_KEEP)
    return fresh ? { status: payload.status, body: payload.body } : undefined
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

/** Long keys are hashed to stay under the index limit. */
function cacheKey(key: string): string {
  return key.length <= 900 ? key : `sha1:${createHash('sha1').update(key).digest('hex')}`
}

let current: WebPort | undefined

export function web(): WebPort {
  current ??= createTavily({
    fetch: (url, init) => fetch(url, init),
    cache: databaseHttpCache,
    apiKey: process.env.TAVILY_API_KEY?.trim() || undefined,
  })
  return current
}

/** Tests swap in a fake with canned answers, so no test touches the network. */
export function setWeb(port: WebPort): void {
  current = port
}

export function resetWeb(): void {
  current = undefined
}
