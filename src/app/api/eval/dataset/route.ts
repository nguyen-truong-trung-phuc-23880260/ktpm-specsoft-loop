import { ensureCitationDataset, ensureUseCaseDataset } from '@/eval/dataset'
import { mastra } from '@/mastra'

/** Dev-only: creates (or reuses) a Mastra dataset so it shows up in Studio: `use-cases-v1`, or `citation-support-v1` with `?name=citation-support`. */
export async function POST(req: Request) {
  if (process.env.NODE_ENV === 'production') return new Response(null, { status: 404 })
  try {
    const which = new URL(req.url).searchParams.get('name')
    return Response.json({ datasetId: await (which === 'citation-support' ? ensureCitationDataset(mastra) : ensureUseCaseDataset(mastra)) })
  } catch (error) {
    console.error(error)
    return Response.json({ error: 'Could not create the dataset; see the server log.' }, { status: 500 })
  }
}
