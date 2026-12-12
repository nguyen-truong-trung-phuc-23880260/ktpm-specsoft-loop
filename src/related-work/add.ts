import { UnavailableError, UnprocessableError } from '@/db/repo/errors'
import { scholar } from '@/lib/scholar'
import { parseIdentifier } from '@/lib/scholar/client'
import { buildPaperRow, credibilityOf, emptyCells } from './pipeline'
import { relatedWork, type MatrixRow } from './store'

export type AddResult = { row: MatrixRow; note?: string }

/**
 * The user adds a paper by DOI, arXiv id or link. The reference must resolve at a registry first:
 * a DOI nobody knows is rejected (422), never stored. If the registry cannot be reached the answer
 * is 503, because that says nothing about the paper. The row is built exactly like a searched one.
 */
export async function addPaperByIdentifier(
  project: { id: string; ideaText: string },
  versionId: string,
  identifier: string,
  options: { signal?: AbortSignal } = {},
): Promise<AddResult> {
  const ids = parseIdentifier(identifier)
  const resolved = await scholar().resolve(ids, options.signal)
  if (!resolved.ok) {
    if (resolved.reason === 'unavailable') throw new UnavailableError(`${resolved.message} Try again in a moment.`)
    throw new UnprocessableError(
      resolved.reason === 'invalid'
        ? 'That is not a DOI or an arXiv id. Paste a DOI (10.xxxx/...), an arXiv id (2309.03409) or a link.'
        : `${resolved.message} A reference that no registry knows is not added.`,
    )
  }
  const paper = await scholar().enrich(resolved.paper, options.signal)
  const credibility = credibilityOf(paper)

  let built: Awaited<ReturnType<typeof buildPaperRow>> | undefined
  let note: string | undefined
  try {
    built = await buildPaperRow({ projectId: project.id, idea: project.ideaText, stage: 's3' }, paper, options)
    note = built.note
  } catch (error) {
    // The paper is real; failing to read it must not reject it. It is added with empty cells.
    note = `The paper was added, but reading it failed: ${error instanceof Error ? error.message : String(error)}`
  }

  const [row] = await relatedWork().saveRows(
    project.id,
    versionId,
    [{ paper, credibility, relevance: null, cells: built?.cells ?? emptyCells(), checks: built?.checks ?? [], addedBy: 'user' }],
    { replaceSystem: false },
  )
  return { row, note }
}
