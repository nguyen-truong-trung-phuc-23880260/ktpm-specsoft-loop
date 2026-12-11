import { mastra } from '@/mastra'

/** Dev-only smoke test: POST /api/hello calls the hello-world agent. */
export async function POST() {
  // Unauthenticated and spends model tokens, so never expose it in production.
  if (process.env.NODE_ENV === 'production') return new Response(null, { status: 404 })

  try {
    const res = await mastra.getAgent('hello').generate('Say hello.')
    return Response.json({ text: res.text })
  } catch (error) {
    console.error(error)
    return Response.json({ error: 'Agent call failed; see the server log.' }, { status: 502 })
  }
}
