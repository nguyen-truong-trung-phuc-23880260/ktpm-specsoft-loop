import { randomUUID } from 'node:crypto'
import { planReplace, type ResearchCells } from '@/domain/research'
import { domainOf, type PageHit } from '@/domain/web-page'
import type { WebPort } from '@/lib/web'
import { ProviderError } from '@/lib/web/http'
import { sortRows, type ResearchRowView, type ResearchStore, type SourceView } from '@/research/store'

/** In-memory comparison table, so S3 runs in tests without Postgres. */
export function memoryResearch() {
  const rows: ResearchRowView[] = []
  const store: ResearchStore = {
    async saveRows(_projectId, versionId, input, options) {
      const plan = planReplace(
        rows.map((r) => ({ id: r.id, subjectName: r.subjectName, addedBy: r.addedBy, url: r.sources[0].url })),
        input.map((r) => ({ ...r, url: r.pages[0].url })),
        options.replaceSystem,
      )
      for (let i = rows.length - 1; i >= 0; i--) if (plan.drop.includes(rows[i].id)) rows.splice(i, 1)
      const added = plan.add.map((row): ResearchRowView => {
        const sources: SourceView[] = row.pages.map((p) => ({ ...p, id: randomUUID(), domain: domainOf(p.url), fetchedAt: new Date().toISOString() }))
        const cells = Object.fromEntries(Object.entries(row.cells).map(([k, c]) => [k, { ...c, sourceId: sources.find((s) => s.url === c.url)?.id }])) as ResearchCells
        const { subjectName, subjectKind, relevance, addedBy } = row
        return { id: randomUUID(), versionId, subjectName, subjectKind, relevance, addedBy, stale: false, primarySourceId: sources[0].id, sources, cells }
      })
      rows.push(...added)
      return added
    },
    async listRows() {
      return sortRows(rows)
    },
    async deleteRow(_versionId, rowId) {
      const i = rows.findIndex((r) => r.id === rowId)
      if (i >= 0) rows.splice(i, 1)
    },
  }
  return { store, rows }
}

export function hit(url: string, over: Partial<PageHit> = {}): PageHit {
  return { url, title: 'Page', snippet: 'An extract.', publishedAt: null, score: 0.5, ...over }
}

export type FakeWeb = {
  results: Record<string, PageHit[]>
  /** Pages that can be read, by address. Any other page fails. */
  pages: Record<string, { title?: string; text: string }>
  notes?: string[]
  /** The provider can't be asked at all. */
  down?: boolean
}

/** A web with canned answers, so no test touches the network. */
export function fakeWeb(web: FakeWeb) {
  const calls = { search: [] as string[], read: [] as string[] }
  const port: WebPort = {
    async search(query) {
      calls.search.push(query)
      return { hits: web.results[query] ?? [], notes: web.notes ?? [] }
    },
    async readPages(urls) {
      if (web.down) throw new ProviderError('api.tavily.com is unavailable (HTTP 503)', 'unavailable', 503)
      calls.read.push(...urls)
      return {
        pages: urls.flatMap((url) => (web.pages[url] ? [{ url, title: web.pages[url].title ?? '', text: web.pages[url].text }] : [])),
        failed: urls.filter((url) => !web.pages[url]).map((url) => ({ url, reason: 'Failed to fetch url' })),
      }
    },
  }
  return { port, calls }
}
