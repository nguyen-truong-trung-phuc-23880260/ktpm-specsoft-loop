import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { PaperMeta } from '@/domain/paper'
import { parseIdentifier } from '@/lib/scholar/client'
import { scholar } from '@/lib/scholar'

/**
 * Scholarly tools (planning/05-agents-tools-judges.md). They share the cache, rate limits and
 * fakes of `src/lib/scholar`; workflow steps call that library directly, these wrappers are for
 * agents and Mastra Studio.
 */

const SearchInput = z.object({
  query: z.string().min(2).describe('Keywords, synonyms or a method name'),
  limit: z.number().int().min(1).max(25).default(10),
})
const SearchOutput = z.object({ papers: z.array(PaperMeta) })

export const searchSemanticScholar = createTool({
  id: 'search_semantic_scholar',
  description: 'Search Semantic Scholar for papers. Returns ids, title, authors, year, venue, citations, abstract and an open-access link.',
  inputSchema: SearchInput,
  outputSchema: SearchOutput,
  execute: async ({ query, limit }, ctx) => ({ papers: await scholar().search.semanticScholar(query, limit, ctx?.abortSignal) }),
})

export const searchOpenAlex = createTool({
  id: 'search_openalex',
  description: 'Search OpenAlex for works. Returns venue type, citation count, retraction flag and open-access location.',
  inputSchema: SearchInput,
  outputSchema: SearchOutput,
  execute: async ({ query, limit }, ctx) => ({ papers: await scholar().search.openAlex(query, limit, ctx?.abortSignal) }),
})

export const searchArxiv = createTool({
  id: 'search_arxiv',
  description: 'Search arXiv for preprints, including very recent ones.',
  inputSchema: SearchInput,
  outputSchema: SearchOutput,
  execute: async ({ query, limit }, ctx) => ({ papers: await scholar().search.arxiv(query, limit, ctx?.abortSignal) }),
})

export const resolveIdentifier = createTool({
  id: 'resolve_identifier',
  description:
    'Prove that a reference exists. Resolves a DOI, arXiv id or link through Crossref, doi.org or arXiv and returns canonical metadata. ' +
    'ok=false with reason "not_found" means no registry knows it (treat the reference as fabricated); "unavailable" means the registry could not be reached (try again later).',
  inputSchema: z.object({ identifier: z.string().describe('A DOI, an arXiv id, or a doi.org / arxiv.org link') }),
  outputSchema: z.union([
    z.object({ ok: z.literal(true), paper: PaperMeta, via: z.string() }),
    z.object({ ok: z.literal(false), reason: z.enum(['invalid', 'not_found', 'unavailable']), message: z.string() }),
  ]),
  execute: async ({ identifier }, ctx) => scholar().resolve(parseIdentifier(identifier), ctx?.abortSignal),
})

export const fetchText = createTool({
  id: 'fetch_text',
  description: 'Get the text a quote is checked against: the abstract, plus the open-access full text when it can be downloaded.',
  inputSchema: z.object({ paper: PaperMeta }),
  outputSchema: z.object({ text: z.string(), fullText: z.boolean(), note: z.string().optional() }),
  execute: async ({ paper }, ctx) => scholar().fetchText(paper, ctx?.abortSignal),
})

export const scholarTools = { searchSemanticScholar, searchOpenAlex, searchArxiv, resolveIdentifier, fetchText }
