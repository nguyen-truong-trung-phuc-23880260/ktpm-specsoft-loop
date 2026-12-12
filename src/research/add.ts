import { UnavailableError, UnprocessableError } from '@/db/repo/errors'
import { emptyCells, isCategoryName, mentionsSubject } from '@/domain/research'
import { classifyPage, domainOf, isAllowedUrl, normalizeUrl, trustOf, type PageText } from '@/domain/web-page'
import { web } from '@/lib/web'
import { ProviderError } from '@/lib/web/http'
import { buildRow, screenPages } from './pipeline'
import { research, type ResearchRowView } from './store'

export type AddResult = { row: ResearchRowView; note?: string }

/** Only public web addresses; "example.com/pricing" means https. */
function cleanLink(input: string): string {
  const trimmed = input.trim()
  const url = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!isAllowedUrl(url)) throw new UnprocessableError('That is not a public web address. Paste a link that starts with http:// or https://.')
  return normalizeUrl(url)
}

/** The page is read by the provider, never fetched by our server. An outage is never reported as a bad link. */
async function readPage(url: string, signal?: AbortSignal): Promise<PageText> {
  try {
    const { pages, failed } = await web().readPages([url], { signal })
    if (pages[0]) return pages[0]
    throw new UnprocessableError(`That page can't be read, so it is not added. ${failed[0]?.reason ?? ''}`.trim())
  } catch (error) {
    if (error instanceof ProviderError) throw new UnavailableError(`Pages can't be read right now: ${error.message}. Try again later.`)
    throw error
  }
}

/** The user adds a product or technology by link. Same reading, extraction and checks as a searched one. */
export async function addByLink(
  project: { id: string; ideaText: string },
  versionId: string,
  input: { url: string; name?: string },
  options: { signal?: AbortSignal } = {},
): Promise<AddResult> {
  const url = cleanLink(input.url)
  const page = await readPage(url, options.signal)
  const ctx = { projectId: project.id, stage: 's3' }

  let screened: Awaited<ReturnType<typeof screenPages>>['results'][number] | undefined
  try {
    const out = await screenPages({ ...ctx, brief: `The user's idea:\n${project.ideaText}` }, [{ id: 'w1', url, title: page.title, snippet: page.text }])
    screened = out.results[0]
  } catch (error) {
    console.error('Could not screen an added page:', error)
  }
  const suggested = screened?.subjectName.trim()
  const name = input.name?.trim() || (suggested && !isCategoryName(suggested, [project.ideaText]) ? suggested : domainOf(url).split('.')[0])
  const kind = screened?.subjectKind ?? 'product'
  if (!mentionsSubject(`${page.title}\n${page.text}`, name)) {
    throw new UnprocessableError(`The page never mentions "${name}", so it is not added. Give the name as the page writes it.`)
  }

  const pageKind = classifyPage({ url, title: page.title }, { name })
  const source = { url, title: page.title || url, pageKind, publishedAt: null, trust: trustOf({ pageKind, publishedAt: null }, new Date()) }
  let built: Awaited<ReturnType<typeof buildRow>> = { cells: emptyCells(), checks: [] }
  let note: string | undefined
  try {
    built = await buildRow({ ...ctx, idea: project.ideaText }, { name, kind, pages: [{ url, title: source.title, pageKind, text: page.text }] })
  } catch (error) {
    // The page is real; failing to fill its cells must not reject it.
    note = `The page was added, but reading it failed: ${error instanceof Error ? error.message : String(error)}`
  }

  const [row] = await research().saveRows(
    project.id,
    versionId,
    [{ subjectName: name, subjectKind: kind, relevance: null, addedBy: 'user', pages: [source], cells: built.cells, checks: built.checks }],
    { replaceSystem: false },
  )
  return { row, note }
}
