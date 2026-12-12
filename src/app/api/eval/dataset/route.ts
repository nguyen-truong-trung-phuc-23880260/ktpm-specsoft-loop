import { ensureUseCaseDataset } from '@/eval/dataset'
import { mastra } from '@/mastra'

/** Dev-only: creates (or reuses) the `use-cases-v1` Mastra dataset so it shows up in Studio. */
export async function POST() {
  if (process.env.NODE_ENV === 'production') return new Response(null, { status: 404 })
  try {
    return Response.json({ datasetId: await ensureUseCaseDataset(mastra) })
  } catch (error) {
    console.error(error)
    return Response.json({ error: 'Could not create the dataset; see the server log.' }, { status: 500 })
  }
}
