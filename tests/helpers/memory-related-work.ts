import { randomUUID } from 'node:crypto'
import { dedupePapers, paperKeys, type PaperMeta } from '@/domain/paper'
import type { ScholarPort } from '@/lib/scholar'
import type { MatrixRow, RelatedWorkStore, RowInput } from '@/related-work/store'

/** In-memory matrix, so S3 runs in tests without Postgres. */
export function memoryRelatedWork() {
  const rows: MatrixRow[] = []
  const store: RelatedWorkStore = {
    async saveRows(_projectId, versionId, input: RowInput[], options) {
      const keys = (p: PaperMeta) => paperKeys(p)
      const incoming = input.map((r) => keys(r.paper))
      for (let i = rows.length - 1; i >= 0; i--) {
        const sameKeys = keys(rows[i].source)
        const replaced = incoming.some((k) => k.some((x) => sameKeys.includes(x)))
        if (replaced || (options.replaceSystem && rows[i].addedBy === 'system')) rows.splice(i, 1)
      }
      const saved = dedupePapers(input.map((r) => r.paper)).flatMap((p) => {
        const r = input.find((x) => keys(x.paper).some((k) => keys(p).includes(k)))!
        const row: MatrixRow = {
          id: randomUUID(),
          versionId,
          source: { ...p, id: randomUUID(), credibility: r.credibility },
          relevance: r.relevance,
          addedBy: r.addedBy,
          cells: r.cells,
        }
        return [row]
      })
      rows.push(...saved)
      return saved
    },
    async listRows() {
      return [...rows]
    },
    async deleteRow(_v, id) {
      const i = rows.findIndex((r) => r.id === id)
      if (i >= 0) rows.splice(i, 1)
    },
  }
  return { store, rows }
}

export function paper(over: Partial<PaperMeta> & { title: string }): PaperMeta {
  return {
    externalIds: {},
    authors: ['Ada Lovelace'],
    year: 2023,
    venue: 'ICLR',
    venueType: 'conference',
    citationCount: 500,
    abstract: null,
    oaUrl: null,
    retracted: false,
    providers: ['openalex'],
    ...over,
  }
}

/** A scholar with canned answers. `known` maps a DOI to what the registry says; any other DOI does not exist. */
export function fakeScholar(options: {
  results: Record<string, PaperMeta[]>
  known: Record<string, PaperMeta>
  texts: Record<string, string>
  notes?: string[]
}) {
  const calls = { search: [] as string[], resolve: [] as string[] }
  const port: ScholarPort = {
    search: {} as ScholarPort['search'],
    async searchAll(query) {
      calls.search.push(query)
      return { papers: options.results[query] ?? [], notes: options.notes ?? [] }
    },
    async resolve(id) {
      const key = id.doi ?? id.arxiv ?? ''
      calls.resolve.push(key)
      const hit = options.known[key]
      return hit ? { ok: true, paper: hit, via: 'crossref' } : { ok: false, reason: 'not_found', message: `No registry knows ${key}.` }
    },
    async enrich(p) {
      return p
    },
    async fetchText(p) {
      const text = options.texts[p.externalIds.doi ?? p.title] ?? p.abstract ?? ''
      return { text, fullText: text.length > 800 }
    },
  }
  return { port, calls }
}
